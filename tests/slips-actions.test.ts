import { beforeEach, describe, expect, it, vi } from 'vitest'
const auth = vi.hoisted(() => ({ role: 'operator' as 'admin' | 'operator' }))
const calls = vi.hoisted(() => ({ roll: [] as string[], retry: [] as string[], answer: [] as unknown[], alerts: [] as { kind: string; key: string }[] }))
vi.mock('server-only', () => ({}))
vi.mock('next/cache', () => ({ revalidatePath: () => {} }))
vi.mock('@/lib/auth/authorize', () => ({ requireOperatorForAction: async () => ({ id: 'u1', email: `${auth.role}@example.test`, name: null, role: auth.role }), actorFor: (o: { email: string }) => o.email }))
vi.mock('@/lib/flow/pages', () => ({
  rollPage: async (id: string) => { calls.roll.push(id); return { order_number: 9 } },
  retryPage: async (id: string) => { calls.retry.push(id); return { order_number: 9 } },
  answerPage: async (id: string, answer: string) => { calls.answer.push([id, answer]); return { order_number: 9, detail: { older: 5 } } },
}))
vi.mock('@/lib/flow/alerts', () => ({ raiseAlert: async (input: { kind: string; key: string }) => { calls.alerts.push({ kind: input.kind, key: input.key }); return 'raised' } }))
vi.mock('@/lib/slips/store', () => ({}))
vi.mock('@/lib/shopify/slip-orders', () => ({ slipShopifyError: (e: Error) => e.message }))
vi.mock('@/lib/shopify/client', () => ({ ShopifyClient: class {} }))
import { answerStillHereAction, printWithRollStickerAction, retryPageAction } from '@/app/(shell)/dispatch/print/actions'

const ID = '0b6f5a3e-1c2d-4e5f-8a9b-0c1d2e3f4a5b'
beforeEach(() => { calls.roll.length = 0; calls.retry.length = 0; calls.answer.length = 0; calls.alerts.length = 0 })

describe('Print slips actions (D192)', () => {
  it('R2.4: only the owner prints a page with a roll sticker', async () => {
    auth.role = 'operator'
    expect(await printWithRollStickerAction(ID)).toEqual({ ok: false, message: 'Only the owner can print a slip with a roll sticker.' }); expect(calls.roll).toEqual([])
    auth.role = 'admin'
    expect(await printWithRollStickerAction(ID)).toMatchObject({ ok: true }); expect(calls.roll).toEqual([ID])
  })
  it('any operator retries a red page; an id that is not a page id is refused before anything is written', async () => {
    auth.role = 'operator'
    expect(await retryPageAction(ID)).toMatchObject({ ok: true, message: 'Qimati9 is tried again with the next print.' })
    expect(await retryPageAction('../x')).toMatchObject({ ok: false }); expect(calls.retry).toEqual([ID])
  })
  it('R3.6: "It has left" tells the owner the older order left without the scan; "Still here" does not', async () => {
    expect(await answerStillHereAction(ID, 'here')).toMatchObject({ ok: true }); expect(calls.alerts).toEqual([])
    expect(await answerStillHereAction(ID, 'left')).toMatchObject({ ok: true }); expect(calls.alerts).toEqual([{ kind: 'left_without_scan', key: 'left_without_scan:5' }])
    expect(await answerStillHereAction(ID, 'maybe' as 'here')).toMatchObject({ ok: false }); expect(calls.answer).toHaveLength(2)
  })
})
