'use client'

import { useEffect, useRef } from 'react'
import { shouldPrintHoldList } from '@/lib/flow/hold-list'

/** How long the hook waits before printing. The page's own auto print runs its effect in the same commit as this one and
 * sees the same idle stage; within this wait its stage turns busy, the effect re-runs and the pending print is dropped. */
export const SETTLE_MS = 1_000

/** The office PC prints the day's hold list by itself (D197, R4.6), from the Print slips auto page. `due` is the
 * server's answer on this read (`holdListDueToday`: after 4:30 pm, the PC's copy not out yet); `read` names the read
 * (the page's clock); `busy` is true while the page prints something else; `print` is the page's own
 * print-from-a-route. It waits SETTLE_MS and for an idle page, then tries at most once per read: a try that did not
 * print is made again on the next read; once the PC's copy is out the server stops saying due, and a second tab or PC
 * is refused it. `path` (D215): the same for a courier's last check before its pickup, `/api/slips/last-check`. */
export function useHoldListPrint(due: boolean, read: string | undefined, busy: boolean, print: (path: string, init: RequestInit) => Promise<unknown>, path = '/api/slips/hold-list'): void {
  const tried = useRef<string | null>(null)
  useEffect(() => {
    if (!shouldPrintHoldList(due, busy, read, tried.current)) return
    const timer = setTimeout(() => {
      tried.current = read ?? null
      void print(path, { method: 'POST', body: new URLSearchParams({ auto: '1' }) }) // the PC's copy: one a day, whatever else printed it
    }, SETTLE_MS)
    return () => clearTimeout(timer) // the page turned busy (or the read changed) before the wait was over
  }, [due, read, busy, path]) // eslint-disable-line react-hooks/exhaustive-deps -- `print` is a new function on every render
}
