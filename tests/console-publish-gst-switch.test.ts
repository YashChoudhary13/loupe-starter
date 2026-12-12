/**
 * D211 — an unreadable GST switch reaches the operator as one plain sentence (a ConsoleError), on every
 * path through the console's publish wiring. Everything below the wiring is mocked.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({ run: vi.fn() }))
vi.mock('server-only', () => ({}))
vi.mock('@/lib/supabase/server', () => ({ supabaseServer: () => ({}) }))
vi.mock('@/lib/shopify/config', () => ({ shopifyConfig: () => ({}) }))
vi.mock('@/lib/shopify/client', () => ({ ShopifyClient: class {} }))
vi.mock('@/lib/console/images', () => ({ signKey: vi.fn() }))
vi.mock('@/lib/publish/publish-product', () => ({ loadPublishInput: vi.fn(), reserveIdentityForSave: vi.fn() }))
vi.mock('@/lib/console/publish-draft', () => ({ publishDraftForOperator: mocks.run, PublishInProgressError: class extends Error {} }))

import { publishDraftForOperator } from '@/lib/console/publish'
import { ConsoleError } from '@/lib/console/mutations'
import { GstSwitchError } from '@/lib/shopify/gst-switch'
import { ShopifyError } from '@/lib/shopify/errors'

const operator = { email: 'staff@example.com' } as Parameters<typeof publishDraftForOperator>[1]

beforeEach(() => { mocks.run.mockReset() })

describe('publishDraftForOperator and the GST switch (D211)', () => {
  it('turns an unreadable switch into the operator sentence, the Shopify reason kept as detail', async () => {
    mocks.run.mockRejectedValue(new GstSwitchError('Could not read the GST switch (qimati.gst_inclusive): ACCESS_DENIED', { kind: 'graphql', retryable: false }))
    const error = await publishDraftForOperator('draft-1', operator).catch((e: unknown) => e)
    expect(error).toBeInstanceOf(ConsoleError)
    expect(error).toMatchObject({
      operatorMessage: 'Could not read the GST switch (qimati.gst_inclusive); nothing was sent to Shopify. Try again.',
      detail: expect.stringContaining('ACCESS_DENIED'),
      retryable: true,
    })
  })

  it('leaves every other failure as it was', async () => {
    const other = new ShopifyError('productSet failed', { kind: 'graphql', retryable: false })
    mocks.run.mockRejectedValue(other)
    await expect(publishDraftForOperator('draft-1', operator)).rejects.toBe(other)
  })
})
