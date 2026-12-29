import 'server-only'

import { createHash } from 'node:crypto'

import { after } from 'next/server'

import { AGENT_OPERATOR, findSourcePhoto } from '@/lib/agent-intake/server'
import { AgentInputError } from '@/lib/agent-intake/suggest'
import type { Operator } from '@/lib/auth/authorize'
import { consoleObjectStore } from '@/lib/console/images'
import { signForShopify } from '@/lib/console/publish'
import { recordPushFailure, whenFree } from '@/lib/console/shopify-push'
import { ConsoleError } from '@/lib/console/mutations'
import type { PhotoSize } from '@/lib/console/types'
import { ShopifyClient } from '@/lib/shopify/client'
import { supabaseServer } from '@/lib/supabase/server'

import { syncSizePictures } from './shopify'
import { parseSize, sizeText, sizeToJson, type MeasuredSize } from './text'

/**
 * D241: sizes read from the ruler in a stock photograph. A size belongs to the phone photograph's stored object
 * (`photo_sizes.storage_key`), so a redo, a restock and a restock's new render all find the same one.
 */

const PHOTO_URL_TTL_SECONDS = 6 * 60 * 60

interface SizeRow { storage_key: string; size: unknown; image_key: string | null; problem: string | null; edited_text: string | null }
const COLUMNS = 'storage_key, size, image_key, problem, edited_text'

function fail(message: string, error: { code?: string; message: string }): ConsoleError {
  return new ConsoleError(message, [error.code, error.message].filter(Boolean).join(' · '), error.code !== '55000' && error.code !== '22023' && error.code !== 'P0002')
}

/** What is shown: a person's words when there are any, else the measured size in Loupe's words. */
function present(row: SizeRow): PhotoSize {
  let measured: string | null = null
  try { if (row.size) measured = sizeText(parseSize(row.size)) } catch { /* a shape from another version: treated as unread */ }
  return { text: row.edited_text ?? measured ?? '', measured, edited: row.edited_text !== null, problem: row.problem, picture: row.image_key ? pictureVersion(row.image_key) : null }
}

/** `sizes/<16 hex>.jpg`: the name changes with the bytes, so a browser may keep the picture for good. */
const pictureVersion = (imageKey: string) => imageKey.slice('sizes/'.length, 'sizes/'.length + 16)

// ------------------------------------------------------------------------------------------------ the runner's side

/** Every photograph of a claimed batch, so its ruler pairs can be found before anything is rendered. */
export async function batchPhotos(jobId: string): Promise<readonly { id: string; filename: string; url: string }[]> {
  const { data, error } = await supabaseServer().from('agent_job_photos').select('id, filename, storage_key').eq('job_id', jobId).eq('status', 'uploaded')
    .in('work_state', ['waiting', 'working']).is('ruler_of', null).order('created_at', { ascending: true }).order('id', { ascending: true }).limit(1000)
  if (error) throw fail('The batch could not be read.', error)
  const store = consoleObjectStore()
  return Promise.all(((data ?? []) as { id: string; filename: string; storage_key: string }[])
    .map(async (p) => ({ id: p.id, filename: p.filename, url: await store.presignGet(p.storage_key, PHOTO_URL_TTL_SECONDS) })))
}

/** The runner has looked through the batch. An empty list says so too. */
export async function pairRulers(jobId: string, pairs: readonly { ruler: string; photo: string }[], runner: string): Promise<number> {
  const { data, error } = await supabaseServer().rpc('agent_job_pair_rulers', { p_job_id: jobId, p_pairs: pairs, p_runner: runner })
  if (error) throw fail('The pairs were refused.', error)
  return typeof data === 'number' ? data : 0
}

/** `filename` is the plain photograph's: its ruler twin turned out to show another piece. */
export async function unpairRuler(batch: string, filename: string, runner: string): Promise<boolean> {
  const photoId = await findSourcePhoto(batch, filename)
  if (!photoId) throw new ConsoleError(`Loupe holds no photograph called ${filename} in batch ${batch}.`, null, false)
  const db = supabaseServer()
  const { data: photo } = await db.from('agent_job_photos').select('storage_key').eq('id', photoId).maybeSingle<{ storage_key: string }>()
  const rows = await rowsOf(photo ? [photo.storage_key] : [])
  const { data: twin, error } = await db.from('agent_job_photos').select('id').in('ruler_of', [...rows.keys()]).limit(1).maybeSingle<{ id: string }>()
  if (error) throw fail('The ruler photograph could not be looked up.', error)
  if (!twin) return false
  const { data, error: rpcError } = await db.rpc('agent_job_unpair_ruler', { p_photo_id: twin.id, p_actor: runner })
  if (rpcError) throw fail('The pair could not be undone.', rpcError)
  return data === true
}

