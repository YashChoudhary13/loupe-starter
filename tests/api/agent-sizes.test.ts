import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({ store: vi.fn(), photos: vi.fn(), working: vi.fn(), pair: vi.fn(), unpair: vi.fn() }))
vi.mock('server-only', () => ({}))
vi.mock('@/lib/env', () => ({ serverEnv: { agentSecret: 'a'.repeat(64) } }))
vi.mock('@/lib/sizes/server', () => ({ storeSize: mocks.store, batchPhotos: mocks.photos, pairRulers: mocks.pair, unpairRuler: mocks.unpair }))
vi.mock('@/lib/agent-jobs/server', () => ({ workingPhotos: mocks.working }))
vi.mock('@/lib/supabase/server', () => ({ supabaseServer: vi.fn() }))

import { POST as postRulers } from '@/app/api/agent/rulers/route'
import { POST as postSize } from '@/app/api/agent/sizes/route'

const auth = { authorization: `Bearer ${'a'.repeat(64)}` }
const JOB = '5f1e2d3c-0000-4000-8000-000000000001'
const RULER = '5f1e2d3c-0000-4000-8000-000000000002'
const PHOTO = '5f1e2d3c-0000-4000-8000-000000000003'
const rulers = (body: unknown, headers: Record<string, string> = auth) =>
  postRulers(new Request('http://localhost/api/agent/rulers', { method: 'POST', headers, body: JSON.stringify(body) }))
const size = (fields: Record<string, string | Blob>, headers: Record<string, string> = auth) => {
  const form = new FormData()
  for (const [key, value] of Object.entries(fields)) form.set(key, value)
  return postSize(new Request('http://localhost/api/agent/sizes', { method: 'POST', headers, body: form }))
}

beforeEach(() => vi.clearAllMocks())

describe('ruler pairs (D241)', () => {
  it('needs the agent secret', async () => {
    expect((await rulers({ action: 'photos', runner: 'r1' }, {})).status).toBe(401)
    expect((await size({}, {})).status).toBe(401)
  })

  it('lists the whole batch', async () => {
    mocks.photos.mockResolvedValue([{ id: PHOTO, filename: 'a.jpg', url: 'https://r2.example/a' }])
    expect(await (await rulers({ action: 'photos', runner: 'server-3', job_id: JOB })).json()).toEqual({ ok: true, photos: [{ id: PHOTO, filename: 'a.jpg', url: 'https://r2.example/a' }] })
    expect((await rulers({ action: 'photos', runner: 'server-3', job_id: 'x' })).status).toBe(400)
  })

  it('records pairs and refuses ids that are not UUIDs', async () => {
    mocks.pair.mockResolvedValue(1)
    mocks.working.mockResolvedValue([])
    expect(await (await rulers({ action: 'pairs', runner: 'server-3', job_id: JOB, pairs: [{ ruler: RULER, photo: PHOTO }] })).json()).toEqual({ ok: true, paired: 1, photos: [] })
    expect((await rulers({ action: 'pairs', runner: 'server-3', job_id: JOB, pairs: [] })).status).toBe(200)
    expect(mocks.pair).toHaveBeenCalledWith(JOB, [{ ruler: RULER, photo: PHOTO }], 'server-3')
    for (const pairs of [[{ ruler: 'x', photo: PHOTO }], [null], 'x']) expect((await rulers({ action: 'pairs', runner: 'server-3', job_id: JOB, pairs })).status).toBe(400)
  })

  it('undoes a pair by the plain photograph’s name', async () => {
    mocks.unpair.mockResolvedValue(true)
    expect(await (await rulers({ action: 'unpair', runner: 'server-3', batch: 'Batch 1', filename: 'a.jpg' })).json()).toEqual({ ok: true, unpaired: true })
    expect((await rulers({ action: 'unpair', runner: 'server-3', batch: 'Batch 1' })).status).toBe(400)
  })
})

describe('sizes (D241)', () => {
  const SIZE = JSON.stringify({ v: 1, parts: [{ name: 'earring', h: 7.7, w: 5.9 }] })

  it('takes a size with its picture', async () => {
    mocks.store.mockResolvedValue({ text: '7.5 × 6 mm (height × width)' })
    const response = await size({ batch: 'Batch 1', source_filename: 'a.jpg', size: SIZE, file: new File([new Uint8Array([1, 2, 3])], 's.jpg', { type: 'image/jpeg' }) })
    expect(await response.json()).toEqual({ ok: true, text: '7.5 × 6 mm (height × width)' })
    expect(mocks.store).toHaveBeenCalledWith(expect.objectContaining({ batch: 'Batch 1', sourceFilename: 'a.jpg', problem: null, picture: Buffer.from([1, 2, 3]) }))
  })

  it('takes the reason when there is no size', async () => {
    mocks.store.mockResolvedValue({ text: '' })
    await size({ batch: 'Batch 1', source_filename: 'a.jpg', problem: ' The ruler is\n cut off. ' })
    expect(mocks.store).toHaveBeenCalledWith(expect.objectContaining({ size: null, problem: 'The ruler is cut off.', picture: null }))
  })

  it('refuses a size that makes no sense, a wrong file and a missing name', async () => {
    expect((await size({ batch: 'Batch 1', source_filename: 'a.jpg', size: '{"parts":[]}' })).status).toBe(400)
    expect((await size({ batch: 'Batch 1', source_filename: 'a.jpg', size: 'nonsense' })).status).toBe(400)
    expect((await size({ batch: 'Batch 1', source_filename: 'a.jpg', size: SIZE, file: new File(['x'], 's.png', { type: 'image/png' }) })).status).toBe(400)
    expect((await size({ batch: 'Batch 1', size: SIZE })).status).toBe(400)
    expect(mocks.store).not.toHaveBeenCalled()
  })
})
