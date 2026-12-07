import type { BinaryBitmap, BitArray, Code128Reader } from '@zxing/library'
import { aimInVideo, bandInVideo, isTrackingCode, sightingAt, type Rect, type Sighting } from '@/lib/dispatch/finder-scan'

/**
 * How the fulfilment finder reads a frame (D191). The browser's own `BarcodeDetector` where it reads Code 128 (Android
 * Chrome): every barcode in the frame with its box, at any angle. Elsewhere (iPhone Safari) zxing, Code 128 only and on
 * the aiming frame only, row by row so the order barcode beside a tracking one is passed over. A detector that throws
 * hands over to zxing for good, without stopping the camera. Order QC's camera does not use this file.
 */
/** `aim`: the aiming frame; `band`: what zxing reads (see `bandInVideo`); `view`: the part of the video the finder shows. All in
 * video pixels. */
export type Decode = (video: HTMLVideoElement, aim: Rect, band: Rect, view?: Rect) => Promise<Sighting[]> | Sighting[]
interface Detected { rawValue: string; boundingBox: Rect }
export interface Detector { detect(source: HTMLVideoElement): Promise<Detected[]> }
interface DetectorClass { new (options: { formats: string[] }): Detector; getSupportedFormats(): Promise<string[]> }

/** The browser's detector when it has one that reads Code 128, else null. */
export async function nativeDetector(scope: { BarcodeDetector?: DetectorClass } = globalThis as { BarcodeDetector?: DetectorClass }): Promise<Detector | null> {
  const Native = scope.BarcodeDetector
  if (!Native) return null
  try { return (await Native.getSupportedFormats()).includes('code_128') ? new Native({ formats: ['code_128'] }) : null } catch { return null }
}

/** Every Code 128 in a zxing bitmap of the band (drawn from `band` of the video), each with its own centre measured on both
 * axes (review, 7 Dec: a row's first barcode from the left, or a row's height, is not a barcode's place):
 * - every `step`-th row is read, both ways round (an upside-down slip), and every barcode along it, left to right;
 * - the rows where one value was read, one above the other, are one barcode: its top and bottom rows give its height;
 * - one that runs off the band's top or bottom has a centre nobody knows, so it is never in the aim.
 * `pick` then takes the tracking number whose centre is nearest the aim's. */
export function scanRows(bitmap: BinaryBitmap, reader: Code128Reader, newRow: (width: number) => BitArray, aim: Rect, band: Rect): Sighting[] {
  const height = bitmap.getHeight(), width = bitmap.getWidth(), step = Math.max(2, Math.round(height / 60)), hints = new Map()
  const hits: { value: string; x0: number; x1: number; y: number }[] = []
  /** The row with everything up to the found barcode's end white, so the next decode starts after it. zxing's end point is
   * the middle of the stop pattern, and half a stop pattern left in the row can pass for a start pattern and stop the next
   * search: the end is the first white run after it at least three average runs long (the stop pattern's own spaces are
   * one bar wide, a quiet zone ten). */
  const after = (row: BitArray, lo: number, hi: number) => {
    let runs = 0
    for (let i = Math.ceil(lo) + 1; i <= hi; i++) if (row.get(i) !== row.get(i - 1)) runs++
    const quiet = 3 * (hi - lo) / Math.max(1, runs)
    let end = width
    for (let i = Math.ceil(hi); i < width;) {
      const white = row.getNextUnset(i), black = white < width ? row.getNextSet(white) : width
      if (black - white >= quiet || black >= width) { end = white; break }
      i = black
    }
    const rest = newRow(width)
    for (let i = row.getNextSet(end); i < width; i = row.getNextSet(i + 1)) rest.set(i)
    return rest
  }
  let row = newRow(width)
  for (let y = 0; y < height; y += step) {
    try { row = bitmap.getBlackRow(y, row) } catch { continue }
    for (const reversed of [false, true]) {
      if (reversed) row.reverse()
      for (let rest = row; ;) {
        let value: string, a: number, b: number
        try { const result = reader.decodeRow(y, rest, hints), points = result.getResultPoints(); value = result.getText(); a = points[0].getX(); b = points[1].getX() } catch { break }
        const lo = Math.min(a, b), hi = Math.max(a, b)
        hits.push({ value, y, x0: reversed ? width - 1 - hi : lo, x1: reversed ? width - 1 - lo : hi })
        rest = after(rest, lo, hi)
      }
    }
  }
  const seen: Sighting[] = []
  for (const value of new Set(hits.map(hit => hit.value))) {
    const mine = hits.filter(hit => hit.value === value).sort((p, q) => p.y - q.y)
    // One barcode = its rows one under the other (a missed row allowed) at overlapping places along the row.
    const groups: (typeof mine)[] = []
    for (const hit of mine) {
      const group = groups.find(item => hit.y - item[item.length - 1].y <= 2 * step && item.some(other => hit.x0 <= other.x1 && other.x0 <= hit.x1))
      if (group) group.push(hit); else groups.push([hit])
    }
    for (const group of groups) {
      const top = group[0].y, bottom = group[group.length - 1].y
      const x0 = group.reduce((sum, hit) => sum + hit.x0, 0) / group.length, x1 = group.reduce((sum, hit) => sum + hit.x1, 0) / group.length
      const sighting = sightingAt(value, { x: band.x + x0, y: band.y + top, width: x1 - x0, height: bottom - top }, aim)
      seen.push(top < step || bottom >= height - step ? { ...sighting, inAim: false } : sighting)
    }
  }
  return seen
}

