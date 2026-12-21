import { renderToString } from 'react-dom/server'
import { createElement } from 'react'
import { describe, expect, it, vi } from 'vitest'

/** D212, the last check: the job names reach the print from the page's own call sites (PrintScreen.tsx), not only through
 * `printer`. The page is rendered on the server with its printer pretended; the forms it builds are kept so their submit can
 * be run, and its empty text fields start filled ("Qimati20"), since a server render takes no typing. */
const seen = vi.hoisted(() => ({ forms: [] as Record<string, unknown>[], holdPrint: null as null | ((path: string, init: RequestInit) => Promise<unknown>), printFrom: vi.fn(async () => 0) }))
vi.mock('@/lib/flow/desk-check', () => ({ deskBlock: vi.fn(async () => null) }))
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: () => {} }) }))
vi.mock('@/app/(shell)/dispatch/print/actions', () => ({ retryProgressAction: vi.fn(), retryPageAction: vi.fn(), printWithRollStickerAction: vi.fn(), answerStillHereAction: vi.fn() }))
vi.mock('@/components/hold-list/useHoldListPrint', () => ({ useHoldListPrint: (_due: boolean, _read: string | undefined, _busy: boolean, print: (path: string, init: RequestInit) => Promise<unknown>) => { seen.holdPrint = print } }))
vi.mock('@/components/slips/printer', async original => ({ ...(await original<typeof import('@/components/slips/printer')>()),
  printer: () => ({ printFrom: seen.printFrom, printBatch: vi.fn(), printAll: vi.fn(), printOne: vi.fn(), autoRun: vi.fn(), read: vi.fn() }) }))
vi.mock('react', async original => { const react = await original<typeof import('react')>(); return { ...react, useState: (start: unknown) => react.useState(start === '' ? 'Qimati20' : start) } })
for (const runtime of ['react/jsx-runtime', 'react/jsx-dev-runtime']) {
  vi.doMock(runtime, async () => {
    const real = await vi.importActual<Record<string, (...args: unknown[]) => unknown>>(runtime)
    const keep = (make: (...args: unknown[]) => unknown) => (type: unknown, props: Record<string, unknown>, ...rest: unknown[]) => { if (type === 'form') seen.forms.push(props); return make(type, props, ...rest) }
    return { ...real, ...(real.jsx ? { jsx: keep(real.jsx), jsxs: keep(real.jsxs!) } : {}), ...(real.jsxDEV ? { jsxDEV: keep(real.jsxDEV) } : {}) }
  })
}

describe('the Print slips page names the prints it starts itself', async () => {
  const { PrintScreen } = await import('@/components/slips/PrintScreen')
  renderToString(createElement(PrintScreen, { rows: [], leftOut: [], unprinted: 0, truncated: false, oldest: null, batches: [] }))
  it('the hold list prints as "Qimati hold list"', async () => {
    const init = { method: 'POST', body: new URLSearchParams({ auto: '1' }) }
    await seen.holdPrint!('/api/slips/hold-list', init)
    expect(seen.printFrom).toHaveBeenCalledWith('/api/slips/hold-list', init, 'Qimati hold list')
  })
  it('D215: a courier\'s check before its pickup prints as "Qimati check before the pickup"', async () => {
    seen.printFrom.mockClear()
    const init = { method: 'POST', body: new URLSearchParams({ auto: '1' }) }
    await seen.holdPrint!('/api/slips/last-check', init)
    expect(seen.printFrom).toHaveBeenCalledWith('/api/slips/last-check', init, 'Qimati check before the pickup')
  })
  it('a one-order reprint from Printed batches prints as "Qimati reprint <order>"', () => {
    seen.printFrom.mockClear()
    const reprint = seen.forms.find(form => typeof form.onSubmit === 'function' && form.action === undefined)!
    ;(reprint.onSubmit as (event: { preventDefault(): void }) => void)({ preventDefault: () => {} })
    expect(seen.printFrom).toHaveBeenCalledWith('/api/slips/order/20', undefined, 'Qimati reprint 20')
  })
})