/** Every row of these stored photographs, id to storage key: a redo and a restock's render have rows of their own, and the pair hangs on the first. */
async function rowsOf(storageKeys: readonly string[]): Promise<Map<string, string>> {
  if (storageKeys.length === 0) return new Map()
  const { data, error } = await supabaseServer().from('agent_job_photos').select('id, storage_key').in('storage_key', [...storageKeys])
  if (error) throw fail('The photographs could not be looked up.', error)
  return new Map(((data ?? []) as { id: string; storage_key: string }[]).map((r) => [r.id, r.storage_key]))
}

/**
 * For the claim: each photograph's ruler twin, and the size of the photographs that have one and its picture already (a redo, a
 * restock's new render): those are left as they are. A size whose picture did not come out is measured and drawn again. Never fails a claim: without it the photographs are rendered as always and only their size is missing.
 */
export async function rulersFor(photos: readonly { id: string; storage_key: string }[]): Promise<{
  twins: ReadonlyMap<string, { filename: string; url: string }>; sizes: ReadonlyMap<string, unknown>
}> {
  const twins = new Map<string, { filename: string; url: string }>()
  const known = new Map<string, unknown>()
  if (photos.length === 0) return { twins, sizes: known }
  try {
    const db = supabaseServer()
    const rows = await rowsOf(photos.map((p) => p.storage_key))
    const [rulers, sizes] = await Promise.all([
      db.from('agent_job_photos').select('ruler_of, filename, storage_key').in('ruler_of', [...rows.keys()]),
      db.from('photo_sizes').select('storage_key, size').in('storage_key', photos.map((p) => p.storage_key)).not('size', 'is', null).not('image_key', 'is', null),
    ])
    if (rulers.error || sizes.error) throw new Error((rulers.error ?? sizes.error)?.message)
    const store = consoleObjectStore()
    for (const r of (rulers.data ?? []) as { ruler_of: string; filename: string; storage_key: string }[]) {
      const twin = { filename: r.filename, url: await store.presignGet(r.storage_key, PHOTO_URL_TTL_SECONDS) }
      for (const p of photos) if (p.storage_key === rows.get(r.ruler_of)) twins.set(p.id, twin)
    }
    for (const s of (sizes.data ?? []) as { storage_key: string; size: unknown }[]) known.set(s.storage_key, s.size)
  } catch (cause) {
    console.error('ruler photographs not read for this claim:', cause instanceof Error ? cause.message : String(cause))
  }
  return { twins, sizes: known }
}

/** The runner's answer for one photograph: a size with its picture, or why there is none. Replaces an earlier answer; a person's words stay. */
export async function storeSize(input: {
  batch: string; sourceFilename: string; size: MeasuredSize | null; problem: string | null; picture: Buffer | null
}): Promise<{ text: string }> {
  if ((input.size === null) === (input.problem === null)) throw new AgentInputError('Send a size or a problem, not both.')
  const photoId = await findSourcePhoto(input.batch, input.sourceFilename)
  if (!photoId) throw new ConsoleError(`Loupe holds no photograph called ${input.sourceFilename} in batch ${input.batch}.`, null, false)
  const db = supabaseServer()
  const { data: photo, error: readError } = await db.from('agent_job_photos').select('storage_key, job_id').eq('id', photoId).single<{ storage_key: string; job_id: string }>()
  if (readError || !photo) throw new ConsoleError('The photograph could not be read back.', readError?.message ?? null, true)
  let imageKey: string | null = null
  if (input.size && input.picture) {
    imageKey = `sizes/${createHash('sha256').update(input.picture).digest('hex').slice(0, 16)}.jpg`
    await consoleObjectStore().putImmutable(imageKey, input.picture, 'image/jpeg', { source: 'agent-size' })
  }
  const text = input.size ? sizeText(input.size) : ''
  const { error } = await db.from('photo_sizes').upsert({
    storage_key: photo.storage_key, size: input.size ? sizeToJson(input.size) : null, image_key: imageKey,
    problem: input.problem, measured_at: new Date().toISOString(), shopify_media_id: null,
  }, { onConflict: 'storage_key' })
  if (error) throw fail('The size could not be saved.', error)
  await db.from('events').insert({
    entity_type: 'agent_job', entity_id: photo.job_id, event: input.size ? 'photo.sized' : 'photo.size_unread',
    detail: { photo_id: photoId, filename: input.sourceFilename, ...(input.size ? { text } : { problem: input.problem }) }, actor: AGENT_OPERATOR.email,
  })
  after(() => updateSavedDrafts(photo.storage_key, AGENT_OPERATOR))
  return { text }
}

