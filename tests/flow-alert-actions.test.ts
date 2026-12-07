import { beforeEach, describe, expect, it, vi } from 'vitest'
const mocks = vi.hoisted(() => ({ operator: vi.fn(), resolve: vi.fn() }))
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }))
vi.mock('@/lib/auth/authorize', () => ({ requireOperatorForAction: mocks.operator, actorFor: (operator: { email: string }) => operator.email }))
vi.mock('@/lib/flow/alerts', () => ({ resolveAlert: mocks.resolve }))
import { resolveAlertAction } from '@/app/(shell)/dispatch/alert-actions'

const ID = '3f0c5a0e-6d0b-4a53-9d2e-0a4a3b1f7c11'
beforeEach(() => { vi.clearAllMocks(); mocks.operator.mockResolvedValue({ id: 'u1', email: 'owner@example.test', name: 'Owner', role: 'admin' }); mocks.resolve.mockResolvedValue('resolved') })

describe('resolveAlertAction', () => {
  it('takes the actor and the role from the session; the note goes to resolveAlert, which cleans it', async () => {
    expect(await resolveAlertAction(ID, false, '  customer\ncollects  ')).toEqual({ ok: true, message: 'Marked not resolved.' })
    expect(mocks.resolve).toHaveBeenCalledWith({ id: ID, resolved: false, by: 'owner@example.test', note: '  customer\ncollects  ', admin: true })
  })
  it('an operator is not the owner', async () => {
    mocks.operator.mockResolvedValue({ id: 'u2', email: 'staff@example.test', name: 'Staff', role: 'operator' })
    await resolveAlertAction(ID, true)
    expect(mocks.resolve).toHaveBeenCalledWith(expect.objectContaining({ by: 'staff@example.test', admin: false, note: null }))
  })
  it('refuses a bad id or answer, and nobody signed in, before any work', async () => {
    expect((await resolveAlertAction('1; drop table', true)).ok).toBe(false)
    expect((await resolveAlertAction(ID, 'yes' as never)).ok).toBe(false)
    mocks.operator.mockRejectedValue(new Error('Your session has ended. Sign in again to continue.'))
    expect(await resolveAlertAction(ID, true)).toEqual({ ok: false, message: 'Your session has ended. Sign in again to continue.' })
    expect(mocks.resolve).not.toHaveBeenCalled()
  })
  it('says when someone marked it first, and passes a refusal on as its sentence', async () => {
    mocks.resolve.mockResolvedValueOnce('already')
    expect(await resolveAlertAction(ID, true)).toEqual({ ok: true, message: 'This was marked already.' })
    mocks.resolve.mockRejectedValueOnce(new Error('Only the owner marks this one.'))
    expect(await resolveAlertAction(ID, true)).toEqual({ ok: false, message: 'Only the owner marks this one.' })
  })
})
