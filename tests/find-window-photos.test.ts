import bwipjs from 'bwip-js/node'
import sharp from 'sharp'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { PhotoResult } from '@/lib/find/photos'
import type { SlipPrintRow } from '@/lib/slips/types'

/** D218 (P5): the TRACKING window's two server steps with PHOTO_FULFIL. Each photograph's barcodes are read as it
 * arrives (an exact pair is filed under its order at once, without Claude); at the end the photographs are decided and
 * the one report is saved. Supabase, storage and the slips are stand-ins; nothing reaches Shopify, a courier or the bot.
 * Every picture is drawn with bwip-js; invented order and sticker numbers only. */

const mocks = vi.hoisted(() => ({ slips: vi.fn(), judge: vi.fn(), objects: new Map<string, Buffer>(), reads: [] as string[], stall: { count: 0, waiters: [] as (() => void)[] } }))
vi.mock('server-only', () => ({}))
// Storage keeps what was put, and says what was read back.
vi.mock('@/lib/console/images', () => ({ consoleObjectStore: () => ({
  putImmutable: async (key: string, bytes: Buffer) => { mocks.objects.set(key, bytes) },
  get: async (key: string) => {
    mocks.reads.push(key)
    if (mocks.stall.count > 0) { mocks.stall.count--; await new Promise<void>(resolve => mocks.stall.waiters.push(resolve)) } // a storage read that hangs
    const bytes = mocks.objects.get(key); if (!bytes) throw new Error(`no object ${key}`); return bytes
  },
  presignGet: async () => 'https://storage.example/x',
}), signKeys: async () => new Map() }))
vi.mock('@/lib/slips/store', async original => ({ ...await original<typeof import('@/lib/slips/store')>(), loadRowsByNumbers: mocks.slips }))
vi.mock('@/lib/find/photos', async original => ({ ...await original<typeof import('@/lib/find/photos')>(), judgePhotos: mocks.judge }))
// A client that cannot reach Shopify: any read through it fails, as with Shopify down.
vi.mock('@/lib/shopify/client', () => ({ ShopifyClient: class { tokens = {}; config = { storeDomain: 'test.myshopify.com' }; async graphql() { throw new Error('No Shopify in this test.') } } }))

interface Op { op: string; args: unknown[] }
// `window` is the window's row as stored; an update applies only where its filters hold (eq, is), as in PostgREST.
// `staleWindow`: what a read returns when it was taken before another request changed the row.
const db = vi.hoisted(() => ({ window: {} as Record<string, unknown>, staleWindow: null as Record<string, unknown> | null, rows: [] as unknown[], events: [] as unknown[], writes: [] as { table: string; op: string; value: unknown; ops: Op[] }[], eventFails: false }))
vi.mock('@/lib/supabase/server', () => ({
  supabaseServer: () => ({
    from(table: string) {
      const ops: Op[] = []
      const answer = () => {
        const has = (op: string) => ops.some(item => item.op === op)
        if (table === 'parcel_windows' && has('update')) {
          const holds = ops.every(item => (item.op === 'eq' ? db.window[item.args[0] as string] === item.args[1] : item.op === 'is' ? db.window[item.args[0] as string] == null : true))
          if (holds) Object.assign(db.window, ops.find(item => item.op === 'update')!.args[0])
          return has('select') ? { data: holds ? [{ id: db.window.id }] : [], error: null } : { error: null }
        }
        if (table === 'events' && has('insert')) return { error: db.eventFails ? { message: 'events down' } : null }
        if (has('insert') || has('update') || has('upsert')) return { error: null }
        const row = db.staleWindow ?? db.window
        if (table === 'parcel_windows') return { data: has('maybeSingle') || has('single') ? row : [row], error: null } // one row, or the list
        if (table === 'events') return { data: db.events, error: null }
        return { data: has('limit') ? [] : db.rows, error: null } // the twin check, or the window's photographs
      }
      const chain: Record<string, unknown> = new Proxy({}, {
        get(_, prop) {
          if (prop === 'then') return (resolve: (value: unknown) => void) => resolve(answer())
          return (...args: unknown[]) => {
            ops.push({ op: String(prop), args })
            if (['insert', 'update', 'upsert'].includes(String(prop))) db.writes.push({ table, op: String(prop), value: args[0], ops })
            return chain
          }
        },
      })
      return chain
    },
  }),
}))

