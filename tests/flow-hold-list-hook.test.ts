import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// No DOM in these tests, so React's two hooks are stood in for with their own rules: one ref for the component's life,
// and an effect that runs only when its dependencies change, after the previous run's cleanup.
const react = vi.hoisted(() => ({ ref: { current: null as string | null }, deps: null as unknown[] | null, cleanup: undefined as void | (() => void) }))
vi.mock('react', () => ({
  useRef: () => react.ref,
  useEffect: (effect: () => void | (() => void), deps: unknown[]) => {
    if (react.deps && deps.every((value, i) => Object.is(value, react.deps![i]))) return
    react.cleanup?.(); react.deps = deps; react.cleanup = effect()
  },
}))
import { SETTLE_MS, useHoldListPrint } from '@/components/hold-list/useHoldListPrint'

beforeEach(() => { vi.useFakeTimers(); react.ref.current = null; react.deps = null; react.cleanup = undefined })
afterEach(() => vi.useRealTimers())

describe('useHoldListPrint (D197)', () => {
  it('prints once per read, after a short wait, with auto=1', () => {
    const print = vi.fn(async () => {})
    useHoldListPrint(false, '04:28 pm', false, print) // before the cutoff: not due
    useHoldListPrint(true, '04:31 pm', false, print) // the first read after 4:30 pm
    expect(print).not.toHaveBeenCalled()
    vi.advanceTimersByTime(SETTLE_MS)
    expect(print).toHaveBeenCalledTimes(1)
    expect(print).toHaveBeenLastCalledWith('/api/slips/hold-list', { method: 'POST', body: new URLSearchParams({ auto: '1' }) })
    useHoldListPrint(true, '04:31 pm', true, print); useHoldListPrint(true, '04:31 pm', false, print) // its own print came and went
    vi.advanceTimersByTime(SETTLE_MS * 3)
    useHoldListPrint(false, '04:34 pm', false, print) // printed: the server no longer says due
    vi.advanceTimersByTime(SETTLE_MS * 3)
    expect(print).toHaveBeenCalledTimes(1)
  })
  it('gives way when the page starts its own print in the same commit, and prints once the page is idle again', () => {
    const print = vi.fn(async () => {})
    useHoldListPrint(true, '04:31 pm', false, print) // both effects see an idle page
    useHoldListPrint(true, '04:31 pm', true, print) // the page's own print turned it busy within the wait
    vi.advanceTimersByTime(SETTLE_MS * 5)
    expect(print).not.toHaveBeenCalled()
    useHoldListPrint(true, '04:31 pm', false, print) // the page's batch is on paper
    vi.advanceTimersByTime(SETTLE_MS)
    expect(print).toHaveBeenCalledTimes(1)
  })
  it('D215: a courier\'s last check before its pickup prints through the same hook, to its own route, once per read', () => {
    const print = vi.fn(async () => {})
    useHoldListPrint(true, '03:41 pm', false, print, '/api/slips/last-check')
    vi.advanceTimersByTime(SETTLE_MS)
    expect(print.mock.calls).toEqual([['/api/slips/last-check', { method: 'POST', body: new URLSearchParams({ auto: '1' }) }]])
  })
})
