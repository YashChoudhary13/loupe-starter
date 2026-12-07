import { describe, expect, it, vi } from 'vitest'
import bwipjs from 'bwip-js/node'
import { BinaryBitmap, BitArray, Code128Reader, HybridBinarizer, RGBLuminanceSource } from '@zxing/library'
import { finderDecoder, nativeDetector, runFinder, scanRows, type Decode, type Detector } from '@/components/dispatch/finderDecoder'
import { pick } from '@/lib/dispatch/finder-scan'

const X1 = 'X40000731601', ORDER = 'Qimati9736'
const aim = { x: 0, y: 0, width: 100, height: 50 }
const video = { readyState: 4, videoWidth: 1080, videoHeight: 1920, clientWidth: 360, clientHeight: 190 } as unknown as HTMLVideoElement

/** A white picture with Code 128 barcodes drawn at rows `top`..`bottom` from `left`, 3 px a module (`flip`: upside down). */
function picture(codes: { text: string; top: number; bottom: number; left?: number; flip?: boolean }[], width = 1400, height = 240) {
  const pixels = new Uint8ClampedArray(width * height).fill(255)
  for (const { text, top, bottom, left = 500, flip = false } of codes) {
    const widths = (bwipjs.raw({ bcid: 'code128', text })[0] as { sbs: number[] }).sbs
    let x = left, bar = true
    for (const w of flip ? [...widths].reverse() : widths) {
      if (bar) for (let y = Math.max(0, top); y < Math.min(height, bottom); y++) pixels.fill(0, y * width + x, y * width + x + w * 3)
      x += w * 3; bar = !bar
    }
  }
  return new BinaryBitmap(new HybridBinarizer(new RGBLuminanceSource(pixels, width, height)))
}
/** As the finder draws it: the band is the whole picture, from video pixel (0, 1000); the aiming frame is its middle half
 * in height and leaves 12% each side. A barcode at 3 px a module is about 370 px wide. */
const band = { x: 0, y: 1000, width: 1400, height: 240 }, aimed = { x: 168, y: 1060, width: 1064, height: 120 }
const rows = (bitmap: BinaryBitmap) => scanRows(bitmap, new Code128Reader(), width => new BitArray(width), aimed, band)
const X2 = 'X40000731701', X3 = 'X40000731801'