import { claimWindow, decodedSoFar, finishWindow, gateWindow, storeWindowPhoto, WINDOW_WAITS } from '@/lib/find/server'
const PAUSE_AS_SHIPPED = (WINDOW_WAITS as { pauseMs?: number }).pauseMs
import { WAITING_FOR_CLAUDE } from '@/lib/find/query'

const KEY = { window: '919800000001-1765880000000', to: '919800000001', phoneNumberId: '1234567890' }
const bar = (text: string) => bwipjs.toBuffer({ bcid: 'code128', text, scale: 2, height: 10, includetext: true, paddingwidth: 6, paddingheight: 4 })
async function photo(texts: string[]): Promise<Buffer> {
  const layers = await Promise.all(texts.map(async (text, at) => ({ input: await bar(text), left: 150 + at * 650, top: 200 + at * 250 })))
  return sharp({ create: { width: 1600, height: 900, channels: 3, background: '#c9b28f' } }).composite(layers).jpeg({ quality: 80 }).toBuffer()
}
// A D tracking slip (numbered by hand) whose strip sends 10307 and keeps 10301 out (HOLD).
const clubSlip = { order_number: 10306, printed_at: '2026-12-16T05:00:00Z', strip: { carrier: 'DTDC', dTracking: true, with: [{ number: 10307, status: 'PACK' }, { number: 10301, status: 'HOLD' }] } } as unknown as SlipPrintRow
const inserted = (table: string) => db.writes.filter(write => write.table === table && write.op === 'insert').map(write => write.value as Record<string, unknown>)
const updated = () => db.writes.filter(write => write.table === 'parcel_photos' && write.op === 'update')
/** The bot's request, then the decoding that follows its answer. */
async function store(texts: string[], filename = 'wa-1.jpg') {
  const answer = await storeWindowPhoto(KEY, { filename, by: 'WhatsApp Partner', mimeType: 'image/jpeg', bytes: await photo(texts) })
  expect(inserted('parcel_photos')).toEqual([expect.objectContaining({ status: 'review', window_id: KEY.window })]) // the answer never waits for the barcodes
  await decodedSoFar()
  return answer
}

beforeEach(() => {
  db.window = { id: KEY.window, reply_to: KEY.to, phone_number_id: KEY.phoneNumberId, created_at: '2026-12-16T11:00:00Z', ended_at: '2026-12-16T11:30:00Z', claimed_at: null, claims: 1, reported_at: null, report: null, report_sent: null }
  db.staleWindow = null; db.rows = []; db.events = []; db.writes = []; db.eventFails = false; mocks.objects.clear(); mocks.reads = []
  Object.assign(WINDOW_WAITS, { pauseMs: 0 }) // no pause between a test's messages, unless the test says so
  mocks.slips.mockReset().mockResolvedValue([clubSlip])
  mocks.judge.mockReset()
  vi.stubEnv('AUTH_BASE_URL', 'https://loupe.example')
})
afterEach(() => { vi.unstubAllEnvs() })

