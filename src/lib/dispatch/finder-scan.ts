import { orderScan } from '@/lib/qc/order-scan'
import { normalizeTracking, trackingProblem } from './carrier'

/**
 * The fulfilment camera (D191, the scan's finder): which barcode in a frame is the parcel's, and when a read counts.
 * Order QC's camera keeps its own gate (`src/lib/qc/camera-scan-gate.ts`): there a second read counts a piece twice, so
 * the view must clear between pouches. Here a second read of the same number is harmless (the server answers ALREADY
 * SENT), so the same number is held back while in view and a different one needs only a short gap (`GAP_MS`).
 */

/** The aiming frame drawn on the finder, as fractions of the camera box (the corners' CSS uses the same numbers). */
export const AIM = { left: 0.12, right: 0.12, top: 0.30, bottom: 0.28 } as const
export interface Size { width: number; height: number }
export interface Rect { x: number; y: number; width: number; height: number }

/** The aiming frame in the video's own pixels: the video fills the box with `object-cover`, so it is scaled up until both
 * sides cover the box and centred, and the box shows only its middle. */
export function aimInVideo(box: Size, video: Size, aim: { left: number; right: number; top: number; bottom: number } = AIM): Rect {
  const scale = Math.max(box.width / video.width, box.height / video.height)
  const offsetX = (box.width - video.width * scale) / 2, offsetY = (box.height - video.height * scale) / 2
  const left = (box.width * aim.left - offsetX) / scale, top = (box.height * aim.top - offsetY) / scale
  const right = (box.width * (1 - aim.right) - offsetX) / scale, bottom = (box.height * (1 - aim.bottom) - offsetY) / scale
  const x = Math.max(0, Math.floor(left)), y = Math.max(0, Math.floor(top))
  return { x, y, width: Math.min(video.width, Math.ceil(right)) - x, height: Math.min(video.height, Math.ceil(bottom)) - y }
}

/** What zxing reads: the whole visible width, so a barcode as wide as the frame keeps its quiet zones, and half the
 * frame's height again above and below it, so a barcode whose centre is in the frame is seen whole and its centre
 * measured. A barcode is still taken only when its own centre, on both axes, is inside the corners. */
const HALF = (1 - AIM.top - AIM.bottom) / 2
export const bandInVideo = (box: Size, video: Size): Rect => aimInVideo(box, video, { left: 0, right: 0, top: Math.max(0, AIM.top - HALF), bottom: Math.max(0, AIM.bottom - HALF) })

/** One barcode the decoder saw: whether it lies in the aiming frame, and how far from its centre (0 = the centre). */
export interface Sighting { value: string; inAim: boolean; off: number }

/** A barcode found at `box` (video pixels): in the aiming frame when its centre is. */
export function sightingAt(value: string, box: Rect, aim: Rect): Sighting {
  const cx = box.x + box.width / 2, cy = box.y + box.height / 2
  const inAim = cx >= aim.x && cx <= aim.x + aim.width && cy >= aim.y && cy <= aim.y + aim.height
  const off = Math.hypot((cx - (aim.x + aim.width / 2)) / (aim.width || 1), (cy - (aim.y + aim.height / 2)) / (aim.height || 1))
  return { value, inAim, off }
}

/** A tracking number by the scan's own rules (`resolve` in scan.ts): not the slip's order barcode, and a number the
 * server would look up. */
export const isTrackingCode = (value: string): boolean => !orderScan(value) && !trackingProblem(normalizeTracking(value))

/** The barcode this frame offers: in the aiming frame only; a tracking number first (the order barcode beside it is
 * ignored), the one nearest the centre first; anything else in the frame (the order barcode alone) as today. */
export function pick(sightings: readonly Sighting[]): string | null {
  const aimed = sightings.filter(sighting => sighting.inAim).sort((a, b) => a.off - b.off)
  return (aimed.find(sighting => isTrackingCode(sighting.value)) ?? aimed[0])?.value ?? null
}

export type FinderState = 'ready' | 'steady' | 'read' | 'paused'
/** Two reads of one number at least this far apart make it steady. */
export const STEADY_MS = 150
/** The number just read is not read again until it has been out of view this long. */
export const AGAIN_MS = 3000
/** A different number counts only once the one just read has been out of view this long (lead, 7 Dec): the reader never
 * hops to a second slip while the first is in view, and a parcel lying under the one just moved counts after the gap. */
export const GAP_MS = 400
/** A candidate not seen again within this long starts over; the number just read counts as in view this long after it
 * was last seen (a decoder misses some frames, and the words must not flicker). */
const CANDIDATE_MS = 600

export class FinderGate {
  private candidate: string | null = null
  private candidateSince = 0
  private candidateSeen = 0
  private last: string | null = null
  private lastSeen = -Infinity
  private lastFrameAt: number | null = null

  pause() { this.candidate = null }

  observe(sightings: readonly Sighting[], now: number, paused = false): { state: FinderState; code?: string } {
    // A suspended tab or a stalled decoder: what came before is not a steady read.
    if (this.lastFrameAt !== null && (now - this.lastFrameAt > 1500 || now < this.lastFrameAt)) this.candidate = null
    this.lastFrameAt = now
    // Out of view long enough: the number may be read again like any other (the server answers ALREADY SENT).
    if (now - this.lastSeen >= AGAIN_MS) this.last = null
    if (this.last !== null && sightings.some(sighting => sighting.value === this.last)) this.lastSeen = now
    const lastInView = this.last !== null && now - this.lastSeen < CANDIDATE_MS
    if (paused) { this.pause(); return { state: 'paused' } }

    const code = pick(sightings)
    const tooSoon = code !== null && this.last !== null && code !== this.last && now - this.lastSeen < GAP_MS
    if (code === null || code === this.last || tooSoon) {
      if (code !== null || now - this.candidateSeen > CANDIDATE_MS) this.candidate = null
      return { state: this.candidate ? 'steady' : lastInView ? 'read' : 'ready' }
    }
    if (code !== this.candidate || now - this.candidateSeen > CANDIDATE_MS) {
      this.candidate = code; this.candidateSince = now; this.candidateSeen = now
      return { state: 'steady' }
    }
    this.candidateSeen = now
    if (now - this.candidateSince < STEADY_MS) return { state: 'steady' }
    // Latch synchronously, before React can render the pending server request.
    this.candidate = null; this.last = code; this.lastSeen = now
    return { state: 'read', code }
  }
}
