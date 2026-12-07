'use client'

import { useEffect, useRef } from 'react'
import { shouldPrintHoldList } from '@/lib/flow/hold-list'

/** The office PC prints the day's hold list by itself (D197, R4.6), from the Print slips auto page. `due` is the
 * server's answer on this read (`holdListDueToday`: after 4:30 pm, not printed yet); `read` names the read (the page's
 * clock); `busy` is true while the page prints something else; `print` is the page's own print-from-a-route. At most one
 * try per read: a try that did not print is made again on the next read; once the PC's copy is out the server stops
 * saying due, and a second tab or PC is refused it. */
export function useHoldListPrint(due: boolean, read: string | undefined, busy: boolean, print: (path: string, init: RequestInit) => Promise<unknown>): void {
  const tried = useRef<string | null>(null)
  useEffect(() => {
    if (!shouldPrintHoldList(due, busy, read, tried.current)) return
    tried.current = read ?? null
    void print('/api/slips/hold-list', { method: 'POST', body: new URLSearchParams({ auto: '1' }) }) // the PC's copy: one a day, whatever else printed it
  }, [due, read, busy]) // eslint-disable-line react-hooks/exhaustive-deps -- `print` is a new function on every render
}
