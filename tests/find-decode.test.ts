import bwipjs from 'bwip-js/node'
import sharp from 'sharp'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { classify, codesOf, decodeBarcodes, pairOf } from '@/lib/find/decode'

/** D218 (P5): the barcodes of a parcel photograph. Every picture here is drawn: Code 128 from bwip-js, laid on a plain
 * ground with sharp, turned and shrunk. Never a real parcel photograph (they show buyers' names and addresses). Invented
 * order and sticker numbers only. */

const bar = (text: string, scale = 2, colours: { barcolor?: string; backgroundcolor?: string } = {}) =>
  bwipjs.toBuffer({ bcid: 'code128', text, scale, height: 10, includetext: true, paddingwidth: 6, paddingheight: 4, ...colours })

/** A 1600 x 900 photograph (WhatsApp's size) with the barcodes at the given places, as a JPEG. */
async function photo(items: { png: Buffer; left: number; top: number; turn?: number }[], ground = '#c9b28f', size = { width: 1600, height: 900 }): Promise<Buffer> {
  const layers = await Promise.all(items.map(async item => ({ input: item.turn ? await sharp(item.png).rotate(item.turn, { background: ground }).toBuffer() : item.png, left: item.left, top: item.top })))
  return sharp({ create: { ...size, channels: 3, background: ground } }).composite(layers).jpeg({ quality: 80 }).toBuffer()
}

afterEach(() => { vi.unstubAllGlobals() })

describe('reading the texts (classify)', () => {
  it('knows an order barcode and each sticker by its shape', () => {
    expect(classify('Qimati10200')).toEqual({ kind: 'order', order: 10200, text: 'Qimati10200' })
    expect(classify('D1029635235')).toEqual({ kind: 'D', text: 'D1029635235' })
    expect(classify('X1011864850')).toEqual({ kind: 'X', text: 'X1011864850' })
    expect(classify('V1005407418')).toEqual({ kind: 'V', text: 'V1005407418' })
    expect(classify('241600516470')).toEqual({ kind: 'Tirupati', text: '241600516470' })
    expect(classify('53192010000722')).toEqual({ kind: 'Delhivery', text: '53192010000722' })
  })
  it('calls everything else other: a near miss is never a sticker or an order', () => {
    for (const text of ['Qimati0123', 'qimati10200', 'Qimati 10200', '#10200', 'D102963523', 'D10296352355', 'X1011864850A', 'ER123456789IN', '24160051647', '', 'hello',
      // Anchored at both ends: nothing before the order or sticker, nothing after it.
      'XQimati10200', 'Qimati10200X', 'Qimati10200 2', 'Qimati102001234', 'AD1029635235', 'D1029635235A', 'x241600516470', '2416005164701', '531920100007221']) {
      expect(classify(text).kind, text).toBe('other')
    }
  })
})

describe('an exact pair (codesOf, pairOf)', () => {
  it('is exactly one order barcode and exactly one sticker barcode', () => {
    expect(pairOf(codesOf(['Qimati10200', 'D1029635235']))).toEqual({ order: 10200, kind: 'D', number: 'D1029635235' })
    expect(pairOf(codesOf(['241600516470', 'Qimati10299', 'some other code']))).toEqual({ order: 10299, kind: 'Tirupati', number: '241600516470' })
  })
  it('counts the same text twice once (a page and its label both print the order barcode)', () => {
    expect(codesOf(['Qimati10200', 'X1011864850', 'Qimati10200'])).toEqual({ orders: [10200], stickers: [{ kind: 'X', number: 'X1011864850' }] })
  })
  it('is no pair with two orders, two stickers, or either missing', () => {
    expect(pairOf(codesOf(['Qimati10200', 'Qimati10201', 'D1029635235']))).toBeNull()
    expect(pairOf(codesOf(['Qimati10200', 'D1029635235', 'X1011864850']))).toBeNull()
    expect(pairOf(codesOf(['Qimati10200']))).toBeNull()
    expect(pairOf(codesOf(['D1029635235']))).toBeNull()
    expect(pairOf(codesOf([]))).toBeNull()
  })
})