describe('zxing on the band, every barcode with its own centre (iPhone)', () => {
  it('passes over the order barcode nearer the centre and finds the tracking barcode beside it', () => {
    const seen = rows(picture([{ text: ORDER, top: 100, bottom: 140 }, { text: X1, top: 150, bottom: 175 }]))
    expect(seen.map(s => s.value).sort()).toEqual([X1, ORDER].sort())
    expect(pick(seen)).toBe(X1)
  })
  it('gives the order barcode alone as it is (the server answers it as today)', () => {
    expect(pick(rows(picture([{ text: ORDER, top: 100, bottom: 140 }])))).toBe(ORDER)
  })
  it('a neighbour poking into the left of the aim on the same rows: every barcode of the row is read, the middle one is taken (review F3)', () => {
    const seen = rows(picture([{ text: X2, top: 90, bottom: 150, left: 10 }, { text: X1, top: 90, bottom: 150, left: 580 }, { text: X3, top: 90, bottom: 150, left: 1020 }]))
    expect(seen.map(s => s.value).sort()).toEqual([X1, X2, X3])
    expect(pick(seen)).toBe(X1)
  })
  it('a neighbour from above whose bars only reach into the band is never in the aim (review V1)', () => {
    const seen = rows(picture([{ text: X2, top: -60, bottom: 14 }]))
    expect(seen.map(s => s.value)).toEqual([X2]); expect(seen[0].inAim).toBe(false)
    expect(pick(seen)).toBeNull()
  })
  it('a neighbour above the aim, wholly in the band, is seen with its true centre and not in the aim', () => {
    const [seen] = rows(picture([{ text: X2, top: 10, bottom: 50 }]))
    expect(seen).toMatchObject({ value: X2, inAim: false })
  })
  it('a barcode spanning the band\'s middle rows is taken', () => {
    expect(pick(rows(picture([{ text: X1, top: 80, bottom: 160 }])))).toBe(X1)
  })
  it('an upside-down slip is read where it is: its centre is not mirrored', () => {
    const [seen] = rows(picture([{ text: X1, top: 90, bottom: 150, left: 20, flip: true }]))
    expect(seen.value).toBe(X1); expect(seen.inAim).toBe(true); expect(seen.off).toBeGreaterThan(0.25) // left of the centre, as drawn
  })
  it('a tracking barcode whose centre is off to the side of the aiming frame is seen but not in it', () => {
    const narrow = { ...aimed, x: 400, width: 600 } // the corners nearer the middle; the barcode's centre is near x 1212
    const [seen] = scanRows(picture([{ text: X1, top: 90, bottom: 150, left: 1028 }]), new Code128Reader(), width => new BitArray(width), narrow, band)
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
  it('loads zxing at once when there is no detector; beside a working detector only for its once-a-second look', async () => {
    const load = vi.fn(async (): Promise<Decode> => () => [])
    finderDecoder(null, load)
    expect(load).toHaveBeenCalledTimes(1)
    const native: Detector = { detect: async () => [{ rawValue: X1, boundingBox: { x: 10, y: 10, width: 60, height: 20 } }] }
    const look = vi.fn(() => [{ value: X1, inAim: true, off: 0 }])
    let t = 0
    const decode = finderDecoder(native, async () => look, () => t)
    for (; t < 3500; t += 100) expect(await decode(video, aim, aim)).toMatchObject([{ value: X1, inAim: true }])
    expect(look.mock.calls.length).toBeGreaterThanOrEqual(2); expect(look.mock.calls.length).toBeLessThanOrEqual(4) // about once a second
  })
  it('the native detector counts only what the finder shows: a parcel put down outside the picture is not seen', async () => {
    const native: Detector = { detect: async () => [{ rawValue: X1, boundingBox: { x: 10, y: 10, width: 60, height: 20 } }, { rawValue: X2, boundingBox: { x: 10, y: 400, width: 60, height: 20 } }] }
    const decode = finderDecoder(native, async () => () => [], () => 0)
    expect((await decode(video, aim, aim, { x: 0, y: 0, width: 100, height: 100 })).map(item => item.value)).toEqual([X1])
  })
  it('a detector that lists Code 128 yet never reads hands over to zxing after two looks that read a tracking number (lead, 7 Dec)', async () => {
    const detect = vi.fn(async () => [])
    const zxing = vi.fn(() => [{ value: X1, inAim: true, off: 0 }])
    let t = 0
    const decode = finderDecoder({ detect }, async () => zxing, () => t)
    const frames: string[][] = []
    for (; t < 4000; t += 100) frames.push((await decode(video, aim, aim)).map(item => item.value))
    expect(frames.slice(0, 5).flat()).toEqual([]) // the native detector, and nothing in it
    expect(frames.at(-1)).toEqual([X1]) // zxing now
    const calls = detect.mock.calls.length
    await decode(video, aim, aim); expect(detect.mock.calls.length).toBe(calls) // for the session
  })
  it('a detector that reads what zxing reads is kept; a look that reads nothing in the aim proves nothing', async () => {
    const native: Detector = { detect: vi.fn(async () => [{ rawValue: X1, boundingBox: { x: 10, y: 10, width: 60, height: 20 } }]) }
    let t = 0, seen: { value: string; inAim: boolean; off: number }[] = [{ value: X1, inAim: true, off: 0 }]
    const decode = finderDecoder(native, async () => () => seen, () => t)
    for (; t < 3000; t += 100) await decode(video, aim, aim)
    seen = [{ value: X2, inAim: false, off: 2 }]
    for (; t < 6000; t += 100) await decode(video, aim, aim)
    const before = (native.detect as ReturnType<typeof vi.fn>).mock.calls.length
    await decode(video, aim, aim); expect((native.detect as ReturnType<typeof vi.fn>).mock.calls.length).toBe(before + 1)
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