describe('a window photograph as it arrives (storeWindowPhoto)', () => {
  it('off: waits for Claude exactly as today, and nothing is decoded', async () => {
    vi.stubEnv('PHOTO_FULFIL', '')
    expect(await store(['Qimati10306', 'D1029635237'])).toEqual({ duplicate: false })
    expect(inserted('parcel_photos')).toEqual([expect.objectContaining({ status: 'review', problem: WAITING_FOR_CLAUDE })])
    expect(updated()).toEqual([])
    expect(inserted('events')).toEqual([])
  })
  for (const mode of ['on', 'shadow']) {
    it(`${mode}: an exact pair is filed under its order (and the orders its strip names) right after the answer, without Claude`, async () => {
      vi.stubEnv('PHOTO_FULFIL', mode)
      await store(['Qimati10306', 'D1029635237'])
      const [update] = updated()
      // Filed under the orders its strip sends with it, never under one that stays out of the parcel (HOLD).
      expect(update.value).toMatchObject({ status: 'matched', order_numbers: [10306, 10307], sticker: 'D1029635237', problem: null, confirmed_by: 'barcode' })
      // Only a photograph still waiting for Claude: a reading Claude already filed is never overwritten.
      expect(update.ops.filter(op => op.op === 'eq').map(op => op.args)).toEqual([['id', inserted('parcel_photos')[0].id], ['status', 'review'], ['problem', WAITING_FOR_CLAUDE]])
      expect(inserted('events')).toEqual([expect.objectContaining({ entity_type: 'parcel_photo', entity_id: inserted('parcel_photos')[0].id, event: 'parcel.decoded', actor: 'agent:barcode', detail: { codes: ['Qimati10306', 'D1029635237'], pair: true } })])
      // What was decoded is kept before the photograph is filed by it, and the photograph was read back from storage.
      expect(db.writes.findIndex(write => write.table === 'events')).toBeLessThan(db.writes.indexOf(update))
      expect(mocks.reads).toEqual([inserted('parcel_photos')[0].storage_key])
      expect(mocks.slips).toHaveBeenCalledWith([10306])
    })
  }
  it('on: a photograph that is not a pair waits for Claude, its barcodes kept for the end', async () => {
    vi.stubEnv('PHOTO_FULFIL', 'on')
    await store(['Qimati10306'])
    expect(updated()).toEqual([])
    expect(inserted('events')[0]).toMatchObject({ event: 'parcel.decoded', detail: { codes: ['Qimati10306'], pair: false } })
  })
  it('on: a pair whose barcodes could not be kept is not filed by them; it stays Claude\'s to read', async () => {
    vi.stubEnv('PHOTO_FULFIL', 'on')
    db.eventFails = true
    await store(['Qimati10306', 'D1029635237'])
    expect(updated()).toEqual([])
  })
  it('on: a photograph that arrives after its window was read is left for a person and not decoded', async () => {
    vi.stubEnv('PHOTO_FULFIL', 'on')
    db.window = { ...db.window, reported_at: '2026-12-16T11:40:00Z' }
    await store(['Qimati10306', 'D1029635237'])
    expect(inserted('parcel_photos')).toEqual([expect.objectContaining({ status: 'review', problem: 'Arrived after its tracking window was read.' })])
    expect(updated()).toEqual([])
    expect(inserted('events')).toEqual([])
  })
  it('on: files a pair under a held order its booked slip brings into the parcel, never one a hand-numbered slip keeps out', async () => {
    vi.stubEnv('PHOTO_FULFIL', 'on')
    // A booked slip (its own X number): a HOLD entry is an older order brought from hold into this parcel (R3.4, R7.8).
    mocks.slips.mockResolvedValue([{ ...clubSlip, strip: { ...clubSlip.strip, dTracking: undefined, tracking: { number: 'X1011864850', addressKey: 'k' } } }])
    await store(['Qimati10306', 'D1029635237'], 'wa-40.jpg')
    expect(updated()[0].value).toMatchObject({ order_numbers: [10306, 10307, 10301] })
    // A D tracking slip, numbered by hand: a HOLD entry stays out of the parcel.
    db.writes = []
    mocks.slips.mockResolvedValue([clubSlip])
    await store(['Qimati10306', 'D1029635237'], 'wa-41.jpg')
    expect(updated()[0].value).toMatchObject({ order_numbers: [10306, 10307] })
  })
  it('on: a pair whose slip cannot be read is filed under its order alone', async () => {
    vi.stubEnv('PHOTO_FULFIL', 'on')
    mocks.slips.mockRejectedValue(new Error('Printed slips could not be read.'))
    await store(['Qimati10306', 'D1029635237'])
    expect(updated()[0].value).toMatchObject({ status: 'matched', order_numbers: [10306] })
  })
  it('on: bytes that are not a picture wait for Claude, and are kept as not read (the window\'s end names them)', async () => {
    vi.stubEnv('PHOTO_FULFIL', 'on')
    await storeWindowPhoto(KEY, { filename: 'wa-2.jpg', by: 'WhatsApp', mimeType: 'image/jpeg', bytes: Buffer.from('not a picture') })
    await decodedSoFar()
    expect(inserted('parcel_photos')).toEqual([expect.objectContaining({ status: 'review', problem: WAITING_FOR_CLAUDE })])
    expect(updated()).toEqual([])
    expect(inserted('events')).toEqual([expect.objectContaining({ event: 'parcel.decoded', detail: { failed: expect.any(String) } })])
  })
})

