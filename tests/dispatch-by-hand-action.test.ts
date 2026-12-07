import { beforeEach, describe, expect, it, vi } from 'vitest'
const mocks = vi.hoisted(() => ({ operator: vi.fn(), fulfil: vi.fn(), deps: vi.fn(() => ({ fake: true })) }))
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }))
vi.mock('@/lib/auth/authorize', () => ({ requireOperatorForAction: mocks.operator, actorFor: (operator: { email: string }) => operator.email }))
vi.mock('@/lib/dispatch/by-hand', () => ({ fulfilByHand: mocks.fulfil, byHandDeps: mocks.deps }))
import { revalidatePath } from 'next/cache'
import { fulfilByHandAction } from '@/app/(shell)/dispatch/by-hand-actions'

const ORDER = 'gid://shopify/Order/9801'
beforeEach(() => {
  vi.clearAllMocks()
  mocks.operator.mockResolvedValue({ id: 'u1', email: 'desk@example.test', name: 'Desk', role: 'operator' })
  mocks.fulfil.mockResolvedValue({ ok: true, say: 'Qimati9801 is fulfilled by hand. Shopify tells the customer.', lines: [], fulfilled: 1 })
})

describe('fulfilByHandAction', () => {
  it('takes the actor from the session and passes what the screen showed', async () => {
    expect(await fulfilByHandAction(ORDER, ['Qimati9802'])).toEqual({ ok: true, message: 'Qimati9801 is fulfilled by hand. Shopify tells the customer.', lines: [] })
    expect(mocks.fulfil).toHaveBeenCalledWith(ORDER, 'desk@example.test', { fake: true }, ['Qimati9802'])
    expect(revalidatePath).toHaveBeenCalledWith('/dispatch')
  })
  it('refuses a bad order id or list, and nobody signed in, before any work', async () => {
    expect((await fulfilByHandAction('gid://shopify/Order/1; drop', [])).ok).toBe(false)
    // The screen always says what it showed; without it the action refuses in words, before any work.
    expect(await fulfilByHandAction(ORDER, undefined as never)).toEqual({ ok: false, message: 'Reload Dispatch and try again. Nothing was sent.', lines: [] })
    expect((await fulfilByHandAction(ORDER, ['Qimati 1 OR 1'])).ok).toBe(false)
    expect((await fulfilByHandAction(ORDER, 'Qimati1' as never)).ok).toBe(false)
    mocks.operator.mockRejectedValue(new Error('Your session has ended. Sign in again to continue.'))
    expect(await fulfilByHandAction(ORDER, [])).toEqual({ ok: false, message: 'Your session has ended. Sign in again to continue. Nothing was sent.', lines: [] })
    expect(mocks.fulfil).not.toHaveBeenCalled()
  })
  it('a refusal is the sentence for the screen; nothing to refresh', async () => {
    mocks.fulfil.mockResolvedValue({ ok: false, say: 'Qimati9801 is cancelled. Do not send it.', lines: [], fulfilled: 0 })
    expect(await fulfilByHandAction(ORDER, [])).toEqual({ ok: false, message: 'Qimati9801 is cancelled. Do not send it.', lines: [] })
    expect(revalidatePath).not.toHaveBeenCalled()
  })
})
