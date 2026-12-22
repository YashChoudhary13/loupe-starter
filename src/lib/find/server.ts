import 'server-only'

import { randomUUID } from 'node:crypto'

import { thumbKeyFor } from '@/lib/agent-jobs/server'
import { actorFor, type Operator } from '@/lib/auth/authorize'
import { consoleObjectStore, signKeys } from '@/lib/console/images'
import { ConsoleError } from '@/lib/console/mutations'
import { pushParcel } from '@/lib/dispatch/push'
import { slipMarks } from '@/lib/dispatch/scan-slips'
import { supabasePushStore } from '@/lib/dispatch/store'
import { typedDeps } from '@/lib/dispatch/typed'
import { handList } from '@/lib/flow/dispatch-views'
import { handCourier } from '@/lib/flow/summary'
import { makeThumbnail } from '@/lib/images/image'
import { serverEnv } from '@/lib/env'
import { ShopifyClient } from '@/lib/shopify/client'
import { createFulfillment, readDispatchOrder } from '@/lib/shopify/dispatch-orders'
import { loadRowsByNumbers } from '@/lib/slips/store'
import { supabaseServer } from '@/lib/supabase/server'

import { findByAddress } from './address-store'
import { codesOf, decodeBarcodes, pairOf, type Codes } from './decode'
import { judgePhotos, PHOTO_ACTOR, photoMode, photoReport, type PhotoDeps, type Shot } from './photos'
import { judgeRead, shipState, trackingUrl, WAITING_FOR_CLAUDE, WINDOW_ID, windowReport, type BeginParcel, type FindQuery, type FindResult, type OrderFacts, type OrderLive, type ParcelLists, type ParcelRow, type ParcelStatus, type PhotoKind, type ShipState, type SlipRead, type Tracking, type Verdict, type WindowPhoto } from './query'
import { READER_MIME, readParcelPhoto, type ReaderMime } from './reader'