describe('the end of the window (finishWindow)', () => {
  const rows = [
    { id: 'aaaaaaaa-0000-4000-8000-000000000001', status: 'matched', order_numbers: [10306, 10307], problem: null },
    { id: 'aaaaaaaa-0000-4000-8000-000000000002', status: 'review', order_numbers: [], problem: 'Claude could not read this photo.' },
  ]
  const result: PhotoResult = { photos: 2, filed: 1, fulfilled: 2, would: [], taken: [], waiting: [], already: 0, readerOff: false, notFulfilled: [], noTracking: [], cancelled: [], unknown: [], twice: [], person: [], check: { photos: 1, problems: [['Claude could not read this photo.', 1]] }, toCheck: [], toFile: [] }
  const saved = () => db.writes.filter(write => write.table === 'parcel_windows' && write.op === 'update').map(write => write.value as { report: string; report_sent: boolean }).at(-1)
  it('on: decides the photographs from the barcodes recorded as they arrived, and saves the new report', async () => {
    vi.stubEnv('PHOTO_FULFIL', 'on')
    db.rows = rows
    db.events = [{ entity_id: rows[0].id, detail: { codes: ['Qimati10306', 'D1029635237'] } }]
    mocks.judge.mockResolvedValue(result)
    const { report, sent } = await finishWindow(KEY.window)
    const [shots, mode, , url] = mocks.judge.mock.calls[0]
    expect(shots).toEqual([
      { id: rows[0].id, status: 'matched', orders: [10306, 10307], codes: { orders: [10306], stickers: [{ kind: 'D', number: 'D1029635237' }] }, problem: null },
      { id: rows[1].id, status: 'review', orders: [], codes: null, problem: 'Claude could not read this photo.' },
    ])
    expect([mode, url]).toEqual(['on', 'https://loupe.example/find/parcels'])
    expect(report).toContain('✅ Fulfilled from the photos: 2 orders')
    expect(saved()).toMatchObject({ report, report_sent: false })
    expect(sent).toBe(false) // no bot address in this test
  })
  it('on: hands on the number Claude read, and files a photo its booked number names under that order and the orders of its slip (D229)', async () => {
    vi.stubEnv('PHOTO_FULFIL', 'on')
    db.rows = [{ ...rows[1], sticker: 'X1011864850' }]
    db.events = [{ entity_id: rows[1].id, detail: { codes: ['X1011864850'] } }]
    mocks.slips.mockResolvedValue([{ ...clubSlip, strip: { ...clubSlip.strip, dTracking: undefined, tracking: { number: 'X1011864850', addressKey: 'k' } } }])
    mocks.judge.mockResolvedValue({ ...result, toFile: [[rows[1].id, 10306]] })
    await finishWindow(KEY.window)
    expect(mocks.judge.mock.calls[0][0]).toEqual([expect.objectContaining({ id: rows[1].id, sticker: 'X1011864850' })])
    const filed = updated().at(-1)!
    expect(filed.value).toMatchObject({ status: 'matched', order_numbers: [10306, 10307, 10301], problem: null, confirmed_by: 'partner photo' })
    expect(filed.ops.filter(op => op.op === 'eq').map(op => op.args)).toEqual([['id', rows[1].id], ['status', 'review']]) // never one a person dismissed or filed
  })
  it('on: waits for the photographs still being decoded before it decides anything', async () => {
    vi.stubEnv('PHOTO_FULFIL', 'on')
    mocks.judge.mockResolvedValue({ ...result, photos: 1, person: [] })
    await storeWindowPhoto(KEY, { filename: 'wa-9.jpg', by: 'WhatsApp', mimeType: 'image/jpeg', bytes: await photo(['Qimati10306', 'D1029635237']) })
    await finishWindow(KEY.window) // no wait for the decoding here
    const at = (match: (write: (typeof db.writes)[number]) => boolean) => db.writes.findIndex(match)
    const decoded = at(write => write.table === 'events' && (write.value as { event: string }).event === 'parcel.decoded')
    const unread = at(write => write.table === 'parcel_photos' && write.op === 'update' && (write.value as { problem?: string }).problem === 'Claude could not read this photo.')
    expect(decoded).toBeGreaterThanOrEqual(0)
    expect(decoded).toBeLessThan(unread)
  })
  it('on: if the photographs cannot be decided at all, the sender gets today\'s report and is told nothing was fulfilled', async () => {
    vi.stubEnv('PHOTO_FULFIL', 'on')
    db.rows = [rows[1]]
    mocks.judge.mockRejectedValue(new Error('Dispatch could not be read.'))
    const { report } = await finishWindow(KEY.window)
    expect(report).toContain('Loupe could not check these photos for fulfilment, so nothing was fulfilled from them.')
    expect(report).toContain('1 parcel photo, 0 filed in Find')
  })
  it('takes the window (its lease) before the last try finishes it, so a minute later no second finish starts', async () => {
    vi.stubEnv('PHOTO_FULFIL', 'off')
    db.window = { ...db.window, claims: 6, created_at: new Date(Date.now() - 3_600_000).toISOString(), ended_at: new Date(Date.now() - 1_800_000).toISOString() } // over, past its last lease
    expect(await claimWindow('canada-1')).toBeNull()
    const windowWrites = db.writes.filter(write => write.table === 'parcel_windows')
    expect(windowWrites[0].value).toMatchObject({ claims: 7, runner: 'canada-1' })
    expect(windowWrites.at(-1)!.value).toMatchObject({ report: expect.stringContaining('could not read this window after several tries') })
    // Another runner read the window before this claim and tries to take it: the lease's filter (claims 6) no longer holds.
    db.staleWindow = { ...db.window, claims: 6, claimed_at: null, reported_at: null }
    db.writes = []
    expect(await claimWindow('canada-1')).toBeNull()
    expect(db.writes.filter(write => write.table === 'parcel_windows').map(write => write.value)).toEqual([expect.objectContaining({ claims: 7 })])
  })
  it('sends one report: a finish that meets one which already recorded its report sends nothing', async () => {
    vi.stubEnv('PHOTO_FULFIL', 'off')
    vi.stubEnv('BOT_TRACKING_WEBHOOK_URL', 'https://bot.example/webhook/tracking-report')
    vi.stubEnv('BOT_WEBHOOK_SECRET', 'secret')
    const posts = vi.fn(async () => new Response(null, { status: 200 }))
    vi.stubGlobal('fetch', posts)
    db.rows = [rows[1]]
    const first = await finishWindow(KEY.window)
    expect(first.sent).toBe(true)
    // A second finish that read the window before the first recorded its report: the stored row now has reported_at,
    // so the one-report filter (reported_at is null) stops it from sending.
    db.staleWindow = { ...db.window, reported_at: null, report: null, report_sent: null }
    const second = await finishWindow(KEY.window)
    expect(posts).toHaveBeenCalledTimes(1)
    expect(second.sent).toBe(false)
    vi.unstubAllGlobals()
  })
  it('hands the photo decisions the moment the finish began, for their time budget', async () => {
    vi.stubEnv('PHOTO_FULFIL', 'on')
    db.rows = [rows[1]]
    mocks.judge.mockResolvedValue(result)
    const before = Date.now()
    await finishWindow(KEY.window)
    const started = mocks.judge.mock.calls[0][4] as number
    expect(started).toBeGreaterThanOrEqual(before)
    expect(started).toBeLessThanOrEqual(Date.now())
  })
  it('tells the photo decisions whether the courier\'s scan fulfils X parcels: AUTO_FULFIL exactly on, trimmed', async () => {
    vi.stubEnv('PHOTO_FULFIL', 'on')
    db.rows = [rows[1]]
    mocks.judge.mockResolvedValue(result)
    for (const [value, scan] of [[' on ', true], ['on', true], ['shadow', false], ['ON', false], ['', false]] as const) {
      vi.stubEnv('AUTO_FULFIL', value)
      mocks.judge.mockClear()
      db.window = { ...db.window, reported_at: null, report: null, report_sent: null } // a window not reported yet, each time
      await finishWindow(KEY.window)
      expect((mocks.judge.mock.calls[0][2] as { courierScan: boolean }).courierScan, value).toBe(scan)
    }
  })
  it('sends a long report as its messages, in order, saves them all, and puts the lines\' photos back in "To check"', async () => {
    vi.stubEnv('PHOTO_FULFIL', 'on')
    vi.stubEnv('BOT_TRACKING_WEBHOOK_URL', 'https://bot.example/webhook/tracking-report')
    vi.stubEnv('BOT_WEBHOOK_SECRET', 'secret')
    const posts = vi.fn(async (_url: string, init: RequestInit) => { void init; return new Response(null, { status: 200 }) })
    vi.stubGlobal('fetch', posts)
    db.rows = rows
    const person = Array.from({ length: 60 }, (_, at) => `Qimati${10000 + at}: no courier barcode was read from its photo. Read the number on it in Find, then type it on the hand list.`)
    mocks.judge.mockResolvedValue({ ...result, person, toCheck: [[rows[0].id, person[0]]] })
    const { report, sent } = await finishWindow(KEY.window)
    const texts = posts.mock.calls.map(([, init]) => JSON.parse(String(init.body)).text as string)
    expect(texts.length).toBeGreaterThan(1)
    expect(texts[0]).toContain('📦 *Tracking window*')
    expect(sent).toBe(true)
    expect(report).toBe(texts.join('\n\n'))
    const back = db.writes.find(write => write.table === 'parcel_photos' && (write.value as { status?: string }).status === 'review')!
    expect(back.value).toMatchObject({ status: 'review', problem: person[0] })
    expect(back.ops.find(op => op.op === 'in' && op.args[0] === 'id')?.args[1]).toEqual([rows[0].id])
    vi.unstubAllGlobals()
  })
  it('keeps a closed window back while its own barcodes are still being read, for 20 minutes at most (D230)', async () => {
    vi.stubEnv('PHOTO_FULFIL', 'on')
    const closed = (minutes: number) => { db.window = { ...db.window, claims: 1, claimed_at: null, created_at: new Date(Date.now() - 3_600_000).toISOString(), ended_at: new Date(Date.now() - minutes * 60_000).toISOString() } }
    mocks.stall.count = 1
    closed(1)
    await storeWindowPhoto(KEY, { filename: 'wa-9.jpg', by: 'WhatsApp Partner', mimeType: 'image/jpeg', bytes: await photo(['Qimati10306', 'D1029635237']) })
    await vi.waitFor(() => expect(mocks.stall.waiters).toHaveLength(1))
    closed(10)
    expect(await claimWindow('canada-1')).toBeNull()
    closed(23)
    expect((await claimWindow('canada-1'))?.id).toBe(KEY.window)
    mocks.stall.waiters.splice(0).forEach(go => go())
    await decodedSoFar()
    closed(10)
    expect((await claimWindow('canada-1'))?.id).toBe(KEY.window)
  })
  it('hands a normal claim its photographs and never finishes it at once', async () => {
    vi.stubEnv('PHOTO_FULFIL', 'off')
    db.window = { ...db.window, claims: 1, created_at: new Date(Date.now() - 3_600_000).toISOString(), ended_at: new Date(Date.now() - 1_800_000).toISOString() }
    db.rows = [{ id: rows[1].id, filename: 'wa-1.jpg', storage_key: 'parcels/2026-12-16/1.jpg' }]
    expect(await claimWindow('canada-1')).toEqual({ id: KEY.window, photos: [{ id: rows[1].id, filename: 'wa-1.jpg', url: 'https://storage.example/x' }] })
    expect(db.writes.filter(write => write.table === 'parcel_windows').map(write => write.value)).toEqual([expect.objectContaining({ claims: 2, runner: 'canada-1' })])
  })
  it('keeps sending in order after one message fails, and records the report as not sent', async () => {
    vi.stubEnv('PHOTO_FULFIL', 'on')
    vi.stubEnv('BOT_TRACKING_WEBHOOK_URL', 'https://bot.example/webhook/tracking-report')
    vi.stubEnv('BOT_WEBHOOK_SECRET', 'secret')
    const texts: string[] = []
    const posts = vi.fn(async (_url: string, init: RequestInit) => {
      const text = JSON.parse(String(init.body)).text as string
      if (!texts.includes(text)) texts.push(text)
      return new Response(null, { status: texts.indexOf(text) === 1 ? 500 : 200 }) // the second message never lands
    })
    vi.stubGlobal('fetch', posts)
    db.rows = rows
    const person = Array.from({ length: 120 }, (_, at) => `Qimati${10000 + at}: no courier barcode was read from its photo. Read the number on it in Find, then type it on the hand list.`)
    mocks.judge.mockResolvedValue({ ...result, person })
    const { report, sent } = await finishWindow(KEY.window)
    expect(texts.length).toBeGreaterThanOrEqual(3)
    expect(texts.join('\n\n')).toBe(report) // every message tried, in order, the third after the failed second
    expect(sent).toBe(false)
    expect(db.writes.some(write => write.table === 'parcel_windows' && (write.value as { report_sent?: boolean }).report_sent === true)).toBe(false)
    vi.unstubAllGlobals()
  })
  it('pauses 2 s between the report\'s messages: the bot answers Loupe before it sends, so they would cross', async () => {
    expect(PAUSE_AS_SHIPPED).toBe(2_000)
    vi.stubEnv('PHOTO_FULFIL', 'on')
    vi.stubEnv('BOT_TRACKING_WEBHOOK_URL', 'https://bot.example/webhook/tracking-report')
    vi.stubEnv('BOT_WEBHOOK_SECRET', 'secret')
    Object.assign(WINDOW_WAITS, { pauseMs: 120 })
    const at: number[] = []
    vi.stubGlobal('fetch', vi.fn(async () => { at.push(Date.now()); return new Response(null, { status: 200 }) }))
    db.rows = rows
    mocks.judge.mockResolvedValue({ ...result, person: Array.from({ length: 60 }, (_, n) => `Qimati${10000 + n}: no courier barcode was read from its photo. Read the number on it in Find, then type it on the hand list.`) })
    await finishWindow(KEY.window)
    expect(at.length).toBeGreaterThan(1)
    for (let n = 1; n < at.length; n++) expect(at[n] - at[n - 1]).toBeGreaterThanOrEqual(110)
    vi.unstubAllGlobals()
  })
  it('off: today\'s report, and the photographs are not decided', async () => {
    vi.stubEnv('PHOTO_FULFIL', 'off')
    db.rows = [rows[1]]
    const { report } = await finishWindow(KEY.window)
    expect(mocks.judge).not.toHaveBeenCalled()
    expect(report).toContain('1 parcel photo, 0 filed in Find')
    expect(report).not.toContain('could not check')
  })
})

