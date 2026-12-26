import { personKey } from './club'
import { num } from './plan'
import type { SlipRow } from './types'

/** Auto print (?auto on Print slips): the page re-reads the open orders every few minutes and prints whatever is new,
 * until the 4:30 PM IST dispatch cutoff. The office PC opens the page at logon in a kiosk-printing browser, so the
 * dialog never shows (owner, 2026-10-20). Pure helpers; the clock is read by the caller. */
export const AUTO_EVERY_MS = 3 * 60_000
export const CUTOFF_IST = 16 * 60 + 30

/** D239, AUTO_PRINT_VIA=agent: said by the ?auto page and by every door that page prints through. */
export const AGENT_PRINTS = 'The office print agent prints new slips now, so this window prints nothing by itself. The buttons still work.'

/** Minutes since midnight in Asia/Kolkata. */
export function istMinutes(now = new Date()): number {
  const parts = new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Kolkata', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(now)
  const part = (type: string) => Number(parts.find(item => item.type === type)?.value ?? 0)
  return part('hour') * 60 + part('minute')
}
export const autoDue = (minutes: number): boolean => minutes < CUTOFF_IST
export const istClock = (now = new Date()): string => now.toLocaleTimeString('en-IN', { timeZone: 'Asia/Kolkata', hour: '2-digit', minute: '2-digit' })

/** D219: split only new paid rows, before any queue or booking writes. Booking works one person at a time
 * and counts the pieces of partners printing together. An account at another address is a different parcel. */
export function firstSlips(rows: SlipRow[], minutes: number, now: Date) {
  const waiting: number[] = []
  if (!minutes || istMinutes(now) >= CUTOFF_IST - minutes) return { ready: rows, waiting }
  const placedBy = now.getTime() - minutes * 60_000
  const people = new Set(rows.filter(({ order }) => Date.parse(order.createdAt) > placedBy).map(({ order }) => personKey(order)))
  const ready: SlipRow[] = []
  for (const row of rows) {
    if (people.has(personKey(row.order))) waiting.push(num(row.order.name))
    else ready.push(row)
  }
  return { ready, waiting }
}