/** Find (D173): the server half. Search answers from the database alone; Shopify is asked only for one order's tracking. */

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const EXTENSIONS: Record<ReaderMime, string> = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp' }
const MIME_OF: Record<string, string> = { jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', webp: 'image/webp', heic: 'image/heic' }
const mimeOfKey = (key: string) => MIME_OF[key.slice(key.lastIndexOf('.') + 1).toLowerCase()] ?? 'application/octet-stream'
/** The browser shrinks a parcel photograph to 2576 px before it leaves (under 1 MB); this only stops a file that was not shrunk. */
const PARCEL_MAX_BYTES = 15 * 1024 * 1024
/** The Claude API takes an image of up to 5 MB once encoded; a larger photograph goes straight to a person. */
const READER_MAX_BYTES = 3_500_000
const PUT_TTL_SECONDS = 900
const MAX_ORDERS_PER_PARCEL = 6

// --- search -------------------------------------------------------------------------------------------------------

interface ParcelFound { order_number: number; photo_id: string; thumb_key: string | null; order_numbers: number[]; sticker: string | null; created_at: string }
interface RawFound { code: string; kind: 'phone' | 'original'; photo_id: string; thumb_key: string | null; taken_at: string }

export async function searchFind(query: FindQuery): Promise<FindResult> {
  const db = supabaseServer()
  if (query.kind === 'order') {
    const { data, error } = await db.rpc('find_parcels', { p_prefix: query.key, p_limit: 30 })
    if (error) throw new ConsoleError('Parcel photos could not be searched.', error.message, true)
    const rows = (data ?? []) as ParcelFound[], signed = await signKeys(rows.map(row => row.thumb_key))
    return { kind: 'order', key: query.key, parcels: rows.map(row => ({ order: row.order_number, photoId: row.photo_id, thumbUrl: row.thumb_key ? signed.get(row.thumb_key)?.url ?? null : null, orders: row.order_numbers, sticker: row.sticker, at: row.created_at })) }
  }
  const { data, error } = await db.rpc('find_raw_photos', { p_prefix: query.key, p_limit: 30 })
  if (error) throw new ConsoleError('Raw photos could not be searched.', error.message, true)
  const rows = (data ?? []) as RawFound[], signed = await signKeys(rows.map(row => row.thumb_key))
  return { kind: 'product', key: query.key, photos: rows.map(row => ({ code: row.code, kind: row.kind, photoId: row.photo_id, thumbUrl: row.thumb_key ? signed.get(row.thumb_key)?.url ?? null : null, at: row.taken_at })) }
}

// --- Shopify: one order by its number -----------------------------------------------------------------------------

interface RawOrder { name: string; cancelledAt: string | null; shippingAddress: { zip: string | null } | null; fulfillments: { status: string; createdAt: string; trackingInfo: { company: string | null; number: string | null; url: string | null }[] }[] }
const ORDER_QUERY = `query LoupeFindOrder($query: String!) {
  orders(first: 5, query: $query) { nodes { name cancelledAt shippingAddress { zip } fulfillments(first: 20) { status createdAt trackingInfo { company number url } } } }
}`
const digits = (name: string) => Number(name.replace(/\D/g, ''))

/** Null when Shopify has no such order. The store's order names carry a prefix ("Qimati8524"), so the answer is matched on the number. */
async function readOrder(client: ShopifyClient, number: number): Promise<RawOrder | null> {
  const data = await client.graphql<{ orders: { nodes: RawOrder[] } }>(ORDER_QUERY, { query: `name:Qimati${number} OR name:#${number} OR name:${number}` })
  return data.orders.nodes.find(order => digits(order.name) === number) ?? null
}

const trackingOf = (order: RawOrder) => order.fulfillments.filter(item => item.status !== 'CANCELLED').flatMap(item => item.trackingInfo)

async function orderFacts(numbers: readonly number[]): Promise<OrderFacts[]> {
  const client = new ShopifyClient()
  return Promise.all(numbers.map(async number => {
    const order = await readOrder(client, number)
    return { number, found: !!order, zip: order?.shippingAddress?.zip ?? null, tracking: order ? trackingOf(order).flatMap(info => (info.number?.trim() ? [info.number.trim()] : [])) : [] }
  }))
}

/** The tracking Shopify holds now. The sticker in a photograph can be out of date (a parcel booked again with another courier); this cannot. */
export async function orderLive(number: number, client: ShopifyClient = new ShopifyClient()): Promise<OrderLive> {
  let order: RawOrder | null
  try { order = await readOrder(client, number) }
  catch (cause) { throw new ConsoleError('Shopify did not answer, so the tracking number is not shown. Try again.', cause instanceof Error ? cause.message : null, true) }
  if (!order) return { number, found: false, cancelled: false, tracking: [], shippedAt: null }
  const active = order.fulfillments.filter(item => item.status !== 'CANCELLED')
  const seen = new Set<string>(), tracking: Tracking[] = []
  for (const info of trackingOf(order)) {
    const value = (info.number ?? '').trim()
    if (!value || seen.has(value)) continue
    seen.add(value)
    const carrier = (info.company ?? '').trim() || 'Courier'
    tracking.push({ carrier, number: value, url: trackingUrl(carrier, value, info.url) })
  }
  const shippedAt = active.map(item => item.createdAt).sort().at(-1) ?? null
  return { number, found: true, cancelled: !!order.cancelledAt, tracking, shippedAt }
}

// --- parcel photographs: upload, read, confirm --------------------------------------------------------------------

interface ParcelDb { id: string; storage_key: string; thumb_key: string | null; filename: string; status: ParcelStatus; order_numbers: number[]; sticker: string | null; problem: string | null; uploaded_by: string; confirmed_by: string | null; created_at: string }
const COLUMNS = 'id, storage_key, thumb_key, filename, status, order_numbers, sticker, problem, uploaded_by, confirmed_by, created_at'

async function views(rows: readonly ParcelDb[]): Promise<ParcelRow[]> {
  const signed = await signKeys(rows.map(row => row.thumb_key))
  return rows.map(row => ({ id: row.id, status: row.status, orders: row.order_numbers, sticker: row.sticker, problem: row.problem, filename: row.filename, thumbUrl: row.thumb_key ? signed.get(row.thumb_key)?.url ?? null : null, by: row.uploaded_by, confirmedBy: row.confirmed_by, at: row.created_at }))
}

async function parcel(id: string): Promise<ParcelDb> {
  if (!UUID.test(id)) throw new ConsoleError('That photo was not found.', null, false)
  const { data, error } = await supabaseServer().from('parcel_photos').select(COLUMNS).eq('id', id).maybeSingle<ParcelDb>()
  if (error || !data) throw new ConsoleError('That photo was not found.', error?.message ?? null, false)
  return data
}

/** Whose parcel a photograph is decides which buyer's address is shown under an order, so every change of it is on the audit trail. */
async function record(event: 'parcel.read' | 'parcel.confirmed' | 'parcel.dismissed', row: ParcelDb, actor: string): Promise<void> {
  const { error } = await supabaseServer().from('events').insert({ entity_type: 'parcel_photo', entity_id: row.id, event, detail: { status: row.status, orders: row.order_numbers, sticker: row.sticker, problem: row.problem }, actor })
  if (error) console.error('find: an event was not recorded:', error.message)
}

export async function beginParcelUpload(operator: Operator, input: { filename: string; mimeType: string; bytes: number }): Promise<BeginParcel> {
  const filename = String(input.filename ?? '').trim()
  if (!filename || filename.length > 255 || /[/\\\u0000-\u001f\u007f]/u.test(filename)) throw new ConsoleError('That filename cannot be used.', null, false)
  if (!Object.hasOwn(READER_MIME, input.mimeType)) throw new ConsoleError('Parcel photos must be JPEG, PNG or WebP.', `Received ${input.mimeType || '(missing)'}`, false)
  const mime = input.mimeType as ReaderMime
  if (!Number.isSafeInteger(input.bytes) || input.bytes <= 0 || input.bytes > PARCEL_MAX_BYTES) throw new ConsoleError('That photo is empty or larger than 15 MB.', null, false)
  const db = supabaseServer()
  // The same photograph picked twice (the day's folder uploaded again) is not a second parcel.
  const { data: twins, error: twinError } = await db.from('parcel_photos').select('id, storage_key, status').eq('filename', filename).eq('bytes', input.bytes).in('status', ['pending', 'review', 'matched']).order('created_at', { ascending: false }).limit(20)
  if (twinError) throw new ConsoleError('The photo upload could not be started.', twinError.message, true)
  if (twins?.some(row => row.status !== 'pending')) return { duplicate: true }
  // An upload that broke off, or whose answer never came back, left its row waiting: the next try finishes that row
  // instead of starting a second one, so one photograph never becomes two.
  const waiting = twins?.find(row => row.storage_key.endsWith(`.${EXTENSIONS[mime]}`))
  const id = waiting?.id ?? randomUUID(), key = waiting?.storage_key ?? `parcels/${new Date().toISOString().slice(0, 10)}/${id}.${EXTENSIONS[mime]}`
  if (!waiting) {
    const { error } = await db.from('parcel_photos').insert({ id, storage_key: key, filename, bytes: input.bytes, uploaded_by: actorFor(operator) })
    if (error) throw new ConsoleError('The photo upload could not be started.', error.message, true)
  }
  const store = consoleObjectStore()
  const [uploadUrl, thumbUploadUrl] = await Promise.all([store.presignPut(key, mime, PUT_TTL_SECONDS, { maxBytes: PARCEL_MAX_BYTES, expectedBytes: input.bytes }), store.presignPut(thumbKeyFor(key), 'image/jpeg', PUT_TTL_SECONDS, { maxBytes: PARCEL_MAX_BYTES })])
  return { duplicate: false, id, uploadUrl, contentType: mime, thumbUploadUrl }
}

/** A reading, checked. The order number when Shopify's PIN code confirms it; otherwise (D230) the one recent order whose name,
 * phone number and PIN code are on the slip. Throws when Shopify did not answer for the order number. */
async function judge(read: SlipRead): Promise<Verdict> {
  const orders = read.orders.slice(0, MAX_ORDERS_PER_PARCEL), verdict = judgeRead({ ...read, orders }, orders.length ? await orderFacts(orders) : [])
  if (verdict.status === 'matched') return verdict
  const found = await findByAddress(read).catch(cause => { console.error('find: the address on a photo was not compared:', cause instanceof Error ? cause.message : String(cause)); return [] })
  if (found.length === 1) { // the same last check as a number read off the slip: a real order, and never another parcel's sticker
    const [fact] = await orderFacts(found), checked = judgeRead({ orders: found, pincode: fact.zip, sticker: read.sticker }, [fact])
    return checked.status === 'matched' ? { ...checked, orders: [found[0], ...await stripOrders(found[0])] } : checked
  }
  return found.length ? { status: 'review', orders: found.slice(0, MAX_ORDERS_PER_PARCEL), problem: `The address fits ${found.map(number => `Qimati${number}`).join(' and ')}. Which one is this parcel?` } : verdict
}

/** Reads the photograph and checks the reading against Shopify. Any failure on the way leaves the photograph for a person; it never guesses. */
async function readAndJudge(key: string, bytes: number): Promise<{ verdict: Verdict; sticker: string | null }> {
  if (bytes > READER_MAX_BYTES) return { verdict: { status: 'review', orders: [], problem: 'This photo is too large to be read automatically.' }, sticker: null }
  let read: SlipRead
  try {
    const image = await consoleObjectStore().get(key)
    read = await readParcelPhoto({ apiKey: serverEnv.homeClaudeApiKey, workspaceId: process.env.HOME_CLAUDE_WORKSPACE_ID?.trim() || undefined, image, mime: mimeOfKey(key) as ReaderMime })
  } catch (cause) {
    console.error('find: a parcel photo was not read:', cause instanceof Error ? cause.message : String(cause))
    return { verdict: { status: 'review', orders: [], problem: 'This photo could not be read automatically.' }, sticker: null }
  }
  try {
    return { verdict: await judge(read), sticker: read.sticker }
  } catch (cause) {
    console.error('find: Shopify did not confirm a parcel reading:', cause instanceof Error ? cause.message : String(cause))
    return { verdict: { status: 'review', orders: read.orders.slice(0, MAX_ORDERS_PER_PARCEL), problem: 'Shopify did not answer, so the order number is not confirmed.' }, sticker: read.sticker }
  }
}

/** The browser's PUT landed: read the photograph and record whose parcel it is, or that a person must say. Safe to call twice. */
export async function finishParcelUpload(operator: Operator, id: string): Promise<ParcelRow> {
  const row = await parcel(id)
  if (row.status !== 'pending') return (await views([row]))[0]
  const store = consoleObjectStore()
  const stored = await store.head(row.storage_key)
  if (!stored) throw new ConsoleError('The photo never reached storage. Try it again.', row.storage_key, true)
  // The upload link does not limit the size. A file past the limit stays unfinished: never read, never shown, never
  // loaded into this server's memory.
  if (stored.bytes > PARCEL_MAX_BYTES) throw new ConsoleError('That photo is larger than 15 MB.', `${stored.bytes} bytes`, false)
  const thumbKey = thumbKeyFor(row.storage_key), hasThumb = await store.head(thumbKey).catch(() => null)
  const { verdict, sticker } = await readAndJudge(row.storage_key, stored.bytes)
  const { data, error } = await supabaseServer().from('parcel_photos')
    .update({ status: verdict.status, order_numbers: verdict.orders, sticker, problem: verdict.problem, thumb_key: hasThumb ? thumbKey : null, confirmed_at: verdict.status === 'matched' ? new Date().toISOString() : null })
    .eq('id', id).eq('status', 'pending').select(COLUMNS).maybeSingle<ParcelDb>()
  if (error) throw new ConsoleError('The photo could not be recorded.', error.message, true)
  if (data) await record('parcel.read', data, actorFor(operator))
  return (await views([data ?? await parcel(id)]))[0]
}

/** A person says whose parcel this is. Each number must be a Shopify order: a typing slip must not put one buyer's address under another buyer's order. */
export async function confirmParcel(operator: Operator, id: string, numbers: readonly number[]): Promise<ParcelRow> {
  const orders = [...new Set(numbers)].filter(n => Number.isSafeInteger(n) && n > 0 && n < 100_000_000)
  if (!orders.length) throw new ConsoleError('Type the order number on the slip, for example 8524.', null, false)
  if (orders.length > MAX_ORDERS_PER_PARCEL) throw new ConsoleError(`A parcel holds at most ${MAX_ORDERS_PER_PARCEL} orders here.`, null, false)
  const row = await parcel(id)
  if (row.status === 'pending') throw new ConsoleError('That photo is still uploading.', null, true)
  let facts: OrderFacts[]
  try { facts = await orderFacts(orders) }
  catch (cause) { throw new ConsoleError('Shopify did not answer, so the order number could not be checked. Try again.', cause instanceof Error ? cause.message : null, true) }
  const missing = facts.find(fact => !fact.found)
  if (missing) throw new ConsoleError(`Qimati${missing.number} is not an order in Shopify. Check the number on the slip.`, null, false)
  const { data, error } = await supabaseServer().from('parcel_photos')
    .update({ status: 'matched', order_numbers: orders, problem: null, confirmed_by: actorFor(operator), confirmed_at: new Date().toISOString() })
    .eq('id', id).select(COLUMNS).single<ParcelDb>()
  if (error) throw new ConsoleError('The order number could not be saved.', error.message, true)
  await record('parcel.confirmed', data, actorFor(operator))
  return (await views([data]))[0]
}

/** Not a parcel, or a second copy: Find stops showing it. The file stays in storage. */
export async function dismissParcel(operator: Operator, id: string): Promise<ParcelRow> {
  const row = await parcel(id)
  if (row.status === 'pending') throw new ConsoleError('That photo is still uploading.', null, true)
  const { data, error } = await supabaseServer().from('parcel_photos')
    .update({ status: 'dismissed', confirmed_by: actorFor(operator), confirmed_at: new Date().toISOString() })
    .eq('id', id).select(COLUMNS).single<ParcelDb>()
  if (error) throw new ConsoleError('The photo could not be set aside.', error.message, true)
  await record('parcel.dismissed', data, actorFor(operator))
  return (await views([data]))[0]
}

/** D230: "To check" opens on the photographs of the last two days, the newest first; `older` counts the rest (`all` lists them too). */
const CHECK_DAYS = 2
export async function listParcels(all = false): Promise<ParcelLists> {
  const db = supabaseServer(), since = new Date(Date.now() - CHECK_DAYS * 86_400_000).toISOString()
  const waiting = db.from('parcel_photos').select(COLUMNS).eq('status', 'review').order('created_at', { ascending: false }).limit(200)
  const [review, recent, older] = await Promise.all([
    all ? waiting : waiting.gte('created_at', since),
    db.from('parcel_photos').select(COLUMNS).in('status', ['matched', 'dismissed']).order('created_at', { ascending: false }).limit(60),
    all ? null : db.from('parcel_photos').select('id', { count: 'exact', head: true }).eq('status', 'review').lt('created_at', since),
  ])
  const failed = review.error ?? recent.error ?? older?.error
  if (failed) throw new ConsoleError('Parcel photos could not be listed.', failed.message, true)
  const [reviewRows, recentRows] = await Promise.all([views((review.data ?? []) as ParcelDb[]), views((recent.data ?? []) as ParcelDb[])])
  return { review: reviewRows, recent: recentRows, older: older?.count ?? 0 }
}

// --- the WhatsApp TRACKING window (D182) --------------------------------------------------------------------------
// The bot hands in each photograph of a window and its END; the runner on the Canada server claims the window, has
// Claude Code (Fable 5.2, medium effort) read the photographs, posts each reading, and says done. Every reading goes
// through the same Shopify check as a photograph uploaded on /find/parcels; the report is built here, not by a model.

const TRACKING_AGENT = 'agent:claude-tracking'
const END_GRACE_MS = 150_000        // the bot still takes photographs for two minutes after END
const OPEN_MAX_MS = 62 * 60_000     // a window nobody closed: the bot shuts it after an hour
const LEASE_MS = 20 * 60_000
const DECODE_MAX_MS = 20 * 60_000   // D230: how long a closed window waits for its own barcodes (130 photographs took 12 minutes)
const MAX_CLAIMS = 6                // two hours of tries (a session limit, a lost sign-in), then the sender is told
const UNREAD = 'Claude could not read this photo.'

export interface WindowKey { window: string; to: string; phoneNumberId: string }
interface WindowDb { id: string; reply_to: string; phone_number_id: string; created_at: string; ended_at: string | null; claimed_at: string | null; claims: number; reported_at: string | null; report: string | null; report_sent: boolean | null }
const WINDOW_COLUMNS = 'id, reply_to, phone_number_id, created_at, ended_at, claimed_at, claims, reported_at, report, report_sent'

/** The window's row, made on first sight. A window id names its sender, so one number cannot write into another's window. */
async function ensureWindow(key: WindowKey): Promise<WindowDb> {
  if (!WINDOW_ID.test(key.window) || !/^[0-9]{8,15}$/.test(key.to) || !key.window.startsWith(`${key.to}-`) || !/^[0-9]{6,20}$/.test(key.phoneNumberId)) throw new ConsoleError('That tracking window is not valid.', null, false)
  const db = supabaseServer()
  const { error } = await db.from('parcel_windows').upsert({ id: key.window, reply_to: key.to, phone_number_id: key.phoneNumberId }, { onConflict: 'id', ignoreDuplicates: true })
  if (error) throw new ConsoleError('The tracking window could not be recorded.', error.message, true)
  const { data, error: readError } = await db.from('parcel_windows').select(WINDOW_COLUMNS).eq('id', key.window).single<WindowDb>()
  if (readError) throw new ConsoleError('The tracking window could not be read.', readError.message, true)
  return data
}

/** One photograph from the bot. It waits under "To check" until Claude has read it, so a reader that never runs still leaves it for a person. */
export async function storeWindowPhoto(key: WindowKey, input: { filename: string; by: string; mimeType: string; bytes: Buffer }): Promise<{ duplicate: boolean }> {
  const filename = input.filename.trim()
  if (!filename || filename.length > 255 || /[/\\\u0000-\u001f\u007f]/u.test(filename)) throw new ConsoleError('That filename cannot be used.', null, false)
  if (!Object.hasOwn(READER_MIME, input.mimeType)) throw new ConsoleError('Only photos (JPEG, PNG or WebP) can be filed.', `Received ${input.mimeType || '(missing)'}`, false)
  if (input.bytes.byteLength === 0 || input.bytes.byteLength > PARCEL_MAX_BYTES) throw new ConsoleError('That photo is empty or larger than 15 MB.', null, false)
  const window = await ensureWindow(key), db = supabaseServer()
  const { data: twin } = await db.from('parcel_photos').select('id').eq('window_id', key.window).eq('filename', filename).limit(1)
  if (twin?.length) return { duplicate: true }
  const id = randomUUID(), base = `parcels/${new Date().toISOString().slice(0, 10)}/${id}`, storageKey = `${base}.${EXTENSIONS[input.mimeType as ReaderMime]}`
  const store = consoleObjectStore()
  await store.putImmutable(storageKey, input.bytes, input.mimeType, { source: 'tracking-window' })
  let thumbKey: string | null = `${base}.thumb.webp`
  try { await store.putImmutable(thumbKey, await makeThumbnail(input.bytes), 'image/webp', { source: 'tracking-window-thumb' }) }
  catch (cause) { thumbKey = null; console.error('find: a window photo has no thumbnail:', cause instanceof Error ? cause.message : String(cause)) }
  const { error } = await db.from('parcel_photos').insert({
    id, storage_key: storageKey, thumb_key: thumbKey, filename, bytes: input.bytes.byteLength, status: 'review', window_id: key.window,
    problem: window.reported_at ? 'Arrived after its tracking window was read.' : WAITING_FOR_CLAUDE, uploaded_by: (input.by.trim() || 'WhatsApp').slice(0, 60),
  })
  if (error?.code === '23505') return { duplicate: true } // the same WhatsApp message delivered twice at once
  if (error) throw new ConsoleError('The photo could not be recorded.', error.message, true)
  if (photoMode() !== 'off' && !window.reported_at) decodeLater(id, storageKey, window.id)
  return { duplicate: false }
}

/** How long the end of a window waits for the decoding queue, and a decode for its photograph from storage; `pauseMs`
 * between the report's messages (the bot answers Loupe before it sends to WhatsApp, so back-to-back messages can arrive
 * out of order). Five messages add 8 s after the decisions, inside the time the 60 s budget leaves before Cloudflare's
 * 100 s. */
export const WINDOW_WAITS = { queueMs: 30_000, readMs: 20_000, pauseMs: 2_000 }
let decoding: Promise<void> = Promise.resolve()
const decodingNow = new Map<string, string | null>() // photographs handed in and not decoded yet, each with its window
/** Settles once every photograph handed in so far has been decoded (`finishWindow` waits for it, a while at most). */
export const decodedSoFar = (): Promise<void> => decoding
const after = (ms: number) => new Promise<void>(resolve => { setTimeout(resolve, ms).unref() })
const within = <T>(work: Promise<T>, ms: number, what: string): Promise<T> => Promise.race([work, after(ms).then((): never => { throw new Error(what) })])

/**
 * D218: with PHOTO_FULFIL shadow or on, a window photograph's barcodes are read after the bot has its answer, one
 * photograph at a time, read back from storage (a pass holds a few megabytes; a forwarded album is a hundred at once).
 * What was decoded is kept first, as a `parcel.decoded` event for the end of the window; only then is an exact pair filed
 * under its order (and the orders its strip names, as Claude reads them), unless Claude read it meanwhile, so it is not
 * given to Claude. A restart loses the photographs still queued: they count as photographs without barcodes (Claude's
 * reading, a line for a person).
 */
function decodeLater(id: string, storageKey: string, windowId: string): void {
  decodingNow.set(id, windowId)
  decoding = decoding.then(async () => {
    const db = supabaseServer()
    let codes: Codes
    try { codes = codesOf(await decodeBarcodes(await within(consoleObjectStore().get(storageKey), WINDOW_WAITS.readMs, 'the photo was not read from storage in time'))) }
    catch (cause) { // not read: kept as such, so the window's end names it instead of taking it for a photo without barcodes
      const { error } = await db.from('events').insert({ entity_type: 'parcel_photo', entity_id: id, event: 'parcel.decoded', detail: { failed: cause instanceof Error ? cause.message : String(cause) }, actor: 'agent:barcode' })
      if (error) console.error('find: a photo not decoded was not recorded:', error.message)
      throw cause
    }
    const pair = pairOf(codes)
    const detail = { codes: [...codes.orders.map(n => `Qimati${n}`), ...codes.stickers.map(item => item.number)], pair: !!pair }
    const { error } = await db.from('events').insert({ entity_type: 'parcel_photo', entity_id: id, event: 'parcel.decoded', detail, actor: 'agent:barcode' })
    if (error) throw new Error(`the decoded barcodes were not recorded (${error.message})`) // unrecorded, it stays Claude's to read
    if (!pair) return
    const { error: fileError } = await db.from('parcel_photos')
      .update({ status: 'matched', order_numbers: [pair.order, ...await stripOrders(pair.order)], sticker: pair.number, problem: null, confirmed_by: 'barcode', confirmed_at: new Date().toISOString() })
      .eq('id', id).eq('status', 'review').eq('problem', WAITING_FOR_CLAUDE)
    if (fileError) console.error('find: a decoded photo was not filed:', fileError.message)
  }).catch(cause => console.error('find: a window photo was not decoded:', cause instanceof Error ? cause.message : String(cause)))
    .finally(() => { decodingNow.delete(id) })
}

/** The other orders the slip's strip sends in this parcel, as Claude reads them off the photograph. A HOLD entry means two
 * things: on a slip numbered by hand (D tracking, Tirupati, India Post …) an order that stays out, never filed here, or Find
 * would show it in a parcel it was never in; on a booked slip an older order brought from hold into the parcel (R3.4,
 * R7.8), filed with it. None when the slip is unreadable. */
export async function stripOrders(order: number): Promise<number[]> {
  try {
    const [slip] = (await loadRowsByNumbers([order])).sort((a, b) => b.printed_at.localeCompare(a.printed_at))
    const byHand = !!slip && !!handCourier(slip.strip)
    return [...new Set((slip?.strip.with ?? []).filter(item => !(byHand && item.status === 'HOLD')).map(item => item.number))].filter(n => n !== order).slice(0, MAX_ORDERS_PER_PARCEL - 1)
  } catch { return [] }
}

export interface WindowGate { handled: boolean; say?: string; window?: string; take?: boolean }
const OPEN_MS = 60 * 60_000, LATE_MS = 120_000

/**
 * Every message a staff number sends the bot is asked here first: is a tracking window open for this number, and what
 * should happen to this message? The window lives in this table, not in the bot: on 1 Dec 2026 the bot's own memory
 * (n8n static data, last writer wins) lost an open window after 21 of 98 photos and the rest reached the chat agent.
 * `word` is the whole text when it is TRACKING or END, else empty; `media` says the message is a photo.
 * D218 (owner, 16 Dec: "it asked me a lot of things, asked me to do stuff"): each sentence only says what happened; the one
 * report after END is where anything is asked.
 */
export async function gateWindow(input: { to: string; phoneNumberId: string; word: string; media: boolean }): Promise<WindowGate> {
  if (!/^[0-9]{8,15}$/.test(input.to) || !/^[0-9]{6,20}$/.test(input.phoneNumberId)) throw new ConsoleError('That sender is not valid.', null, false)
  const db = supabaseServer(), now = Date.now()
  const { data, error } = await db.from('parcel_windows').select(WINDOW_COLUMNS).eq('reply_to', input.to).is('reported_at', null).order('created_at', { ascending: false }).limit(1)
  if (error) throw new ConsoleError('The tracking window could not be read.', error.message, true)
  const last = (data?.[0] ?? null) as WindowDb | null
  const open = !!last && !last.ended_at && now - Date.parse(last.created_at) < OPEN_MS
  const late = !!last && !!last.ended_at && now - Date.parse(last.ended_at) < LATE_MS
  if (input.word === 'tracking') {
    if (open) return { handled: true, say: '📦 Tracking window is open.' }
    const { error: openError } = await db.from('parcel_windows').insert({ id: `${input.to}-${now}`, reply_to: input.to, phone_number_id: input.phoneNumberId })
    if (openError) throw new ConsoleError('The tracking window could not be opened.', openError.message, true)
    return { handled: true, say: '📦 Tracking window open.' }
  }
  if (last && (open || late) && input.media) return { handled: true, take: true, window: last.id }
  if (!last || !open) return { handled: false }
  // Never an answer without words: the bot sends such a message on to its normal chat routes (track_gate.js).
  if (input.word !== 'end') return { handled: true, say: '📦 Only photos, then END.' }
  const { error: endError } = await db.from('parcel_windows').update({ ended_at: new Date(now).toISOString() }).eq('id', last.id).is('ended_at', null)
  if (endError) throw new ConsoleError('The tracking window could not be closed.', endError.message, true)
  return { handled: true, say: '📦 Tracking window closed. Report follows.' }
}

export interface ClaimedWindow { id: string; photos: { id: string; filename: string; url: string }[] }

/** The oldest window that is over and not reported, with links to the photographs still waiting. Null when there is none. A window
 * whose barcodes are still being read waits (D230): on 18 Dec 2026 a report went out while 28 of 130 photographs were in the
 * queue, and all 28 were left to a person as "not read in time". */
export async function claimWindow(runner: string): Promise<ClaimedWindow | null> {
  const db = supabaseServer(), now = Date.now()
  const { data, error } = await db.from('parcel_windows').select(WINDOW_COLUMNS).is('reported_at', null).order('created_at', { ascending: true }).limit(50)
  if (error) throw new ConsoleError('Tracking windows could not be listed.', error.message, true)
  const reading = new Set(decodingNow.values()), over = (row: WindowDb) => (row.ended_at ? Date.parse(row.ended_at) + END_GRACE_MS : Date.parse(row.created_at) + OPEN_MAX_MS)
  const due = ((data ?? []) as WindowDb[]).find(row => over(row) < now && (!reading.has(row.id) || over(row) < now - DECODE_MAX_MS)
    && (!row.claimed_at || Date.parse(row.claimed_at) < now - LEASE_MS))
  if (!due) return null
  // The window is taken (its lease) before anything else, the last try too: a finish that outlives the runner's request
  // must not meet a second one a minute later.
  const { data: mine, error: claimError } = await db.from('parcel_windows').update({ claimed_at: new Date(now).toISOString(), claims: due.claims + 1, runner }).eq('id', due.id).eq('claims', due.claims).is('reported_at', null).select('id')
  if (claimError) throw new ConsoleError('The tracking window could not be claimed.', claimError.message, true)
  if (!mine?.length) return null
  if (due.claims >= MAX_CLAIMS) {
    await finishWindow(due.id, 'Claude on the server could not read this window after several tries, so its photos wait for a person.')
    return null
  }
  const { data: photos, error: photosError } = await db.from('parcel_photos').select('id, filename, storage_key').eq('window_id', due.id).eq('status', 'review').eq('problem', WAITING_FOR_CLAUDE).order('created_at', { ascending: true })
  if (photosError) throw new ConsoleError('The window photos could not be listed.', photosError.message, true)
  const store = consoleObjectStore()
  return { id: due.id, photos: await Promise.all((photos ?? []).map(async photo => ({ id: photo.id as string, filename: photo.filename as string, url: await store.presignGet(photo.storage_key as string, PUT_TTL_SECONDS) }))) }
}

/** What Claude read from one window photograph. Filed only when Shopify confirms it, exactly as for an uploaded photograph. Safe to call twice. */
export async function fileWindowReading(id: string, read: SlipRead): Promise<Verdict> {
  const row = await parcel(id)
  if (row.status !== 'review' || row.problem !== WAITING_FOR_CLAUDE) return { status: row.status === 'matched' ? 'matched' : 'review', orders: row.order_numbers, problem: row.problem }
  let verdict: Verdict
  try { verdict = await judge(read) }
  catch (cause) {
    console.error('find: Shopify did not confirm a window reading:', cause instanceof Error ? cause.message : String(cause))
    verdict = { status: 'review', orders: read.orders.slice(0, MAX_ORDERS_PER_PARCEL), problem: 'Shopify did not answer, so the order number is not confirmed.' }
  }
  const { data, error } = await supabaseServer().from('parcel_photos')
    .update({ status: verdict.status, order_numbers: verdict.orders, sticker: read.sticker, problem: verdict.problem, confirmed_at: verdict.status === 'matched' ? new Date().toISOString() : null })
    .eq('id', id).eq('status', 'review').eq('problem', WAITING_FOR_CLAUDE).select(COLUMNS).maybeSingle<ParcelDb>()
  if (error) throw new ConsoleError('The reading could not be recorded.', error.message, true)
  if (data) await record('parcel.read', data, TRACKING_AGENT)
  return verdict
}

type Post = (url: string, init: RequestInit) => Promise<{ ok: boolean; status: number }>

/** The bot's door for the report: BOT_TRACKING_WEBHOOK_URL, or `tracking-report` beside the missing-pieces door (D168), with the same secret. */
export async function sendWindowReport(to: string, phoneNumberId: string, text: string, env: Record<string, string | undefined> = process.env, post: Post = fetch): Promise<boolean> {
  const beside = env.BOT_MISSING_WEBHOOK_URL?.trim(), secret = env.BOT_WEBHOOK_SECRET?.trim()
  const url = env.BOT_TRACKING_WEBHOOK_URL?.trim() || (beside && /^https:\/\//.test(beside) ? new URL('tracking-report', beside).toString() : '')
  if (!/^https:\/\//.test(url) || !secret) return false
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const response = await post(url, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${secret}` }, body: JSON.stringify({ to, phone_number_id: phoneNumberId, text }), signal: AbortSignal.timeout(10_000) })
      if (response.ok) return true
      console.warn('bot tracking webhook answered', response.status)
    } catch (cause) { console.warn('bot tracking webhook failed:', cause instanceof Error ? cause.message : cause) }
  }
  return false
}

/** The window is read: whatever Claude left unread goes to a person, every filed order is asked of Shopify, and the sender gets one report. Safe to call twice. */
export async function finishWindow(windowId: string, note: string | null = null): Promise<{ report: string; sent: boolean }> {
  const started = Date.now() // D218: the photo decisions' time budget counts from here, before any wait
  if (!WINDOW_ID.test(windowId)) throw new ConsoleError('That tracking window is not valid.', null, false)
  const db = supabaseServer()
  const { data: window, error } = await db.from('parcel_windows').select(WINDOW_COLUMNS).eq('id', windowId).maybeSingle<WindowDb>()
  if (error || !window) throw new ConsoleError('That tracking window was not found.', error?.message ?? null, false)
  if (window.reported_at) return { report: window.report ?? '', sent: window.report_sent === true }
  // D218: the window's photographs handed in to this process are decoded before anything is decided, waiting a while at
  // most (one queue serves every window); one still waiting is handed on as not read in time, never as a bare photo.
  await Promise.race([decodedSoFar(), after(WINDOW_WAITS.queueMs)])
  const { error: unreadError } = await db.from('parcel_photos').update({ problem: UNREAD }).eq('window_id', windowId).eq('status', 'review').eq('problem', WAITING_FOR_CLAUDE)
  if (unreadError) throw new ConsoleError('The unread photos could not be marked.', unreadError.message, true)
  const { data: rows, error: rowsError } = await db.from('parcel_photos').select('id, status, order_numbers, problem, sticker').eq('window_id', windowId).in('status', ['review', 'matched'])
  if (rowsError) throw new ConsoleError('The window photos could not be listed.', rowsError.message, true)
  const photos: (WindowPhoto & { id: string; sticker: string | null })[] = (rows ?? []).map(row => ({ id: row.id as string, status: row.status as ParcelStatus, orders: row.order_numbers as number[], problem: row.problem as string | null, sticker: row.sticker as string | null }))
  const mode = photoMode(), parcelsUrl = `${serverEnv.authBaseUrl}/find/parcels`
  let parts: string[] | null = null
  // D218: shadow or on, the photographs are decided and the report is the new one, sent as up to five messages; the photo
  // of every line for a person goes back to "To check" with it. If that cannot run at all, the sender gets today's report
  // and is told that nothing was fulfilled from the photographs.
  if (mode !== 'off') {
    try {
      const result = await judgePhotos(await shotsOf(photos), mode, photoDeps(), parcelsUrl, started)
      await fileByNumber(result.toFile)
      await backToCheck(result.toCheck)
      parts = photoReport(result, mode, parcelsUrl, note)
    } catch (cause) {
      console.error('find: the window photos were not checked for fulfilment:', cause instanceof Error ? cause.message : String(cause))
      note = [note, 'Loupe could not check these photos for fulfilment, so nothing was fulfilled from them.'].filter(Boolean).join('\n\n')
    }
  }
  if (parts === null) {
    const orders = [...new Set(photos.filter(photo => photo.status === 'matched').flatMap(photo => photo.orders))]
    const states = new Map<number, ShipState>()
    for (let at = 0; at < orders.length; at += 5) { // five orders at a time: a day of parcels must not trip Shopify's rate limit
      await Promise.all(orders.slice(at, at + 5).map(async number => states.set(number, shipState(await orderLive(number).catch(() => null)))))
    }
    parts = [`${note ? `${note}\n\n` : ''}${windowReport(photos, states, parcelsUrl)}`]
  }
  const report = parts.join('\n\n')
  // One report a window: the finish that records it first sends it; one that raced it sends nothing and answers with the
  // first one's. (A crash between the two leaves the report saved with report_sent false, never sent twice.)
  const { data: won, error: saveError } = await db.from('parcel_windows').update({ reported_at: new Date().toISOString(), report, report_sent: false }).eq('id', windowId).is('reported_at', null).select('id')
  if (saveError) throw new ConsoleError('The report could not be saved.', saveError.message, true)
  if (!won?.length) {
    const { data: first } = await db.from('parcel_windows').select('report, report_sent').eq('id', windowId).maybeSingle<{ report: string | null; report_sent: boolean | null }>()
    return { report: first?.report ?? report, sent: first?.report_sent === true }
  }
  let sent = true // every message, in order, a pause between them; one that fails does not stop the rest
  for (const [at, part] of parts.entries()) {
    if (at) await after(WINDOW_WAITS.pauseMs)
    sent = (await sendWindowReport(window.reply_to, window.phone_number_id, part)) && sent
  }
  if (sent) {
    const { error: sentError } = await db.from('parcel_windows').update({ report_sent: true }).eq('id', windowId)
    if (sentError) console.error('find: the report was sent, but that was not recorded:', sentError.message)
  }
  return { report, sent }
}

/** D229: a photograph Claude could not read, whose booked number names its parcel, is filed under that order. Never throws. */
async function fileByNumber(toFile: readonly (readonly [string, number])[]): Promise<void> {
  for (const [id, order] of toFile) {
    const { data, error } = await supabaseServer().from('parcel_photos')
      .update({ status: 'matched', order_numbers: [order, ...await stripOrders(order)], problem: null, confirmed_by: PHOTO_ACTOR, confirmed_at: new Date().toISOString() })
      .eq('id', id).eq('status', 'review').select(COLUMNS).maybeSingle<ParcelDb>()
    if (error) console.error('find: a photo was not filed by its number:', error.message)
    else if (data) await record('parcel.confirmed', data, PHOTO_ACTOR).catch(cause => console.error('find: a filed photo was not recorded:', cause instanceof Error ? cause.message : String(cause)))
  }
}

/** D218: each photograph a line for a person is about goes back to Find's "To check" with that line (a person files it
 * there); a `parcel.to_check` event says why. Never throws: the report still goes. */
async function backToCheck(toCheck: readonly (readonly [string, string])[]): Promise<void> {
  if (!toCheck.length) return
  const db = supabaseServer(), byLine = new Map<string, string[]>()
  for (const [id, line] of toCheck) byLine.set(line, [...(byLine.get(line) ?? []), id])
  for (const [line, ids] of byLine) {
    const { error } = await db.from('parcel_photos').update({ status: 'review', problem: line, confirmed_by: null, confirmed_at: null }).in('id', ids).in('status', ['review', 'matched'])
    if (error) console.error('find: photos were not put back to check:', error.message)
  }
  const { error } = await db.from('events').insert(toCheck.map(([id, line]) => ({ entity_type: 'parcel_photo', entity_id: id, event: 'parcel.to_check', detail: { say: line }, actor: PHOTO_ACTOR })))
  if (error) console.error('find: the to-check events were not recorded:', error.message)
}

/** The window's photographs with the barcodes decoded when each arrived (`parcel.decoded`); none recorded is null. */
async function shotsOf(photos: readonly { id: string; status: ParcelStatus; orders: readonly number[]; problem: string | null; sticker: string | null }[]): Promise<Shot[]> {
  const codes = new Map<string, Codes>(), failed = new Set<string>()
  for (let at = 0; at < photos.length; at += 100) {
    const { data, error } = await supabaseServer().from('events').select('entity_id, detail').eq('entity_type', 'parcel_photo').eq('event', 'parcel.decoded').in('entity_id', photos.slice(at, at + 100).map(photo => photo.id))
    if (error) throw new ConsoleError('The decoded barcodes could not be read.', error.message, true)
    for (const event of data ?? []) {
      const detail = event.detail as { codes?: unknown; failed?: unknown } | null
      if (Array.isArray(detail?.codes)) codes.set(event.entity_id as string, codesOf(detail.codes.filter((text): text is string => typeof text === 'string')))
      if (typeof detail?.failed === 'string') failed.add(event.entity_id as string)
    }
  }
  return photos.map(photo => ({ id: photo.id, status: photo.status, orders: photo.orders, codes: codes.get(photo.id) ?? null, problem: photo.problem, sticker: photo.sticker,
    ...(!codes.has(photo.id) && (failed.has(photo.id) || decodingNow.has(photo.id)) ? { unread: true } : {}) }))
}

/** The hand list's own engine as its Fulfil button wires it (typed-actions.ts): reads retry, the fulfilment is sent once. */
function photoDeps(): PhotoDeps {
  // Reads stop after 20 s each (the run lives inside the runner's request); the fulfilment is sent once, 60 s at most.
  const reader = new ShopifyClient({ fetchImpl: (url, init) => fetch(url, { ...init, signal: AbortSignal.timeout(20_000) }) })
  const writer = new ShopifyClient({ retryDelaysMs: [0], tokens: reader.tokens, fetchImpl: (url, init) => fetch(url, { ...init, signal: AbortSignal.timeout(60_000) }) })
  return {
    typed: typedDeps((parcelId, actor, expected) => pushParcel(parcelId, actor, { store: supabasePushStore(), readOrder: id => readDispatchOrder(reader, id), fulfil: one => createFulfillment(writer, one), now: () => new Date(), newId: randomUUID, marksOf: slipMarks }, expected)),
    slips: loadRowsByNumbers,
    handList: () => handList(),
    live: number => orderLive(number, reader).catch(() => null),
    record: async (ids, detail) => {
      const { error } = await supabaseServer().from('events').insert(ids.map(id => ({ entity_type: 'parcel_photo', entity_id: id, event: 'parcel.photo', detail, actor: PHOTO_ACTOR })))
      if (error) throw new Error(error.message)
    },
    courierScan: serverEnv.autoFulfil === 'on',
    now: () => Date.now(),
  }
}

// --- one full photograph, by row id (never by storage key) --------------------------------------------------------

export async function photoObject(kind: PhotoKind, id: string): Promise<{ bytes: Buffer; contentType: string; extension: string }> {
  if (!UUID.test(id)) throw new ConsoleError('That photo was not found.', null, false)
  const db = supabaseServer()
  const found = kind === 'parcel' ? await db.from('parcel_photos').select('storage_key').eq('id', id).neq('status', 'pending').maybeSingle<{ storage_key: string }>()
    : kind === 'phone' ? await db.from('agent_job_photos').select('storage_key').eq('id', id).eq('status', 'uploaded').maybeSingle<{ storage_key: string }>()
    : await db.from('image_versions').select('storage_key').eq('id', id).eq('kind', 'original').maybeSingle<{ storage_key: string }>()
  if (found.error || !found.data) throw new ConsoleError('That photo was not found.', found.error?.message ?? null, false)
  const key = found.data.storage_key
  try { return { bytes: await consoleObjectStore().get(key), contentType: mimeOfKey(key), extension: key.slice(key.lastIndexOf('.') + 1).toLowerCase().replace(/[^a-z0-9]/g, '') || 'jpg' } }
  catch (cause) { throw new ConsoleError('That photo could not be loaded from storage.', cause instanceof Error ? cause.message : null, true) }
}
