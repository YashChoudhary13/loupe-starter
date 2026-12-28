import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({ from: vi.fn(), rpc: vi.fn(), presignGet: vi.fn() }))
vi.mock('server-only', () => ({}))
vi.mock('@/lib/env', () => ({ serverEnv: { agentSecret: 'a'.repeat(64) } }))
vi.mock('@/lib/supabase/server', () => ({ supabaseServer: () => ({ from: mocks.from, rpc: mocks.rpc }) }))
vi.mock('@/lib/console/images', () => ({ consoleObjectStore: () => ({ presignGet: mocks.presignGet }) }))

import { GET, POST } from '@/app/api/agent/jobs/route'
import { POST as POST_ONE } from '@/app/api/agent/jobs/[jobId]/route'
import { JobInputError, defaultJobLabel, parseJobLabel, parseRunner, queueIsStale, redoJobLabel } from '@/lib/agent-jobs/label'

const TOKEN = 'a'.repeat(64)
const JOB_ID = '11111111-2222-4333-8444-555555555555'

function post(url: string, body: unknown, token: string | null = TOKEN): Request {
  return new Request(`http://localhost:3000${url}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) },
    body: JSON.stringify(body),
  })
}
const one = (body: unknown, token: string | null = TOKEN) => POST_ONE(post(`/api/agent/jobs/${JOB_ID}`, body, token), { params: Promise.resolve({ jobId: JOB_ID }) })

describe('label helpers', () => {
  it('builds the default label from local time and validates labels, runners and staleness', () => {
    expect(defaultJobLabel(new Date(2026, 9, 10, 14, 5))).toBe('2026-10-10 14.05')
    expect(parseJobLabel('  2026-10-10 14.05 ')).toBe('2026-10-10 14.05')
    expect(() => parseJobLabel('ab')).toThrow(JobInputError)
    expect(() => parseJobLabel('a/b/c')).toThrow(/slashes/)
    expect(parseRunner('canada-1')).toBe('canada-1')
    expect(() => parseRunner('bad runner!')).toThrow(JobInputError)
    const now = new Date('2026-10-10T10:00:00Z')
    expect(queueIsStale('2026-10-10T09:00:00Z', now)).toBe(true)
    expect(queueIsStale('2026-10-10T09:45:00Z', now)).toBe(false)
    expect(queueIsStale(null, now)).toBe(false)
  })
  it('D145: names a redo after the image, within the label limit', () => {
    const at = new Date(2026, 9, 10, 14, 5)
    expect(redoJobLabel('necklace-tulip-pear-red.png', at)).toBe('redo 2026-10-10 14.05 necklace-tulip-pear-red')
    expect(redoJobLabel('a/b\\c.jpg', at)).toBe('redo 2026-10-10 14.05 a b c')
    expect(redoJobLabel('.png', at)).toBe('redo 2026-10-10 14.05 image')
    expect(redoJobLabel('x'.repeat(200) + '.png', at).length).toBeLessThanOrEqual(80)
  })
})

describe('/api/agent/jobs', () => {
  beforeEach(() => { mocks.from.mockReset(); mocks.rpc.mockReset(); mocks.presignGet.mockReset() })

  it('refuses without the bearer', async () => {
    expect((await POST(post('/api/agent/jobs', { action: 'claim', runner: 'canada-1' }, null))).status).toBe(401)
    expect((await GET(new Request('http://localhost:3000/api/agent/jobs?status=queued'))).status).toBe(401)
    expect((await one({ action: 'heartbeat', runner: 'canada-1' }, 'b'.repeat(64))).status).toBe(401)
  })

  it('claims nothing when the queue is empty', async () => {
    mocks.rpc.mockResolvedValue({ data: null, error: null })
    const response = await POST(post('/api/agent/jobs', { action: 'claim', runner: 'canada-1', lease_seconds: 1800 }))
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ ok: true, job: null })
    expect(mocks.rpc).toHaveBeenCalledWith('agent_job_claim', { p_runner: 'canada-1', p_lease_seconds: 1800, p_max_photos: null })
  })

  it('claims a job and signs every uploaded photo', async () => {
    mocks.rpc.mockResolvedValue({ data: { id: JOB_ID, label: '2026-10-10 14.05', photo_count: 2 }, error: null })
    mocks.from.mockReturnValue({ select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: { restock: null, rulers_checked_at: null }, error: null }), eq: () => ({ eq: () => ({ order: async () => ({
      data: [{ id: 'p1', filename: 'a.jpg', storage_key: `intake/${JOB_ID}/p1.jpg` }, { id: 'p2', filename: 'b.jpg', storage_key: `intake/${JOB_ID}/p2.jpg` }], error: null,
    }) }) }) }) }) })
    mocks.presignGet.mockImplementation(async (key: string) => `https://r2.example/${key}?sig`)
    const response = await POST(post('/api/agent/jobs', { action: 'claim', runner: 'canada-1' }))
    const body = await response.json()
    expect(response.status).toBe(200)
    expect(body.job.label).toBe('2026-10-10 14.05')
    expect(body.job).toMatchObject({ kind: 'batch', instructions: null, redo_of: null, current: null })
    expect(body.job.photos).toEqual([
      { id: 'p1', filename: 'a.jpg', url: `https://r2.example/intake/${JOB_ID}/p1.jpg?sig`, replaces: null, ruler: null, sized: false, size: null },
      { id: 'p2', filename: 'b.jpg', url: `https://r2.example/intake/${JOB_ID}/p2.jpg?sig`, replaces: null, ruler: null, sized: false, size: null },
    ])
    expect(body.job.rulers_checked).toBe(false)
    expect(mocks.presignGet).toHaveBeenCalledWith(`intake/${JOB_ID}/p1.jpg`, 1200)
  })

  /** A redo reads the job's version, the row's phone photograph and the row's versions beside the photographs. */
  function redoTables(versionId: string | null, sourcePhoto: string | null) {
    mocks.from.mockImplementation((table: string) => {
      if (table === 'agent_job_photos') return { select: () => ({ eq: () => ({ eq: () => ({ eq: () => ({ order: async () => ({ data: [{ id: 'p1', filename: 'IMG_0012.jpg', storage_key: `intake/${JOB_ID}/p1.jpg` }], error: null }) }) }) }) }) }
      if (table === 'image_versions') return { select: () => ({ eq: () => ({ order: async () => ({ data: [{ id: 'v1', storage_key: 'manual/x/v1.png', is_selected: true }, { id: 'v0', storage_key: 'manual/x/original.jpg', is_selected: false }], error: null }) }) }) }
      const row = table === 'agent_jobs' ? { redo_version_id: versionId } : { agent_source_photo_id: sourcePhoto }
      return { select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: row, error: null }) }) }) }
    })
    mocks.presignGet.mockImplementation(async (key: string) => `https://r2.example/${key}`)
  }

  it('D145, D242: a redo claim carries the words, the phone photograph and the picture that was on screen', async () => {
    const intake = '0f9a2b3c-4d5e-4f60-8a71-82b394c5d6e7'
    const claim = async () => (await (await POST(post('/api/agent/jobs', { action: 'claim', runner: 'canada-1' }))).json()).job
    mocks.rpc.mockResolvedValue({ data: { id: JOB_ID, label: 'redo 2026-10-10 14.05 tulip', photo_count: 1, kind: 'redo', instructions: 'isme 3 stone hai', redo_of: intake }, error: null })
    redoTables('v0', 'p0')
    const job = await claim()
    expect(job).toMatchObject({ kind: 'redo', instructions: 'isme 3 stone hai', redo_of: intake })
    expect(job.rulers_checked).toBe(true)
    expect(job.photos).toEqual([{ id: 'p1', filename: 'IMG_0012.jpg', url: `https://r2.example/intake/${JOB_ID}/p1.jpg`, replaces: intake, ruler: null, sized: false, size: null }])
    expect(job.current).toEqual({ filename: 'current.jpg', url: 'https://r2.example/manual/x/original.jpg', raw_known: true })
    // A job from before D242 names no version, and this image has no phone photograph on record.
    redoTables(null, null)
    expect((await claim()).current).toEqual({ filename: 'current.png', url: 'https://r2.example/manual/x/v1.png', raw_known: false })
  })

  it('D241: an approved restock is never handed out without its restock details', async () => {
    mocks.rpc.mockResolvedValue({ data: { id: JOB_ID, label: 'image for tulip', photo_count: 1, kind: 'render' }, error: null })
    mocks.from.mockReturnValue({ select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: null, error: { message: 'column does not exist' } }) }) }) })
    const response = await POST(post('/api/agent/jobs', { action: 'claim', runner: 'canada-1' }))
    expect(response.status).toBeGreaterThanOrEqual(400)
    expect((await response.json()).job).toBeUndefined()
  })

  it('D170: a claim may cap the photographs, and a pass report reaches the RPC', async () => {
    mocks.rpc.mockResolvedValue({ data: null, error: null })
    await POST(post('/api/agent/jobs', { action: 'claim', runner: 'canada-1', max_photos: 15 }))
    expect(mocks.rpc).toHaveBeenCalledWith('agent_job_claim', { p_runner: 'canada-1', p_lease_seconds: 1800, p_max_photos: 15 })
    expect((await POST(post('/api/agent/jobs', { action: 'claim', runner: 'canada-1', max_photos: 0 }))).status).toBe(400)
    mocks.rpc.mockResolvedValue({ data: 'queued', error: null })
    const response = await one({ action: 'pass', runner: 'canada-1', outcome: 'limit', resume_at: '2026-11-14T11:53:00Z', note: '3 delivered', result_count: 3 })
    expect(await response.json()).toEqual({ ok: true, status: 'queued' })
    expect(mocks.rpc).toHaveBeenLastCalledWith('agent_job_pass', {
      p_job_id: JOB_ID, p_runner: 'canada-1', p_outcome: 'limit', p_resume_at: '2026-11-14T11:53:00.000Z', p_note: '3 delivered', p_error: null, p_result_count: 3,
    })
    expect((await one({ action: 'pass', runner: 'canada-1', outcome: 'finished' })).status).toBe(400)
  })

  it('rejects a bad runner, a bad action and a bad lease', async () => {
    expect((await POST(post('/api/agent/jobs', { action: 'claim', runner: 'no spaces' }))).status).toBe(400)
    expect((await POST(post('/api/agent/jobs', { action: 'release', runner: 'canada-1' }))).status).toBe(400)
    expect((await POST(post('/api/agent/jobs', { action: 'claim', runner: 'canada-1', lease_seconds: 5 }))).status).toBe(400)
    expect(mocks.rpc).not.toHaveBeenCalled()
  })

  it('lists by status with a capped limit', async () => {
    mocks.from.mockReturnValue({ select: () => ({ eq: () => ({ order: () => ({ limit: async (n: number) => ({ data: [{ id: JOB_ID, label: 'x', status: 'done', created_at: 't', queued_at: null, started_at: null, finished_at: null, runner: null, note: null, error: null, photo_count: 1, result_count: 1, kind: 'batch', instructions: null, redo_of_intake_id: null }], error: null, n }) }) }) }) })
    const response = await GET(new Request('http://localhost:3000/api/agent/jobs?status=done&limit=500', { headers: { authorization: `Bearer ${TOKEN}` } }))
    const body = await response.json()
    expect(body.ok).toBe(true)
    expect(body.jobs[0]).toMatchObject({ id: JOB_ID, status: 'done', photoCount: 1, resultCount: 1, kind: 'batch' })
    expect((await GET(new Request('http://localhost:3000/api/agent/jobs?status=sleeping', { headers: { authorization: `Bearer ${TOKEN}` } }))).status).toBe(400)
  })

  it('finishes done and failed through the RPC and validates the rest', async () => {
    mocks.rpc.mockResolvedValue({ data: null, error: null })
    expect((await one({ action: 'done', runner: 'canada-1', note: 'all matched', result_count: 7 })).status).toBe(200)
    expect(mocks.rpc).toHaveBeenLastCalledWith('agent_job_finish', { p_job_id: JOB_ID, p_runner: 'canada-1', p_status: 'done', p_note: 'all matched', p_error: null, p_result_count: 7 })
    expect((await one({ action: 'failed', runner: 'canada-1', error: 'codex out of credits' })).status).toBe(200)
    expect(mocks.rpc).toHaveBeenLastCalledWith('agent_job_finish', expect.objectContaining({ p_status: 'failed', p_error: 'codex out of credits', p_result_count: 0 }))
    expect((await one({ action: 'heartbeat', runner: 'canada-1', lease_seconds: 600 })).status).toBe(200)
    expect(mocks.rpc).toHaveBeenLastCalledWith('agent_job_heartbeat', { p_job_id: JOB_ID, p_runner: 'canada-1', p_lease_seconds: 600 })
    expect((await one({ action: 'done', runner: 'canada-1', result_count: -1 })).status).toBe(400)
    expect((await one({ action: 'pause', runner: 'canada-1' })).status).toBe(400)
    expect((await POST_ONE(post('/api/agent/jobs/nope', { action: 'done', runner: 'canada-1' }), { params: Promise.resolve({ jobId: 'nope' }) })).status).toBe(400)
  })

  it('turns a refused RPC into a 400 with the hint', async () => {
    mocks.rpc.mockResolvedValue({ data: null, error: { code: '55000', message: 'agent_job_finish: job is not running under canada-1', hint: null } })
    const response = await one({ action: 'done', runner: 'canada-1' })
    expect(response.status).toBe(400)
    expect((await response.json()).error).toMatch(/not running/)
  })
})
