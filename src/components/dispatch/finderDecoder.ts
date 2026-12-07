import type { BinaryBitmap, BitArray, Code128Reader } from '@zxing/library'
import { aimInVideo, bandInVideo, isTrackingCode, sightingAt, type Rect, type Sighting } from '@/lib/dispatch/finder-scan'

/**
 * How the fulfilment finder reads a frame (D191). The browser's own `BarcodeDetector` where it reads Code 128 (Android
 * Chrome): every barcode in the frame with its box, at any angle. Elsewhere (iPhone Safari) zxing, Code 128 only and on
 * the aiming frame only, row by row so the order barcode beside a tracking one is passed over. A detector that throws
 * hands over to zxing for good, without stopping the camera. Order QC's camera does not use this file.
 */
/** `aim`: the aiming frame; `band`: its band across the visible width (see `bandInVideo`), both in video pixels. */
export type Decode = (video: HTMLVideoElement, aim: Rect, band: Rect) => Promise<Sighting[]> | Sighting[]
interface Detected { rawValue: string; boundingBox: Rect }
export interface Detector { detect(source: HTMLVideoElement): Promise<Detected[]> }
interface DetectorClass { new (options: { formats: string[] }): Detector; getSupportedFormats(): Promise<string[]> }

/** The browser's detector when it has one that reads Code 128, else null. */
export async function nativeDetector(scope: { BarcodeDetector?: DetectorClass } = globalThis as { BarcodeDetector?: DetectorClass }): Promise<Detector | null> {
  const Native = scope.BarcodeDetector
  if (!Native) return null
  try { return (await Native.getSupportedFormats()).includes('code_128') ? new Native({ formats: ['code_128'] }) : null } catch { return null }
}

/** Every Code 128 a zxing bitmap of the band (drawn from `band` of the video) holds, scanning rows from the middle out.
 * Stops at the first tracking number in the aiming frame (the nearest its centre); an order barcode, or a barcode off to
 * the side, found first is kept and the rows go on. */
export function scanRows(bitmap: BinaryBitmap, reader: Code128Reader, newRow: (width: number) => BitArray, aim: Rect, band: Rect): Sighting[] {
  const height = bitmap.getHeight(), middle = height >> 1, step = Math.max(1, Math.round(height / 32))
  const seen: Sighting[] = [], hints = new Map()
  let row = newRow(bitmap.getWidth())
  for (let i = 0; ; i++) {
    const y = middle + step * Math.ceil(i / 2) * (i % 2 ? 1 : -1)
    if (y < 0 || y >= height) break
    try { row = bitmap.getBlackRow(y, row) } catch { continue }
    for (let attempt = 0; attempt < 2; attempt++) {
      if (attempt) row.reverse() // an upside-down slip
      let found: Sighting
      try {
        const result = reader.decodeRow(y, row, hints), [start, end] = result.getResultPoints()
        const x0 = Math.min(start.getX(), end.getX()), x1 = Math.max(start.getX(), end.getX())
        found = sightingAt(result.getText(), { x: band.x + x0, y: band.y + y, width: x1 - x0, height: 0 }, aim)
      } catch { continue }
      if (!seen.some(sighting => sighting.value === found.value)) seen.push(found)
      if (found.inAim && isTrackingCode(found.value)) return seen
      break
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

/** The native detector while it works, then zxing (loaded only when needed). */
export function finderDecoder(native: Detector | null, loadZxing: () => Promise<Decode> = zxingDecode): Decode {
  let detector = native, fallback: Promise<Decode> | null = null
  const load = () => { fallback ??= loadZxing(); fallback.catch(() => undefined); return fallback } // its failure surfaces on the next frame
  if (!detector) load()
  return async (video, aim, band) => {
    if (detector) {
      try { return (await detector.detect(video)).map(found => sightingAt(found.rawValue, found.boundingBox, aim)) } catch { detector = null }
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
      const sightings = video.readyState >= 2 && frame.width && box.width ? await decode(video, aimInVideo(box, frame), bandInVideo(box, frame)) : []
      if (stopped) return
      onFrame(sightings)
    } catch (cause) { if (!stopped) { stopped = true; onError(cause) } return }
    next()
  }
  next()
  return { stop: () => { stopped = true } }
}
