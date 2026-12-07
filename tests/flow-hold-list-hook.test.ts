import { describe, expect, it, vi } from 'vitest'

// No DOM in these tests: React's two hooks are stood in for, so the hook's own wiring is what runs (the effect at once,
// one ref for the component's life). The print itself is the Print slips page's printFrom.
const ref = vi.hoisted(() => ({ current: null as string | null }))
vi.mock('react', () => ({ useRef: () => ref, useEffect: (effect: () => void) => effect() }))
import { useHoldListPrint } from '@/components/hold-list/useHoldListPrint'

describe('useHoldListPrint (D197)', () => {
  it('prints once per read, waits while the page prints something else, and stops once the server says printed', () => {
    const print = vi.fn(async () => {})
    useHoldListPrint(false, '04:28 pm', false, print) // before the cutoff: not due
    useHoldListPrint(true, '04:31 pm', false, print) // the first read after 4:30 pm
    useHoldListPrint(true, '04:31 pm', false, print) // the same read rendered again (the print's own state change)
    useHoldListPrint(true, '04:34 pm', true, print) // the next read while slips print: wait
    useHoldListPrint(true, '04:34 pm', false, print) // idle again on that read: the second try
    useHoldListPrint(false, '04:37 pm', false, print) // printed: the server no longer says due
    expect(print).toHaveBeenCalledTimes(2)
    expect(print).toHaveBeenLastCalledWith('/api/slips/hold-list', { method: 'POST', body: new URLSearchParams({ auto: '1' }) })
  })
})