/** zxing on the aiming frame's band, drawn to a canvas at the video's own resolution. */
export async function zxingDecode(): Promise<Decode> {
  const [{ HTMLCanvasElementLuminanceSource }, { BinaryBitmap, BitArray, Code128Reader, HybridBinarizer }] = await Promise.all([import('@zxing/browser'), import('@zxing/library')])
  const canvas = document.createElement('canvas')
  const context = canvas.getContext('2d', { willReadFrequently: true })
  if (!context) throw new Error('This browser cannot read barcodes from the camera. Type the number.')
  const reader = new Code128Reader()
  return (video, aim, band) => {
    if (canvas.width !== band.width || canvas.height !== band.height) { canvas.width = band.width; canvas.height = band.height }
    context.drawImage(video, band.x, band.y, band.width, band.height, 0, 0, band.width, band.height)
    return scanRows(new BinaryBitmap(new HybridBinarizer(new HTMLCanvasElementLuminanceSource(canvas))), reader, width => new BitArray(width), aim, band)
  }
}

/** How often zxing looks at the band beside a running native detector. */
export const LOOK_MS = 1000
const inside = (box: Rect, area: Rect) => { const x = box.x + box.width / 2, y = box.y + box.height / 2; return x >= area.x && x <= area.x + area.width && y >= area.y && y <= area.y + area.height }
/** The native detector while it works, then zxing. While the native detector runs, zxing looks at the band about once a
 * second: when, twice, it reads a tracking number in the aim that the native detector did not report, the native detector
 * is dropped for the session (lead, 7 Dec: one that lists Code 128 yet reads nothing must not leave the desk with a camera
 * that reads nothing). A detector that throws is dropped at once. Both hand over without stopping the camera. */
export function finderDecoder(native: Detector | null, loadZxing: () => Promise<Decode> = zxingDecode, now: () => number = () => performance.now()): Decode {
  let detector = native, fallback: Promise<Decode> | null = null, zxing: Decode | null = null, lastLook = -Infinity, misses = 0
  const load = () => {
    if (!fallback) { fallback = loadZxing(); fallback.then(decode => { zxing = decode }, () => undefined) } // a failure surfaces on the next frame
    return fallback
  }
  if (!detector) load()
  return async (video, aim, band, view) => {
    if (detector) {
      let found: Sighting[]
      // Only what the packer can see counts, even as "in view": the camera's frame is taller than the finder, and a parcel
      // put down just out of the picture must not hold the next one back (FinderGate's gap) or be read.
      try { found = (await detector.detect(video)).filter(item => !view || inside(item.boundingBox, view)).map(item => sightingAt(item.rawValue, item.boundingBox, aim)) }
      catch { detector = null; return (await load())(video, aim, band) }
      if (now() - lastLook >= LOOK_MS) {
        lastLook = now()
        load() // the first look starts loading zxing; it looks once it is ready
        let looked: Sighting[] = []
        try { looked = zxing ? await zxing(video, aim, band) : [] } catch { /* a look that fails says nothing */ }
        const aimed = looked.filter(item => item.inAim && isTrackingCode(item.value))
        if (aimed.length) misses = aimed.some(item => !found.some(other => other.value === item.value)) ? misses + 1 : 0
        if (misses >= 2) { detector = null; return looked }
      }
      return found
    }
    return (await load())(video, aim, band)
  }
}

/** One decode per new video frame (none while the last is still running), the aiming frame recomputed each time from the
 * box the video is shown in. `onFrame` gets every frame, read or not; a decoder that fails for good ends in `onError`. */
export function runFinder(video: HTMLVideoElement, decode: Decode, onFrame: (sightings: Sighting[]) => void, onError: (cause: unknown) => void): { stop: () => void } {
  let stopped = false
  const next = () => {
    if (stopped) return
    if ('requestVideoFrameCallback' in video) video.requestVideoFrameCallback(() => void tick())
    else requestAnimationFrame(() => void tick())
  }
  const tick = async () => {
    if (stopped) return
    try {
      const box = { width: video.clientWidth, height: video.clientHeight }, frame = { width: video.videoWidth, height: video.videoHeight }
      const sightings = video.readyState >= 2 && frame.width && box.width ? await decode(video, aimInVideo(box, frame), bandInVideo(box, frame), aimInVideo(box, frame, { left: 0, right: 0, top: 0, bottom: 0 })) : []
      if (stopped) return
      onFrame(sightings)
    } catch (cause) { if (!stopped) { stopped = true; onError(cause) } return }
    next()
  }
  next()
  return { stop: () => { stopped = true } }
}
