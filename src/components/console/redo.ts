import type { PhotoSummary } from '@/lib/console/types'

import type { EditorForm } from './DraftEditor'

/**
 * D242: which photographs just got their corrected picture. `waiting` remembers the newest version each one had while
 * Claude worked on it, and is kept by the caller between calls. The mark can clear through any read of the product (the
 * poll, an autosave's reply, Save draft), so this looks at the photographs themselves and not at who fetched them.
 */
export function landedRedos(waiting: Map<string, number>, photos: readonly PhotoSummary[]): Map<string, string> {
  const landed = new Map<string, string>()
  for (const photo of photos) {
    const newest = [...photo.versions].sort((a, b) => b.versionNo - a.versionNo)[0]
    if (!newest) continue
    if (photo.reenhanceJobId) {
      if (!waiting.has(photo.intakeFileId)) waiting.set(photo.intakeFileId, newest.versionNo)
      continue
    }
    const before = waiting.get(photo.intakeFileId)
    waiting.delete(photo.intakeFileId)
    if (before !== undefined && newest.versionNo > before) landed.set(photo.intakeFileId, newest.id)
  }
  return landed
}

export function mergePhotos(photos: readonly PhotoSummary[], fresh: readonly PhotoSummary[]): readonly PhotoSummary[] {
  return photos.map((photo) => fresh.find((f) => f.intakeFileId === photo.intakeFileId) ?? photo)
}

/** What Claude understood and changed, or that it gave up. Only for a picture somebody pressed Redo on. */
export function redoAnswer(photo: PhotoSummary): string | null {
  if (photo.reenhanceJobId || !photo.agentNote) return null
  return photo.versions.length > 1 || photo.agentNote.startsWith('Not fixed') ? photo.agentNote : null
}

/**
 * A corrected picture is pushed to Shopify behind the open form's back, which moves the draft's `updated_at`, and the next save is
 * refused as if somebody else had edited it. True when nothing else happened: the record equals what this form last saved, and any
 * picture that changed there is already the one in this form. A picture the form has not seen yet keeps the refusal, or the save would
 * put the wrong one back.
 */
export function onlyOwnPicturesMoved(record: EditorForm, saved: EditorForm, form: EditorForm): boolean {
  const rest = (f: EditorForm) => JSON.stringify({ ...f, allowZeroStock: false, images: f.images.map((image) => ({ ...image, imageVersionId: '' })) })
  if (rest(record) !== rest(saved)) return false
  const version = (f: EditorForm, intakeFileId: string) => f.images.find((image) => image.intakeFileId === intakeFileId)?.imageVersionId
  return record.images.every((image) =>
    image.imageVersionId === version(saved, image.intakeFileId) || image.imageVersionId === version(form, image.intakeFileId))
}
