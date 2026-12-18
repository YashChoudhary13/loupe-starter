import { createElement } from 'react'
import { renderToString } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import { daySummaryOf, forRole, type DayFacts, type RedRow } from '@/lib/flow/summary'
vi.mock('@/app/(shell)/dispatch/alert-actions', () => ({ resolveAlertAction: vi.fn() }))
import { DayBody } from '@/components/dispatch/DayView'

/** Invented order numbers only. */
const summary = (changes: Partial<DayFacts> = {}) => daySummaryOf({ day: '2026-12-08', orders: [], slips: [], pages: [], handed: new Set(), resent: 0, watchAt: new Date().toISOString(), complete: true, now: new Date(), ...changes })
const alert: RedRow = { kind: 'still_in_office', orderName: 'Qimati9401', since: '2026-12-06T05:00:00Z', reason: 'Printed 5 Dec. Not sent and not on hold.', alertId: '00000000-0000-4000-8000-000000000001', actions: ['resolve'] }
const render = (red: RedRow[] | null, s = summary(), today = '2026-12-08') => renderToString(createElement(DayBody, { data: { owner: false, summary: s, red }, today, onMarked: () => {} })).replace(/<!-- -->/g, '')

describe('the Day tab (D196, R8, R6.6, R6.7)', () => {
  it('puts the red items first, with Resolved / Not resolved only where the server offered them (the owner)', () => {
    const owner = render(forRole([alert], true)), staff = render(forRole([alert], false))
    expect(owner).toMatch(/Needs action[\s\S]*Booked, still in the office[\s\S]*Qimati9401[\s\S]*>Resolved<\/button>[\s\S]*>Not resolved<\/button>[\s\S]*By courier/)
    expect(staff).toContain('Qimati9401')
    expect(staff).not.toMatch(/>Resolved<\/button>/)
    expect(render([])).toContain('Nothing needs action.')
  })
  it('D222 counts active stops and separates outside X fulfilments from Loupe bookings', () => {
    const s = summary()
    s.stopped = ['Qimati1 · DTDC booking cancelled']
    Object.assign(s.dtdc, { x: 1, outsideX: 1 })
    s.sent.x = 1
    const html = render([], s)
    expect(html).not.toMatch(/Nothing needs action|booked by Loupe/)
    expect(html).toContain('1</b>need action')
    expect(html).toContain('1 X, fulfilled outside Loupe')
    s.dtdc.x++
    expect(render([], s)).toMatch(/1 X, booked by Loupe.*0 of 1 sent/)
  })
  it('shows package J\'s answers: picked-up counts, Delhivery\'s pickup booked or not, a dash until checked', () => {
    const s = summary({ picked: { dtdc: { picked: 9, waiting: 1, at: '2026-12-09T03:30:00Z' }, delhivery: null }, pickupToday: true })
    s.dtdc.x = 10; s.delhivery.booked = 4
    const today = render([], s)
    expect(today).toContain('9 of 10 picked up')
    expect(today).toContain('checked tomorrow at 9:00')
    expect(today).toMatch(/Pickup<\/span><span[^>]*>booked</)
    const past = render(null, { ...s, delhivery: { ...s.delhivery, pickupToday: false } }, '2026-12-10')
    expect(past).toMatch(/Picked up<\/span><span[^>]*>—</)
    expect(past).toMatch(/Pickup<\/span><span[^>]*>not booked</)
  })
  it('D215 review, defect 5: a late hold is titled right for DTDC\'s 4:30 pm and Delhivery\'s 11:30 am; its own words give the time', () => {
    const late = (n: number, reason: string): RedRow => ({ kind: 'hold_after_cutoff', orderName: `Qimati${n}`, since: '2026-12-08T06:15:00Z', reason, alertId: `00000000-0000-4000-8000-00000000000${n}`, actions: ['resolve'] })
    const html = render([late(1, 'Qimati1 was put on hold after 11:30 am.'), late(2, 'Qimati2 was put on hold after the 4:30 pm cutoff.')])
    expect(html).not.toContain('Hold after 4:30 pm')
    expect(html.match(/>Late hold </g)).toHaveLength(2)
    expect(html).toContain('Qimati1 was put on hold after 11:30 am.'); expect(html).toContain('Qimati2 was put on hold after the 4:30 pm cutoff.')
  })
  it('says a stopped watcher and a short count in red words, never silently', () => {
    expect(render([], summary({ watchAt: null }))).toContain('The order watcher has not run since it was set up.')
    expect(render([], summary({ complete: false }))).toContain('these counts are short')
  })
})
