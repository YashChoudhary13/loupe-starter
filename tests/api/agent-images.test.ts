import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  from: vi.fn(),
  rpc: vi.fn(),
  begin: vi.fn(),
  verify: vi.fn(),
  put: vi.fn(),
  update: vi.fn(),
  push: vi.fn(),
  delivered: vi.fn(),
  jobDelivered: vi.fn(),
  gst: vi.fn(),
}))
vi.mock('server-only', () => ({}))
vi.mock('@/lib/env', () => ({
  serverEnv: { agentSecret: 'a'.repeat(64), r2Endpoint: 'https://r2.example', r2AccessKeyId: 'k', r2SecretAccessKey: 's', r2Bucket: 'b' },
}))
vi.mock('@/lib/supabase/server', () => ({ supabaseServer: () => ({ from: mocks.from, rpc: mocks.rpc }) }))
vi.mock('@/lib/manual-upload/server', () => ({ beginManualUpload: mocks.begin, verifyUploadedObject: mocks.verify }))
vi.mock('@/lib/console/images', () => ({ consoleObjectStore: () => ({ putImmutable: mocks.put }) }))
vi.mock('@/lib/images/image', () => ({ readImageDimensions: async () => ({ width: 1254, height: 1254 }), makeThumbnail: async () => Buffer.from('thumb') }))
vi.mock('@/lib/duplicates/phash', () => ({ perceptualHash: async () => 'fedcba9876543210' }))
vi.mock('@/lib/console/shopify-push', () => ({ pushDraftToShopifyInBackground: mocks.push }))
vi.mock('@/lib/agent-jobs/tracking-server', () => ({ markPhotoDelivered: mocks.delivered, markJobPhotosDelivered: mocks.jobDelivered }))
vi.mock('@/lib/shopify/gst-switch', async (actual) => ({ ...(await actual<typeof import('@/lib/shopify/gst-switch')>()), readGstInclusive: mocks.gst }))

import { GET, POST } from '@/app/api/agent/images/route'
import { AgentInputError, parseAgentSuggest, parseReplaces, parseRestockSku, parseSourceFilename } from '@/lib/agent-intake/suggest'

const INTAKE = '0f9a2b3c-4d5e-4f60-8a71-82b394c5d6e7'

/**
 * A chainable fake of the Supabase query builder: every filter returns the builder, every terminal
 * answers from `answers[table]`. Enough for the lookups these routes make.
 */
function chainDatabase(answers: Record<string, unknown>) {
  mocks.from.mockImplementation((table: string) => {
    const result = async () => ({ data: answers[table] ?? null, error: null })
    const builder: Record<string, unknown> = {}
    for (const m of ['select', 'eq', 'order', 'limit', 'update']) builder[m] = () => builder
    builder.maybeSingle = result
    builder.then = (resolve: (v: unknown) => unknown) => result().then(resolve)
    if (table === 'intake_files') builder.update = (patch: unknown) => { mocks.update(table, patch); return builder }
    return builder
  })
}

const TOKEN = 'a'.repeat(64)
const PNG = Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex')

function request(fields: Record<string, string | Blob | undefined>, token: string | null = TOKEN): Request {
  const form = new FormData()
  for (const [key, value] of Object.entries(fields)) {
    if (value === undefined) continue
    if (value instanceof Blob) form.append(key, value, 'render.png')
    else form.append(key, value)
  }
  return new Request('http://localhost:3000/api/agent/images', {
    method: 'POST',
    headers: token ? { authorization: `Bearer ${token}` } : {},
    body: form,
  })
}
const file = () => new File([PNG], 'render.png', { type: 'image/png' })

/** The duplicate check (no row), the upload row read-back, and the finalise RPC. */
function happyDatabase() {
  mocks.from.mockImplementation((table: string) => ({
    select: () => ({
      eq: () => ({
        limit: () => ({ maybeSingle: async () => ({ data: null, error: null }) }),
        maybeSingle: async () => ({ data: table === 'manual_uploads' ? { storage_key: 'manual/u1/original.png' } : null, error: null }),
      }),
    }),
  }))
  mocks.begin.mockResolvedValue({ uploadId: 'u1', uploadUrl: 'https://r2.example/put', contentType: 'image/png', expiresAt: 0 })
  mocks.verify.mockResolvedValue({ upload: { id: 'u1' }, width: 1254, height: 1254, thumbnailKey: 'manual/u1/thumb.webp', phash: '0123456789abcdef' })
  mocks.rpc.mockResolvedValue({ data: { intake_id: 'i1', status: 'enhanced', duplicate: false }, error: null })
}

