import { describe, expect, it, vi } from 'vitest'
import bwipjs from 'bwip-js/node'
import { BinaryBitmap, BitArray, Code128Reader, HybridBinarizer, RGBLuminanceSource } from '@zxing/library'
import { finderDecoder, nativeDetector, runFinder, scanRows, type Decode, type Detector } from '@/components/dispatch/finderDecoder'
import { pick } from '@/lib/dispatch/finder-scan'

const X1 = 'X40000731601', ORDER = 'Qimati9736'
const aim = { x: 0, y: 0, width: 100, height: 50 }
const video = { readyState: 4, videoWidth: 1080, videoHeight: 1920, clientWidth: 360, clientHeight: 190 } as unknown as HTMLVideoElement

/** A white picture with Code 128 barcodes drawn at `rows` (top, bottom), 3 px a module, like a slip in the aiming frame. */
function picture(codes: { text: string; top: number; bottom: number; left?: number }[], width = 600, height = 120) {
  const pixels = new Uint8ClampedArray(width * height).fill(255)
  for (const { text, top, bottom, left = 100 } of codes) {
    let x = left, bar = true
    for (const w of (bwipjs.raw({ bcid: 'code128', text })[0] as { sbs: number[] }).sbs) {
      if (bar) for (let y = top; y < bottom; y++) pixels.fill(0, y * width + x, y * width + x + w * 3)
      x += w * 3; bar = !bar
    }
  }
  return new BinaryBitmap(new HybridBinarizer(new RGBLuminanceSource(pixels, width, height)))
}
/** The band is the whole picture, as if drawn from video pixel (0, 1000); the aiming frame leaves 12% each side. */
const band = { x: 0, y: 1000, width: 600, height: 120 }, aimed = { x: 72, y: 1000, width: 456, height: 120 }
const rows = (bitmap: BinaryBitmap) => scanRows(bitmap, new Code128Reader(), width => new BitArray(width), aimed, band)

describe('zxing on the aiming frame, row by row (iPhone)', () => {
  it('passes over the order barcode nearer the centre and finds the tracking barcode beside it', () => {
    const seen = rows(picture([{ text: ORDER, top: 45, bottom: 75 }, { text: X1, top: 85, bottom: 115 }]))
    expect(seen.map(s => s.value)).toEqual([ORDER, X1])
    expect(pick(seen)).toBe(X1)
  })
  it('stops at a tracking barcode in the middle without looking further', () => {
    expect(rows(picture([{ text: X1, top: 45, bottom: 75 }, { text: ORDER, top: 85, bottom: 115 }])).map(s => s.value)).toEqual([X1])
  })
  it('gives the order barcode alone as it is (the server answers it as today)', () => {
    expect(rows(picture([{ text: ORDER, top: 45, bottom: 75 }])).map(s => s.value)).toEqual([ORDER])
  })
  it('a tracking barcode off to the side of the aiming frame is seen but not in it', () => {
    const [seen] = rows(picture([{ text: X1, top: 45, bottom: 75, left: 900 }], 1400))
    expect(seen).toMatchObject({ value: X1, inAim: false })
  })
  it('finds nothing in an empty frame', () => {
    expect(rows(picture([]))).toEqual([])
  })
})

describe('which reader the finder uses', () => {
  const Native = (formats: string[] | Error) => {
    const Class = vi.fn(function (this: object, options: { formats: string[] }) { Object.assign(this, { options, detect: async () => [] }) }) as unknown as { new (o: { formats: string[] }): Detector; getSupportedFormats(): Promise<string[]> }
    Class.getSupportedFormats = async () => { if (formats instanceof Error) throw formats; return formats }
    return Class
  }
  it('the browser\'s own detector where it reads Code 128', async () => {
    const detector = await nativeDetector({ BarcodeDetector: Native(['qr_code', 'code_128']) })
    expect(detector).toMatchObject({ options: { formats: ['code_128'] } })
  })
  it('zxing where there is no detector, or it cannot read Code 128, or it will not say', async () => {
    expect(await nativeDetector({})).toBeNull()
    expect(await nativeDetector({ BarcodeDetector: Native(['qr_code', 'ean_13']) })).toBeNull()
    expect(await nativeDetector({ BarcodeDetector: Native(new Error('NotSupportedError')) })).toBeNull()
  })
  it('loads zxing at once when there is no detector, and not at all while the detector works', async () => {
    const load = vi.fn(async (): Promise<Decode> => () => [])
    finderDecoder(null, load)
    expect(load).toHaveBeenCalledTimes(1)
    const native: Detector = { detect: async () => [{ rawValue: X1, boundingBox: { x: 10, y: 10, width: 60, height: 20 } }] }
    const other = vi.fn(async (): Promise<Decode> => () => [])
    expect(await finderDecoder(native, other)(video, aim, aim)).toMatchObject([{ value: X1, inAim: true }])
    expect(other).not.toHaveBeenCalled()
  })
  it('a detector that throws hands over to zxing for good, and the camera keeps running', async () => {
    const detect = vi.fn(async () => { throw new Error('NotSupportedError: no barcode service') })
    const zxing = vi.fn(() => [{ value: X1, inAim: true, off: 0 }])
    const decode = finderDecoder({ detect }, async () => zxing)
    const callbacks: (() => void)[] = []
    const camera = { ...video, requestVideoFrameCallback: (callback: () => void) => { callbacks.push(callback); return callbacks.length } } as unknown as HTMLVideoElement
    const frames: string[][] = [], errors: unknown[] = []
    runFinder(camera, decode, sightings => frames.push(sightings.map(s => s.value)), cause => errors.push(cause))
    for (let i = 0; i < 3; i++) { callbacks.shift()!(); await new Promise(resolve => setTimeout(resolve, 0)) }
    expect(frames).toEqual([[X1], [X1], [X1]])
    expect(errors).toEqual([])
    expect(detect).toHaveBeenCalledTimes(1)
    expect(zxing).toHaveBeenCalledTimes(3)
    expect(callbacks.length).toBe(1) // still asking for the next frame
  })
  it('a decoder that fails for good stops the loop and says so once', async () => {
    const callbacks: (() => void)[] = []
    const camera = { ...video, requestVideoFrameCallback: (callback: () => void) => { callbacks.push(callback); return 1 } } as unknown as HTMLVideoElement
    const errors: unknown[] = []
    runFinder(camera, () => { throw new Error('no canvas') }, () => {}, cause => errors.push(cause))
    callbacks.shift()!(); await new Promise(resolve => setTimeout(resolve, 0))
    expect(errors.length).toBe(1); expect(callbacks.length).toBe(0)
  })
})
