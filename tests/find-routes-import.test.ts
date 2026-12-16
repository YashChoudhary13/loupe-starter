import { describe, expect, it, vi } from 'vitest'

/** D218 (P5), review 1 finding 6: with PHOTO_FULFIL off nothing in the app may depend on the barcode decoder's wasm module
 * loading in the production build. Here that module fails to load: every Find route and the runner's door still import,
 * and only decoding a photograph fails. */
vi.mock('server-only', () => ({}))
vi.mock('zxing-wasm/reader', () => { throw new Error('zxing-wasm did not load') })

describe('the barcode decoder failing to load', () => {
  it('leaves every Find route and the runner\'s door importable', async () => {
    await expect(import('@/app/api/find/window/route')).resolves.toHaveProperty('POST')
    await expect(import('@/app/api/agent/parcels/route')).resolves.toHaveProperty('POST')
    await expect(import('@/app/api/find/route')).resolves.toHaveProperty('GET')
    await expect(import('@/app/api/find/photo/route')).resolves.toHaveProperty('GET')
  })
  it('fails only the decoding of a photograph, which then waits for Claude', async () => {
    const { decodeBarcodes } = await import('@/lib/find/decode')
    await expect(decodeBarcodes(Buffer.from('a photograph'))).rejects.toThrow() // vitest wraps the module's own error
  })
})