describe('decoding a photograph (decodeBarcodes)', () => {
  it('reads an order barcode and a sticker side by side', async () => {
    const image = await photo([{ png: await bar('Qimati10200'), left: 900, top: 160 }, { png: await bar('D1029635235'), left: 220, top: 520 }])
    expect((await decodeBarcodes(image)).sort()).toEqual(['D1029635235', 'Qimati10200'])
  })
  it('reads a sticker put on at a slant, and faint print, by its later passes (D230)', async () => {
    const order = { png: await bar('Qimati10306'), left: 860, top: 100 }
    for (const turn of [12, -12, 15]) {
      const image = await photo([order, { png: await bar('241600516488'), left: 160, top: 380, turn }])
      expect((await decodeBarcodes(image)).sort(), `sticker turned ${turn}`).toEqual(['241600516488', 'Qimati10306'])
    }
  })
  it('reads them turned a quarter, upside down, and a little askew', async () => {
    for (const turn of [90, 180, 270, 6, -5]) {
      const image = await photo([{ png: await bar('Qimati10306'), left: 760, top: 120, turn }, { png: await bar('241600516488'), left: 160, top: 300, turn }])
      expect((await decodeBarcodes(image)).sort(), `turned ${turn}`).toEqual(['241600516488', 'Qimati10306'])
    }
  })
  it('reads small, faint barcodes in the corners of the photograph', async () => {
    const image = await photo([
      { png: await bar('Qimati10291', 1, { barcolor: '6E6253', backgroundcolor: 'B9AA92' }), left: 1300, top: 700 },
      { png: await bar('D1029635239', 1, { barcolor: '6E6253', backgroundcolor: 'B9AA92' }), left: 120, top: 80 },
    ], '#b4a58d')
    expect((await decodeBarcodes(image)).sort()).toEqual(['D1029635239', 'Qimati10291'])
  })
  it('reads every barcode when there are more than two, so two orders in one photo are seen', async () => {
    const image = await photo([{ png: await bar('Qimati10200'), left: 900, top: 100 }, { png: await bar('Qimati10201'), left: 900, top: 520 }, { png: await bar('V1005407418'), left: 150, top: 300 }])
    const codes = codesOf(await decodeBarcodes(image))
    expect(codes.orders.sort()).toEqual([10200, 10201])
    expect(codes.stickers).toEqual([{ kind: 'V', number: 'V1005407418' }])
    expect(pairOf(codes)).toBeNull()
  })
  it('reads a photograph taken upright (EXIF turn) and a larger one, and finds nothing on a bare one', async () => {
    const big = await photo([{ png: await bar('Qimati10119', 3), left: 2600, top: 900 }, { png: await bar('D1029635240', 3), left: 400, top: 300 }], '#c9b28f', { width: 4000, height: 1800 })
    expect((await decodeBarcodes(big)).sort()).toEqual(['D1029635240', 'Qimati10119'])
    const tagged = await sharp(await photo([{ png: await bar('Qimati10287'), left: 900, top: 160 }, { png: await bar('D1029635241'), left: 220, top: 520 }])).withMetadata({ orientation: 6 }).jpeg().toBuffer()
    expect((await decodeBarcodes(tagged)).sort()).toEqual(['D1029635241', 'Qimati10287'])
    expect(await decodeBarcodes(await photo([]))).toEqual([])
  })
  it('never asks the network for the decoder (its default would fetch it from a CDN)', async () => {
    const fetch = vi.fn(async () => { throw new Error('no network in this test') })
    vi.stubGlobal('fetch', fetch)
    vi.resetModules() // a fresh decoder module, loaded while fetch is stubbed
    const fresh = await import('@/lib/find/decode')
    expect(await fresh.decodeBarcodes(await photo([{ png: await bar('Qimati10309'), left: 700, top: 300 }]))).toEqual(['Qimati10309'])
    expect(fetch).not.toHaveBeenCalled()
  })
  it('throws on something that is not a picture, so the caller leaves the photograph to a person', async () => {
    await expect(decodeBarcodes(Buffer.from('not an image'))).rejects.toThrow()
  })
})