/** The drafts sent to Shopify, or on their way there, that show this photograph's piece: their size picture is set right. */
async function updateSavedDrafts(storageKey: string, operator: Operator): Promise<void> {
  const db = supabaseServer()
  let drafts: string[] = []
  try {
    const { data, error } = await db.from('product_draft_images')
      .select('product_draft_id, product_drafts!inner(reserved_sku, published_at), image_versions!inner(intake_files!inner(agent_source_photo_id))')
      .in('image_versions.intake_files.agent_source_photo_id', [...(await rowsOf([storageKey])).keys()])
      .not('product_drafts.reserved_sku', 'is', null).is('product_drafts.published_at', null)
    if (error) throw new Error(error.message)
    drafts = [...new Set(((data ?? []) as { product_draft_id: string }[]).map((r) => r.product_draft_id))]
  } catch (cause) {
    console.error('drafts not looked up for their size picture:', cause instanceof Error ? cause.message : String(cause))
  }
  for (const id of drafts) {
    try {
      const done = await whenFree(() => syncSizePictures(db, new ShopifyClient(), id, signForShopify, operator.email))
      if (done) await db.from('events').insert({ entity_type: 'product_draft', entity_id: id, event: 'draft.size_picture_sent', detail: done, actor: operator.email })
    } catch (cause) {
      await recordPushFailure(id, operator, `The size picture on the Shopify draft could not be changed: ${cause instanceof Error ? cause.message : String(cause)}`)
    }
  }
}

// ------------------------------------------------------------------------------------------------ the console's side

/** Phone photograph id → its size, for the photographs that had a ruler. Best effort: the editor opens without sizes. */
export async function sizesForPhotos(photoIds: readonly string[]): Promise<ReadonlyMap<string, PhotoSize>> {
  const out = new Map<string, PhotoSize>()
  if (photoIds.length === 0) return out
  try {
    const db = supabaseServer()
    const { data: photos, error } = await db.from('agent_job_photos').select('id, storage_key').in('id', [...new Set(photoIds)])
    if (error) throw new Error(error.message)
    const keys = (photos ?? []) as { id: string; storage_key: string }[]
    const { data: rows, error: sizeError } = keys.length
      ? await db.from('photo_sizes').select(COLUMNS).in('storage_key', keys.map((p) => p.storage_key))
      : { data: [], error: null }
    if (sizeError) throw new Error(sizeError.message)
    const byKey = new Map(((rows ?? []) as SizeRow[]).map((r) => [r.storage_key, r]))
    for (const p of keys) {
      const row = byKey.get(p.storage_key)
      if (row) out.set(p.id, present(row))
    }
  } catch (cause) {
    console.error('sizes not read:', cause instanceof Error ? cause.message : String(cause))
  }
  return out
}

/** A person's own words for the size in this photograph; null takes the measured one back. */
export async function editPhotoSize(operator: Operator, photoId: string, text: string | null): Promise<PhotoSize> {
  const db = supabaseServer()
  const { data: photo, error: readError } = await db.from('agent_job_photos').select('storage_key, job_id').eq('id', photoId).maybeSingle<{ storage_key: string; job_id: string }>()
  if (readError) throw fail('The photograph could not be read.', readError)
  if (!photo) throw new ConsoleError('That photograph is gone.', null, false)
  const { data: row, error } = await db.from('photo_sizes')
    .update({ edited_text: text, edited_by: operator.email, edited_at: new Date().toISOString() })
    .eq('storage_key', photo.storage_key).select(COLUMNS).maybeSingle<SizeRow>()
  if (error) throw fail('The size could not be saved.', error)
  if (!row) throw new ConsoleError('This photograph was never measured.', null, false)
  await db.from('events').insert({ entity_type: 'agent_job', entity_id: photo.job_id, event: 'photo.size_edited', detail: { photo_id: photoId, text }, actor: operator.email })
  after(() => updateSavedDrafts(photo.storage_key, operator))
  return present(row)
}

/** The size picture of a phone photograph, by the version the page was given. */
export async function sizePictureKey(photoId: string): Promise<string | null> {
  const db = supabaseServer()
  const { data: photo } = await db.from('agent_job_photos').select('storage_key').eq('id', photoId).maybeSingle<{ storage_key: string }>()
  if (!photo) return null
  const { data } = await db.from('photo_sizes').select('image_key').eq('storage_key', photo.storage_key).maybeSingle<{ image_key: string | null }>()
  return data?.image_key ?? null
}