describe('no wait without a limit (review 2 item 6)', () => {
  // Without the limits these never settle; the bound is generous because decoding is slow on a busy machine.
  const stuck = <T>(work: Promise<T>, ms = 25_000) => Promise.race([work, new Promise<'stuck'>(resolve => setTimeout(() => resolve('stuck'), ms))])
  const waits = { ...WINDOW_WAITS }
  afterEach(() => { Object.assign(WINDOW_WAITS, waits); for (const release of mocks.stall.waiters.splice(0)) release(); mocks.stall.count = 0 })
  it('finishes a window while a photo is still being decoded, and hands that photo on as not read in time', async () => {
    vi.stubEnv('PHOTO_FULFIL', 'on')
    Object.assign(WINDOW_WAITS, { queueMs: 50, readMs: 60_000 })
    mocks.stall.count = 1
    mocks.judge.mockResolvedValue({ photos: 1, filed: 0, fulfilled: 0, would: [], taken: [], waiting: [], already: 0, readerOff: false, notFulfilled: [], noTracking: [], cancelled: [], unknown: [], twice: [], person: [], check: { photos: 0, problems: [] }, toCheck: [], toFile: [] })
    await storeWindowPhoto(KEY, { filename: 'wa-30.jpg', by: 'WhatsApp', mimeType: 'image/jpeg', bytes: await photo(['Qimati10306', 'D1029635237']) })
    const id = inserted('parcel_photos')[0].id as string
    db.rows = [{ id, status: 'review', order_numbers: [], problem: WAITING_FOR_CLAUDE }]
    expect(await stuck(finishWindow(KEY.window))).not.toBe('stuck')
    expect(mocks.judge.mock.calls[0][0]).toEqual([expect.objectContaining({ id, codes: null, unread: true })])
  })
  it('gives up a storage read that hangs, records the photo as not read, and decodes the next one', async () => {
    vi.stubEnv('PHOTO_FULFIL', 'on')
    Object.assign(WINDOW_WAITS, { readMs: 50 })
    mocks.stall.count = 1
    await storeWindowPhoto(KEY, { filename: 'wa-31.jpg', by: 'WhatsApp', mimeType: 'image/jpeg', bytes: await photo(['Qimati10306', 'D1029635237']) })
    await storeWindowPhoto(KEY, { filename: 'wa-32.jpg', by: 'WhatsApp', mimeType: 'image/jpeg', bytes: await photo(['Qimati10307', 'D1029635238']) })
    expect(await stuck(decodedSoFar())).not.toBe('stuck')
    const [first, second] = inserted('parcel_photos').map(row => row.id)
    expect(inserted('events').find(event => event.entity_id === first)?.detail).toMatchObject({ failed: expect.stringContaining('in time') })
    expect(inserted('events').find(event => event.entity_id === second)?.detail).toMatchObject({ codes: ['Qimati10307', 'D1029635238'] })
  })
})