describe('suggest validator', () => {
  it('accepts the documented shape and drops what it does not know', () => {
    const parsed = parseAgentSuggest(JSON.stringify({
      price_paise: 12000, material: '316L', title_suffix: '(Adjustable)', variant_kind: 'colour', colours: ['Gold', 'Silver'],
      old_handle: 'necklace-951', old_status: 'ACTIVE', available: 0, committed: 2, on_hand: 2, archive_old: true, also_archive: ['NK190'], extra: 'ignored',
    }))
    expect(parsed).toEqual({
      pricePaise: 12000, material: '316L', titleSuffix: '(Adjustable)', variantKind: 'colour', colours: ['Gold', 'Silver'],
      oldHandle: 'necklace-951', oldStatus: 'ACTIVE', available: 0, committed: 2, onHand: 2, archiveOld: true, alsoArchive: ['NK190'],
    })
    expect(() => parseAgentSuggest(JSON.stringify({ also_archive: ['not a sku'] }))).toThrow(/also_archive/)
    expect(parseAgentSuggest(undefined)).toBeNull()
    expect(parseAgentSuggest('')).toBeNull()
  })
  it('refuses a wrong material, a float price, a bad variant kind and non-JSON', () => {
    expect(() => parseAgentSuggest(JSON.stringify({ material: 'Gold' }))).toThrow(AgentInputError)
    expect(() => parseAgentSuggest(JSON.stringify({ price_paise: 120.5 }))).toThrow(/whole number/)
    expect(() => parseAgentSuggest(JSON.stringify({ variant_kind: 'colours' }))).toThrow(/variant_kind/)
    expect(() => parseAgentSuggest('{')).toThrow(/valid JSON/)
    expect(() => parseAgentSuggest('[]')).toThrow(/object/)
  })
  it('D145: reads the source filename and the replaced intake id', () => {
    expect(parseSourceFilename(' IMG_0012.jpg ')).toBe('IMG_0012.jpg')
    expect(parseSourceFilename(undefined)).toBeNull()
    expect(() => parseSourceFilename('x'.repeat(201))).toThrow(/200/)
    expect(parseReplaces(INTAKE.toUpperCase())).toBe(INTAKE)
    expect(parseReplaces('')).toBeNull()
    expect(() => parseReplaces('not-a-uuid')).toThrow(/UUID/)
  })
  it('needs a SKU for a restock and checks its shape', () => {
    expect(parseRestockSku('NK951', 'restock')).toBe('NK951')
    expect(parseRestockSku(' RS391-S-7 ', 'ready')).toBe('RS391-S-7')
    expect(parseRestockSku('', 'ready')).toBeNull()
    expect(() => parseRestockSku('', 'restock')).toThrow(/restock_sku/)
    expect(() => parseRestockSku('necklace 951', 'restock')).toThrow(/NK951/)
  })
})

