import { describe, expect, it, vi } from 'vitest'
import { LocalObjectStore } from '@/lib/images/local-storage'
import type { Operator } from '@/lib/auth/authorize'

const mocks = vi.hoisted(() => ({ store: vi.fn(), from: vi.fn() }))
vi.mock('server-only', () => ({}))
vi.mock('@/lib/console/images', () => ({ consoleObjectStore: mocks.store }))
vi.mock('@/lib/supabase/server', () => ({ supabaseServer: () => ({ from: mocks.from }) }))
import { beginManualUpload } from '@/lib/manual-upload/server'
import { beginJobPhotoUpload } from '@/lib/agent-jobs/server'
import { beginParcelUpload } from '@/lib/find/server'

const store = new LocalObjectStore({ root: '/private/tmp/loupe-ticket-test-unused', publicBaseUrl: 'https://loupe.qimati-eng.site', signingSecret: 'ab'.repeat(32) })
const operator: Operator = { id: 'operator', email: 'test@example.com', name: 'Test', role: 'operator' }

describe('each browser flow issues a bounded local upload ticket', () => {
  it('binds original size and each existing flow maximum before any bytes are sent', async () => {
    mocks.store.mockReturnValue(store)
    mocks.from.mockImplementation(() => {
      const chain = {
        select: () => chain, eq: () => chain, in: () => chain, order: () => chain,
        limit: async () => ({ data: [], error: null }),
        maybeSingle: async () => ({ data: { status: 'collecting' }, error: null }),
        insert: async () => ({ error: null }),
      }
      return chain
    })
    const input = { filename: 'phone.jpg', mimeType: 'image/jpeg', bytes: 123 }
    const manual = await beginManualUpload(operator, input)
    const enhance = await beginJobPhotoUpload(operator, { ...input, jobId: 'one-job' })
    const parcel = await beginParcelUpload(operator, input)
    expect(parcel.duplicate).toBe(false)
    if (parcel.duplicate) throw new Error('Unexpected duplicate')
    for (const [ticket, maximum] of [[manual, 50_000_000], [enhance, 50_000_000], [parcel, 15_728_640]] as const) {
      expect(store.capabilities.verify(new URL(ticket.uploadUrl), 'PUT')).toMatchObject({ contentType: 'image/jpeg', maxBytes: maximum, expectedBytes: 123 })
    }
    for (const [ticket, maximum] of [[enhance, 50_000_000], [parcel, 15_728_640]] as const) {
      expect(store.capabilities.verify(new URL(ticket.thumbUploadUrl), 'PUT')).toMatchObject({ contentType: 'image/jpeg', maxBytes: maximum })
    }
  })
})