describe('what the bot says during a window (gateWindow): no questions, no tasks', () => {
  const ask = (word: string, media = false) => gateWindow({ to: KEY.to, phoneNumberId: KEY.phoneNumberId, word, media })
  it('says only that the window opened, is open, or closed; photos are taken without a word', async () => {
    db.window = { ...db.window, created_at: new Date(Date.now() - 3 * 3_600_000).toISOString(), ended_at: new Date(Date.now() - 3 * 3_600_000).toISOString() } // the last window is long over
    expect(await ask('tracking')).toEqual({ handled: true, say: '📦 Tracking window open.' })
    db.window = { ...db.window, created_at: new Date(Date.now() - 60_000).toISOString(), ended_at: null } // open
    expect(await ask('tracking')).toEqual({ handled: true, say: '📦 Tracking window is open.' })
    expect(await ask('', true)).toEqual({ handled: true, take: true, window: KEY.window })
    // Any other message (an album's unsupported event too) stays in the window with one short sentence: the bot sends an
    // answer with no words on to its normal chat routes (track_gate.js returns the message untouched), which is worse.
    expect(await ask('')).toEqual({ handled: true, say: '📦 Only photos, then END.' })
    expect(await ask('end')).toEqual({ handled: true, say: '📦 Tracking window closed. Report follows.' })
  })
})
