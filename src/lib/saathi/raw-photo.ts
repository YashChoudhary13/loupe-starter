import sharp from 'sharp'

import { ConsoleError } from '@/lib/console/mutations'
import { photoObject } from '@/lib/find/server'
import { supabaseServer } from '@/lib/supabase/server'

/** D244: the raw photographs of one product, for Qimati Saathi to send to a customer who asks. Products only: a parcel photograph
 * shows a buyer's address and has no way out here. */
export const PRODUCT_CODE = /^[A-Z]{1,4}[0-9]{1,8}$/
export interface RawRow { code: string; kind: 'phone' | 'original'; photo_id: string; taken_at: string }

/** `find_raw_photos` searches by the first letters of a code, so RS28 also finds RS284: only the exact code counts. The phone
 * photographs when there are any, else the Drive originals; the oldest first, as the listing was made from it. */
export function photosOf(rows: readonly RawRow[], code: string): RawRow[] {
  const own = [...new Map(rows.filter(row => row.code === code && (row.kind === 'phone' || row.kind === 'original')).map(row => [row.photo_id, row])).values()]
  const phone = own.filter(row => row.kind === 'phone')
  return (phone.length ? phone : own).sort((a, b) => a.taken_at.localeCompare(b.taken_at))
}

/** A JPEG WhatsApp takes (its limit is 5 MB; phone photographs are 1 to 16 MB), turned upright. sharp keeps no metadata, so the
 * place and the phone it was taken with do not leave Loupe. */
export const forWhatsApp = (bytes: Buffer): Promise<Buffer> => sharp(bytes, { failOn: 'error' }).rotate().resize(2048, 2048, { fit: 'inside', withoutEnlargement: true }).jpeg({ quality: 84 }).toBuffer()

/** Photograph number `index` (from 0) of a product that has been published -> its bytes and how many there are, or null. */
export async function rawPhoto(code: string, index: number): Promise<{ bytes: Buffer; count: number } | null> {
  const db = supabaseServer()
  const live = await db.from('product_drafts').select('id').eq('reserved_sku', code).eq('status', 'published').limit(1)
  if (live.error) throw new ConsoleError('The product could not be read.', live.error.message, true)
  if (!live.data.length) return null
  const { data, error } = await db.rpc('find_raw_photos', { p_prefix: code, p_limit: 60 })
  if (error) throw new ConsoleError('Raw photos could not be searched.', error.message, true)
  const photos = photosOf((data ?? []) as RawRow[], code), row = photos[index]
  return row ? { bytes: await forWhatsApp((await photoObject(row.kind, row.photo_id)).bytes), count: photos.length } : null
}
