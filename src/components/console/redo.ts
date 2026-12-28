import type { PhotoSummary } from '@/lib/console/types'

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
