import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import sharp, { type Sharp } from 'sharp'

/**
 * D218 (P5): every barcode in a parcel photograph, and what each one is. The delivery partner photographs each parcel:
 * the slip's top with Loupe's order barcode (Code 128 `Qimati<n>`) and the courier's roll sticker (Code 128) on it.
 *
 * The recipe is the one that read 21 of the 22 barcodes on the partner's 11 photographs of 16 Dec 2026 (WhatsApp's 1600
 * px; the 22nd is an older slip printed without an order barcode): four turns, two scales, and a contrast pass, every
 * barcode of every pass kept (one plain pass read 17). Measured the same day: the installed @zxing/library read 10 of
 * the 22, so the decoder is zxing-wasm (ZXing-C++, the engine of the measurement). About 0.7 s a photograph, of which
 * 0.2 s is the decoder on the main thread; the image work runs on sharp's threads.
 */

export type StickerKind = 'D' | 'X' | 'V' | 'Tirupati' | 'Delhivery'
export type Code = { kind: 'order'; order: number; text: string } | { kind: StickerKind | 'other'; text: string }
export interface Sticker { kind: StickerKind; number: string }
/** What a photograph shows: its distinct order numbers and stickers. Anything else decoded is left out. */
export interface Codes { orders: number[]; stickers: Sticker[] }
export type Pair = { order: number } & Sticker

/** The shapes seen on the parcels (8 to 16 Dec 2026), never a checksum: DTDC D, X and V (Premium) are a letter and 10
 * digits, Tirupati 12 digits (the hand list's shape), Delhivery's waybill 14 digits. */
const SHAPES: readonly (readonly [StickerKind, RegExp])[] = [['D', /^D\d{10}$/], ['X', /^X\d{10}$/], ['V', /^V\d{10}$/], ['Tirupati', /^\d{12}$/], ['Delhivery', /^\d{14}$/]]

export function classify(text: string): Code {
  const order = /^Qimati([1-9]\d{0,7})$/.exec(text)
  if (order) return { kind: 'order', order: Number(order[1]), text }
  return { kind: SHAPES.find(([, shape]) => shape.test(text))?.[0] ?? 'other', text }
}

export function codesOf(texts: readonly string[]): Codes {
  const codes = [...new Set(texts)].map(classify)
  return {
    orders: codes.flatMap(code => (code.kind === 'order' && 'order' in code ? [code.order] : [])),
    stickers: codes.flatMap(code => (code.kind !== 'order' && code.kind !== 'other' ? [{ kind: code.kind, number: code.text }] : [])),
  }
}

/** Exactly one order barcode and exactly one sticker barcode, or null. Nothing a model read ever makes a pair. */
export const pairOf = (codes: Codes): Pair | null => (codes.orders.length === 1 && codes.stickers.length === 1 ? { order: codes.orders[0], ...codes.stickers[0] } : null)

// --- the decoder ------------------------------------------------------------------------------------------------------

const PASSES = [0, 90, 180, 270].flatMap(turn => [1, 2].flatMap(scale => [false, true].map(contrast => ({ turn, scale, contrast }))))
/** D230: tried in turn, only on a photograph whose first passes gave no exact pair, until they do. On the 23 photographs of 21
 * and 22 Dec 2026 left "To check" they read 11 more barcodes, all right: faint print under shiny tape needs sharpening, and a
 * sticker put on at a slant (Qimati10691's) a turn of a few degrees, which the decoder's own rotation does not try. */
const HARD: readonly { turn: number; scale: number; sharp?: true }[] = [
  { turn: 0, scale: 1, sharp: true }, { turn: 0, scale: 1.5, sharp: true }, { turn: 6, scale: 1.5, sharp: true }, { turn: -6, scale: 1.5, sharp: true },
  { turn: 6, scale: 2 }, { turn: -6, scale: 2 }, { turn: 12, scale: 1.5 }, { turn: -12, scale: 1.5 },
]
/** A larger photograph is shrunk to this long edge first, so the doubled pass stays near 4000 px. */
const LONG_EDGE = 2000

type Zxing = typeof import('zxing-wasm/reader')
let ready: Promise<Zxing> | null = null
/** Loaded on the first photograph only, so with PHOTO_FULFIL off nothing depends on it loading. zxing-wasm fetches its
 * .wasm from a CDN unless it is handed the file: it is read from node_modules, once. */
function decoder(): Promise<Zxing> {
  ready ??= (async () => {
    const zxing = await import('zxing-wasm/reader')
    const file = readFileSync(join(process.cwd(), 'node_modules', 'zxing-wasm', 'dist', 'reader', 'zxing_reader.wasm'))
    await zxing.prepareZXingModule({ overrides: { wasmBinary: file.buffer.slice(file.byteOffset, file.byteOffset + file.byteLength) }, fireImmediately: true })
    return zxing
  })().catch(cause => { ready = null; throw cause })
  return ready
}

/** Grey pixels as a PGM file: the decoder reads it as an image, with no four-byte RGBA copy. */
const pgm = (pixels: Buffer, width: number, height: number) => Buffer.concat([Buffer.from(`P5\n${width} ${height}\n255\n`), pixels])

/** The distinct texts of every Code 128 barcode in the photograph. Throws when the bytes are not a picture. */
export async function decodeBarcodes(image: Buffer): Promise<string[]> {
  const { readBarcodes } = await decoder()
  const base = await sharp(image).rotate().resize({ width: LONG_EDGE, height: LONG_EDGE, fit: 'inside', withoutEnlargement: true }).toColourspace('b-w').raw().toBuffer({ resolveWithObject: true })
  const found = new Set<string>()
  const read = async (picture: Sharp) => {
    const { data, info } = await picture.toColourspace('b-w').raw().toBuffer({ resolveWithObject: true })
    for (const code of await readBarcodes(pgm(data, info.width, info.height), { formats: ['Code128'], tryInvert: false })) if (code.text.trim()) found.add(code.text.trim())
  }
  const grey = (data: Buffer, { width, height }: { width: number; height: number }) => sharp(data, { raw: { width, height, channels: 1 } })
  for (const pass of PASSES) {
    let picture = grey(base.data, base.info).rotate(pass.turn)
    if (pass.scale !== 1) picture = picture.resize({ width: (pass.turn % 180 ? base.info.height : base.info.width) * pass.scale, kernel: 'lanczos3' })
    await read(pass.contrast ? picture.normalise() : picture)
  }
  for (const pass of HARD) {
    if (pairOf(codesOf([...found]))) break
    const turned = pass.turn ? await grey(base.data, base.info).rotate(pass.turn, { background: '#fff' }).toColourspace('b-w').raw().toBuffer({ resolveWithObject: true }) : base
    const picture = grey(turned.data, turned.info).resize({ width: Math.round(turned.info.width * pass.scale), kernel: 'lanczos3' })
    await read(pass.sharp ? picture.sharpen({ sigma: 1.5 }) : picture)
  }
  return [...found]
}
