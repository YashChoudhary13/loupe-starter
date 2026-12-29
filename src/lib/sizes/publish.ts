import type { SupabaseClient } from '@supabase/supabase-js'

import type { PublishImage } from '@/lib/publish/types'

import { parseSize, sizeText } from './text'

/**
 * D241: the size pictures of a product. In this list they follow its own pictures, so the first picture, the colours' pictures
 * and the recorded ids of `product_draft_images` stay as they are; in Shopify they stand right behind the first picture. Injected db, no `server-only`: the publish path is run by scripts too.
 */
export interface SizePicture extends PublishImage {
  /** `photo_sizes.storage_key`: where Shopify's id for it is remembered. */
  readonly sizeOf: string
}

interface Row { storage_key: string; size: unknown; image_key: string; shopify_media_id: string | null }

/** How a size picture is known among a product's pictures in Shopify. */
export const SIZE_ALT = 'Size guide: '

/** Never fails a publish: without its size picture a product goes out as it always did. */
export async function loadSizePictures(db: SupabaseClient, images: readonly PublishImage[]): Promise<readonly SizePicture[]> {
  return readSizePictures(db, images).catch((cause: unknown) => {
    console.error('size pictures left out of this product:', cause instanceof Error ? cause.message : String(cause))
    return []
  })
}

export async function readSizePictures(db: SupabaseClient, images: readonly PublishImage[]): Promise<readonly SizePicture[]> {
  if (images.length === 0) return []
  const { data: files, error: filesError } = await db.from('intake_files').select('id, agent_source_photo_id').in('id', [...new Set(images.map((i) => i.intakeFileId))])
  if (filesError) throw new Error(filesError.message)
  const photoOf = new Map(((files ?? []) as { id: string; agent_source_photo_id: string | null }[]).map((f) => [f.id, f.agent_source_photo_id]))
  const photoIds = [...new Set([...photoOf.values()].filter((id): id is string => id !== null))]
  if (photoIds.length === 0) return []
  const { data: photos, error: photosError } = await db.from('agent_job_photos').select('id, storage_key').in('id', photoIds)
  if (photosError) throw new Error(photosError.message)
  const keyOf = new Map(((photos ?? []) as { id: string; storage_key: string }[]).map((p) => [p.id, p.storage_key]))
  // `edited_text`: a person took this size away; its picture would still say it.
  const { data: sizes, error: sizesError } = await db.from('photo_sizes').select('storage_key, size, image_key, shopify_media_id')
    .in('storage_key', [...keyOf.values()]).not('image_key', 'is', null).is('edited_text', null)
  if (sizesError) throw new Error(sizesError.message)
  const rows = new Map(((sizes ?? []) as Row[]).map((r) => [r.storage_key, r]))
  const out: SizePicture[] = []
  const shown = new Set<string>()
  for (const image of images) {
    const row = rows.get(keyOf.get(photoOf.get(image.intakeFileId) ?? '') ?? '')
    if (!row) continue
    const size = parseSize(row.size)
    // Five colours of one pendant need one size picture; a set's pendant and earring need one each.
    const what = size.parts[0]?.name ?? size.length?.name ?? ''
    if (shown.has(what)) continue
    shown.add(what)
    out.push({
      sizeOf: row.storage_key, imageVersionId: `size:${row.storage_key}`, intakeFileId: image.intakeFileId, position: images.length + out.length,
      storageKey: row.image_key, description: `${SIZE_ALT}${sizeText(size)}, approximate`, shopifyMediaId: row.shopify_media_id, colourValue: null,
      filename: `size-${row.image_key.split('/').at(-1)}`,
    })
  }
  return out
}

/** So the next save keeps the file instead of uploading it again. A lost id only costs that upload. */
export async function rememberSizeMedia(db: SupabaseClient, pictures: readonly SizePicture[], mediaIds: readonly (string | null)[]): Promise<void> {
  for (const [i, picture] of pictures.entries()) {
    const { error } = await db.from('photo_sizes').update({ shopify_media_id: mediaIds[i] ?? null }).eq('storage_key', picture.sizeOf).eq('image_key', picture.storageKey)
    if (error) console.error(`size picture's Shopify id not kept: ${error.message}`)
  }
}