describe('Agent images endpoint', () => {
  beforeEach(() => { vi.resetAllMocks(); mocks.gst.mockResolvedValue(false) })

  it('fails closed without the agent secret and never reaches the database', async () => {
    expect((await POST(request({ file: file(), tag: 'ready' }, null))).status).toBe(401)
    expect((await POST(request({ file: file(), tag: 'ready' }, 'b'.repeat(64)))).status).toBe(401)
    expect((await GET(new Request('http://localhost:3000/api/agent/images?batch=x'))).status).toBe(401)
    expect(mocks.from).not.toHaveBeenCalled()
    expect(mocks.begin).not.toHaveBeenCalled()
  })

  it('rejects a bad tag, a bad suggestion, a restock without its SKU, and a missing file', async () => {
    const bad = async (fields: Record<string, string | Blob | undefined>) => {
      const response = await POST(request(fields))
      expect(response.status).toBe(400)
      return ((await response.json()) as { error: string }).error
    }
    expect(await bad({ file: file(), tag: 'approved' })).toMatch(/tag must be/)
    expect(await bad({ file: file(), tag: 'ready', suggest: '{"material":"gold"}' })).toMatch(/material/)
    expect(await bad({ file: file(), tag: 'restock' })).toMatch(/restock_sku/)
    expect(await bad({ tag: 'ready' })).toMatch(/file is missing/)
    expect(await bad({ file: new File([PNG], 'x.gif', { type: 'image/gif' }), tag: 'ready' })).toMatch(/PNG, JPEG or WebP/)
    expect(mocks.begin).not.toHaveBeenCalled()
  })

  it('stores the bytes under the manual upload key, finalises with the annotations, and answers with the intake id', async () => {
    happyDatabase()
    const response = await POST(request({
      file: file(), filename: 'necklace-shell-star.png', tag: 'restock', note: 'photo 05 = NK951 Green', restock_sku: 'NK951',
      suggest: JSON.stringify({ price_paise: 12000, material: '316L', archive_old: true }), batch: '2026-10-09 18.12.57',
    }))
    expect(response.status).toBe(200)
    expect(response.headers.get('cache-control')).toBe('no-store')
    expect(await response.json()).toEqual({ ok: true, intake_id: 'i1', status: 'enhanced', duplicate: false })
    expect(mocks.begin).toHaveBeenCalledWith(expect.objectContaining({ email: 'agent@claude.local' }), { filename: 'necklace-shell-star.png', mimeType: 'image/png', bytes: PNG.byteLength })
    expect(mocks.put).toHaveBeenCalledWith('manual/u1/original.png', expect.any(Buffer), 'image/png', expect.objectContaining({ source: 'agent-image' }))
    expect(mocks.rpc).toHaveBeenCalledWith('finalize_agent_image_upload', expect.objectContaining({
      p_upload_id: 'u1', p_thumb_key: 'manual/u1/thumb.webp', p_width: 1254, p_phash: '0123456789abcdef', p_actor: 'agent@claude.local',
      p_tag: 'restock', p_note: 'photo 05 = NK951 Green', p_restock_sku: 'NK951', p_batch: '2026-10-09 18.12.57',
      p_suggest: expect.objectContaining({ pricePaise: 12000, material: '316L', archiveOld: true }),
      p_sha256: expect.stringMatching(/^[0-9a-f]{64}$/),
    }))
  })

  it('D211: with the shop switch on, the suggested Shopify price is stored without GST; with no restock SKU it is dropped', async () => {
    mocks.gst.mockResolvedValue(true)
    happyDatabase()
    const suggest = JSON.stringify({ price_paise: 12360, material: '316L' })
    expect((await POST(request({ file: file(), tag: 'restock', restock_sku: 'NK951', suggest }))).status).toBe(200)
    expect(mocks.rpc).toHaveBeenLastCalledWith('finalize_agent_image_upload', expect.objectContaining({ p_suggest: expect.objectContaining({ pricePaise: 12000, material: '316L' }) }))
    expect((await POST(request({ file: file(), tag: 'ready', suggest }))).status).toBe(200)
    expect(mocks.rpc).toHaveBeenLastCalledWith('finalize_agent_image_upload', expect.objectContaining({ p_suggest: expect.objectContaining({ pricePaise: null, material: '316L' }) }))
    // No price, no read.
    mocks.gst.mockClear()
    await POST(request({ file: file(), tag: 'ready' }))
    expect(mocks.gst).not.toHaveBeenCalled()
  })

  it('D211: a switch it cannot read never refuses the upload; the suggested price is stored empty, the rest kept', async () => {
    mocks.gst.mockRejectedValue(new Error('ACCESS_DENIED'))
    const errors = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    happyDatabase()
    const response = await POST(request({ file: file(), tag: 'restock', restock_sku: 'NK951', suggest: JSON.stringify({ price_paise: 12360, material: '316L', archive_old: true }) }))
    expect(response.status).toBe(200)
    expect(mocks.rpc).toHaveBeenLastCalledWith('finalize_agent_image_upload', expect.objectContaining({
      p_restock_sku: 'NK951', p_suggest: expect.objectContaining({ pricePaise: null, material: '316L', archiveOld: true }),
    }))
    expect(errors).toHaveBeenCalledWith(expect.stringContaining('GST switch unreadable'), 'ACCESS_DENIED')
    errors.mockRestore()
  })

  it('answers a repeated file with the first row and uploads nothing', async () => {
    mocks.from.mockImplementation(() => ({
      select: () => ({ eq: () => ({ limit: () => ({ maybeSingle: async () => ({ data: { id: 'i0', status: 'enhanced' }, error: null }) }) }) }),
    }))
    const response = await POST(request({ file: file(), tag: 'ready' }))
    expect(await response.json()).toEqual({ ok: true, intake_id: 'i0', status: 'enhanced', duplicate: true })
    expect(mocks.begin).not.toHaveBeenCalled()
    expect(mocks.put).not.toHaveBeenCalled()
  })

  it('D145: remembers the supplier photograph a delivery came from', async () => {
    chainDatabase({ manual_uploads: { storage_key: 'manual/u1/original.png' }, agent_jobs: { id: 'job1' }, agent_job_photos: { id: 'photo1' } })
    mocks.begin.mockResolvedValue({ uploadId: 'u1', uploadUrl: 'https://r2.example/put', contentType: 'image/png', expiresAt: 0 })
    mocks.verify.mockResolvedValue({ upload: { id: 'u1' }, width: 1254, height: 1254, thumbnailKey: 'manual/u1/thumb.webp', phash: '0123456789abcdef' })
    mocks.rpc.mockResolvedValue({ data: { intake_id: 'i1', status: 'enhanced', duplicate: false }, error: null })
    const response = await POST(request({ file: file(), tag: 'ready', batch: '2026-10-10 14.30', source_filename: 'IMG_0012.jpg' }))
    expect(await response.json()).toEqual({ ok: true, intake_id: 'i1', status: 'enhanced', duplicate: false })
    expect(mocks.update).toHaveBeenCalledWith('intake_files', { agent_source_photo_id: 'photo1' })
    expect(mocks.delivered).toHaveBeenCalledWith('photo1', 'done')  // D170: the batch grid shows it at once
  })

  it('D145: a redo render replaces the image on its intake row instead of making a new one', async () => {
    chainDatabase({ image_versions: [{ version_no: 0 }], agent_jobs: { id: 'job7' } })
    mocks.rpc.mockResolvedValue({ data: { intake_id: INTAKE, version_no: 1 }, error: null })
    const response = await POST(request({ file: file(), tag: 'ready', note: 'brighter stones', batch: 'redo 2026-10-10 14.30 tulip', replaces: INTAKE }))
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ ok: true, intake_id: INTAKE, status: 'enhanced', duplicate: false, replaced: true, version_no: 1, drafts_synced: 0 })
    expect(mocks.begin).not.toHaveBeenCalled()
    const stored = expect.stringMatching(new RegExp(`^versions/${INTAKE}/v1-[0-9a-f]{8}\\.png$`)) // D242: a second try never meets a first one's file
    const thumb = expect.stringMatching(new RegExp(`^versions/${INTAKE}/v1-[0-9a-f]{8}_thumb\\.webp$`))
    expect(mocks.put).toHaveBeenCalledWith(stored, expect.any(Buffer), 'image/png', expect.objectContaining({ source: 'agent-redo' }))
    expect(mocks.put).toHaveBeenCalledWith(thumb, expect.any(Buffer), 'image/webp', expect.anything())
    expect(mocks.rpc).toHaveBeenCalledWith('replace_intake_image_from_agent', expect.objectContaining({
      p_intake_file_id: INTAKE, p_storage_key: stored, p_thumb_key: thumb,
      p_width: 1254, p_height: 1254, p_phash: 'fedcba9876543210', p_tag: 'ready', p_note: 'brighter stones', p_job_id: 'job7',
      p_sha256: expect.stringMatching(/^[0-9a-f]{64}$/),
    }))
    expect(mocks.jobDelivered).toHaveBeenCalledWith('job7')  // D170
  })

  it('D158: a replaced picture is pushed again to every unpublished draft already on Shopify', async () => {
    chainDatabase({ image_versions: [{ version_no: 2 }], agent_jobs: null })
    mocks.rpc.mockResolvedValue({ data: { intake_id: INTAKE, version_no: 3, draft_ids: ['d1', 'd2'] }, error: null })
    mocks.push.mockResolvedValue(undefined)
    const response = await POST(request({ file: file(), tag: 'ready', replaces: INTAKE }))
    expect(await response.json()).toEqual({ ok: true, intake_id: INTAKE, status: 'enhanced', duplicate: false, replaced: true, version_no: 3, drafts_synced: 2 })
    expect(mocks.push).toHaveBeenCalledTimes(2)
    expect(mocks.push).toHaveBeenNthCalledWith(1, 'd1', expect.objectContaining({ email: 'agent@claude.local' }), true, true)
    expect(mocks.push).toHaveBeenNthCalledWith(2, 'd2', expect.objectContaining({ email: 'agent@claude.local' }), true, true)
  })

  it('D242: while a redo waits, the same file is Claude’s answer and closes it', async () => {
    chainDatabase({ intake_files: { id: INTAKE, status: 'enhanced', reenhance_job_id: 'job7' }, image_versions: [{ version_no: 1 }], agent_jobs: { id: 'job7' } })
    mocks.rpc.mockResolvedValue({ data: { intake_id: INTAKE, version_no: 2 }, error: null })
    const response = await POST(request({ file: file(), tag: 'needs_review', note: 'Understood: dull. A new phone photo would help.', batch: 'redo x', replaces: INTAKE }))
    expect(await response.json()).toMatchObject({ duplicate: false, replaced: true, version_no: 2 })
    expect(mocks.jobDelivered).toHaveBeenCalledWith('job7')
  })

  it('D145: a repeated file never replaces anything', async () => {
    chainDatabase({ intake_files: { id: 'i0', status: 'enhanced' } })
    const response = await POST(request({ file: file(), tag: 'ready', replaces: INTAKE }))
    expect(await response.json()).toEqual({ ok: true, intake_id: 'i0', status: 'enhanced', duplicate: true, replaced: false, version_no: null, drafts_synced: 0 })
    expect(mocks.put).not.toHaveBeenCalled()
    expect(mocks.rpc).not.toHaveBeenCalled()
    expect((await POST(request({ file: file(), tag: 'ready', replaces: 'nope' }))).status).toBe(400)
  })

  it('lists a batch, and says which product each image went into (D148)', async () => {
    const row = (id: string, draft: string | null) => ({ id, filename: `${id}.png`, agent_tag: 'ready', agent_note: null, restock_sku: null, status: 'enhanced', product_draft_id: draft, discovered_at: '2026-10-10T00:00:00Z' })
    mocks.from.mockImplementation((table: string) => table === 'product_drafts'
      ? { select: () => ({ in: async () => ({ data: [
          { id: 'd1', reserved_sku: 'NK1799', reserved_handle: 'necklace-1799', published_at: '2026-10-11T00:00:00Z' },
          { id: 'd2', reserved_sku: 'NK1800', reserved_handle: 'necklace-1800', published_at: null },
        ], error: null }) }) }
      : { select: () => ({ eq: () => ({ order: () => ({ limit: async () => ({ data: [row('i1', 'd1'), row('i2', 'd2'), row('i3', null)], error: null }) }) }) }) })
    const response = await GET(new Request('http://localhost:3000/api/agent/images?batch=2026-10-09', { headers: { authorization: `Bearer ${TOKEN}` } }))
    const base = { tag: 'ready', note: null, restock_sku: null, status: 'enhanced', created_at: '2026-10-10T00:00:00Z' }
    expect(await response.json()).toEqual({ ok: true, rows: [
      { ...base, intake_id: 'i1', filename: 'i1.png', draft_id: 'd1', sku: 'NK1799', handle: 'necklace-1799', published: true },
      { ...base, intake_id: 'i2', filename: 'i2.png', draft_id: 'd2', sku: 'NK1800', handle: 'necklace-1800', published: false },
      { ...base, intake_id: 'i3', filename: 'i3.png', draft_id: null, sku: null, handle: null, published: false },
    ] })
    expect((await GET(new Request('http://localhost:3000/api/agent/images', { headers: { authorization: `Bearer ${TOKEN}` } }))).status).toBe(400)
  })
})
