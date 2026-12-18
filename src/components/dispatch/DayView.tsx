'use client'

import { useState } from 'react'
import { resolveAlertAction } from '@/app/(shell)/dispatch/alert-actions'
import type { DaySummary, PickedUp, RedRow, RedRowKind } from '@/lib/flow/summary'
import { useView } from './useView'

/**
 * The Day tab (D196, R8, R6.6, R6.7; screen draft notes section 5): one window day, problems before totals. A date
 * control that never passes today; stat pills; the red items (today only, they are the state now) with the owner's
 * Resolved / Not resolved where the server offered them (role admin; staff read the same list); then a ledger per courier
 * with thin meters (DESIGN.md charts: strokes, no fills); then the other counts. A past day is the same view, settled.
 */
export interface DayData { owner: boolean; summary: DaySummary; red: RedRow[] | null }
const TITLE: Readonly<Record<RedRowKind, string>> = {
  booking: 'Booking failed', check: 'Check the slip', answer_lost: 'Answer lost', question: 'Question before printing', mark: 'In progress mark failed', cancel: 'Cancel not done',
  address: 'Address changed', different_address: 'Different address in one parcel', courier_down: 'Courier not booking', wallet_low: 'Courier wallet low', cancel_failed: 'Cancel failed',
  picked_up_while_cancelling: 'Picked up while cancelling', hold_after_cutoff: 'Late hold', hold_list_none: 'Hold list: none today', hold_list_unchecked: 'Hold list not checked',
  still_in_office: 'Booked, still in the office', mismatch: 'Number does not match', left_without_scan: 'Left without the scan', fulfilled_still_here: 'Fulfilled, still here', no_pickup: 'No pickup',
  not_on_paper: 'Slips not confirmed on paper', owner_cancel_late: 'DTDC owner stop',
}
const ink = 'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ink disabled:opacity-40'
const istToday = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date())
const shift = (day: string, by: number) => new Date(Date.parse(`${day}T00:00:00Z`) + by * 86_400_000).toISOString().slice(0, 10)
const longDay = (day: string) => new Date(`${day}T12:00:00+05:30`).toLocaleDateString('en-IN', { weekday: 'long', day: 'numeric', month: 'long', timeZone: 'Asia/Kolkata' })
const shortDay = (day: string) => new Date(`${day}T12:00:00+05:30`).toLocaleDateString('en-IN', { day: 'numeric', month: 'long', timeZone: 'Asia/Kolkata' })
const when = (iso: string) => new Date(iso).toLocaleString('en-IN', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit', timeZone: 'Asia/Kolkata' })

/** A thin stroke: how much of a whole is done (DESIGN.md: lines, no fills, no gridlines). */
const Meter = ({ part, whole }: { part: number; whole: number }) => whole > 0
  ? <div aria-hidden="true" className="mt-1.5 h-[3px] rounded-full bg-line"><div className="h-full rounded-full bg-ink" style={{ width: `${Math.min(100, (part / whole) * 100)}%` }} /></div> : null
const Line = ({ label, value, tone = '' }: { label: React.ReactNode; value: React.ReactNode; tone?: string }) =>
  <div className="flex items-baseline justify-between gap-3 py-1 text-[15px]"><span>{label}</span><span className={`text-right font-semibold ${tone}`}>{value}</span></div>
/** Package J's morning check (R6.7): a dash until it has run; for today, when it runs. */
const picked = (p: PickedUp | null, today: boolean) => p ? `${p.picked} of ${p.picked + p.waiting} picked up` : today ? 'checked tomorrow at 9:00' : '—'

export function RedItem({ row, onMarked }: { row: RedRow; onMarked: () => void }) {
  const [busy, setBusy] = useState(false)
  const [said, setSaid] = useState('')
  const mark = (resolved: boolean) => {
    if (!row.alertId) return
    setBusy(true)
    resolveAlertAction(row.alertId, resolved).then(answer => { setSaid(answer.message); if (answer.ok) onMarked() })
      .catch(() => setSaid('Loupe could not be reached, so nothing was marked. Try again.')).finally(() => setBusy(false))
  }
  return <li className="grid gap-1 border-t border-line py-3 first:border-t-0">
    <p className="text-[16px] font-semibold">{TITLE[row.kind] ?? row.kind} <span className="text-[13px] font-normal text-ink-soft">since {when(row.since)}</span></p>
    {row.orderName && <p className="text-[15px] font-semibold">{row.orderName}</p>}
    <p className="text-[15px] text-ink-soft">{row.reason}</p>
    {row.lines?.map(line => <p key={line} className="text-[14px] text-ink-soft">{line}</p>)}
    {row.actions.includes('resolve') && <div className="mt-1 flex gap-2">
      <button type="button" disabled={busy} onClick={() => mark(true)} className={`min-h-11 rounded-pill bg-ink px-4 text-[14px] font-semibold text-white ${ink}`}>Resolved</button>
      <button type="button" disabled={busy} onClick={() => mark(false)} className={`min-h-11 rounded-pill bg-chip px-4 text-[14px] font-semibold ${ink}`}>Not resolved</button>
    </div>}
    {said && <p role="status" className="text-[14px] font-semibold">{said}</p>}
  </li>
}

export function DayBody({ data, today, onMarked }: { data: DayData; today: string; onMarked: () => void }) {
  const s = data.summary, isToday = s.day === today
  const red = data.red ?? [], counted = s.red.booking + s.red.address + s.red.mark
  const action = (isToday ? red.length : counted) + (s.stopped?.length ?? 0)
  const outside = s.dtdc.outsideX ?? 0, booked = s.dtdc.x - outside
  const dtdc = s.dtdc.x + s.dtdc.d + s.dtdc.roll, delhivery = s.delhivery.booked + s.delhivery.notBooked
  const typed = (label: string, n: number, sent: number) => n > 0 && <section className="border-t border-line py-3">
    <Line label={<b className="text-[16px]">{label}</b>} value={<>{n} <span className="text-[13px] font-normal text-ink-soft">{n === 1 ? 'order' : 'orders'}</span></>} />
    <Line label="Typed on the hand list" value={sent === n ? 'all typed' : `${n - sent} to type`} /><Meter part={sent} whole={n} /></section>
  return <div className="grid gap-4">
    {!s.complete && <p role="alert" className="rounded-panel bg-[#f5ead2] p-3 text-[15px] text-[#76520f]">More than 150 orders were placed in this window, so these counts are short.</p>}
    {s.watchStale && <p role="alert" className="rounded-panel bg-[#f6dcd9] p-3 text-[15px] text-[#9a1f18]">The order watcher has not run since {s.watchLastRun ? when(s.watchLastRun) : 'it was set up'}. New holds and changes are not being seen. Tell the owner.</p>}
    <div aria-label="The day in numbers" className="flex flex-wrap gap-2">
      {([[s.orders, 'orders', ''], [s.fulfilled, 'sent', 'bg-ink text-white'], [s.left.scan, 'booked, not sent', ''], [s.left.type, 'to type', ''], [action, 'need action', red.length || counted || action ? 'text-[#9a1f18]' : '']] as const).map(([n, label, tone]) =>
        <span key={label} className={`inline-flex min-h-10 items-center gap-1.5 rounded-pill bg-surface px-4 text-[14px] ${tone}`}><b className="text-[17px] tabular-nums">{n}</b>{label}</span>)}
    </div>
    <div className="grid gap-4 min-[860px]:grid-cols-2 min-[860px]:items-start">
      <section aria-label="Needs action" className={`rounded-card p-4 ${action ? 'border-2 border-[#b3261e] bg-surface' : 'bg-surface'}`}>
        <h3 className="text-[17px] font-semibold text-[#9a1f18]">Needs action</h3>
        {s.stopped?.map(line => <p key={line} className="mt-2 whitespace-pre-line rounded-panel bg-[#f5ead2] p-3 text-[15px] text-[#76520f]">{line}</p>)}
        {isToday ? (red.length ? <ul className="mt-1">{red.map(row => <RedItem key={`${row.kind}-${row.alertId ?? row.pageId ?? row.orderName}-${row.since}`} row={row} onMarked={onMarked} />)}</ul> : !action && <p className="mt-2 text-[15px] text-ink-soft">Nothing needs action.</p>)
          : <div className="mt-2"><Line label="Booking failed" value={s.red.booking} /><Line label="Address changed" value={s.red.address} /><Line label="In progress mark failed" value={s.red.mark} /></div>}
      </section>
      <section aria-label="By courier" className="rounded-card bg-surface p-4">
        <h3 className="text-[17px] font-semibold">By courier</h3>
        {dtdc > 0 && <section className="py-3">
          <Line label={<b className="text-[16px]">DTDC</b>} value={<>{dtdc} <span className="text-[13px] font-normal text-ink-soft">orders</span></>} />
          {booked > 0 && <><Line label={`${booked} X, booked by Loupe`} value={`${s.sent.x - outside} of ${booked} sent`} /><Meter part={s.sent.x - outside} whole={booked} /></>}
          {outside > 0 && <Line label={`${outside} X, fulfilled outside Loupe`} value="sent" />}
          {s.dtdc.d > 0 && <Line label={`${s.dtdc.d} D, not booked`} value={s.sent.d === s.dtdc.d ? 'all typed' : `${s.dtdc.d - s.sent.d} to type`} />}
          {s.dtdc.roll > 0 && <Line label={`${s.dtdc.roll} on a roll sticker`} value={s.sent.roll === s.dtdc.roll ? 'all typed' : `${s.dtdc.roll - s.sent.roll} to type`} />}
          <Line label="Picked up" value={picked(s.dtdc.pickedUp, isToday)} />
        </section>}
        {delhivery > 0 && <section className="border-t border-line py-3">
          <Line label={<b className="text-[16px]">Delhivery</b>} value={<>{delhivery} <span className="text-[13px] font-normal text-ink-soft">orders</span></>} />
          <Line label="Fulfilled" value={`${s.delhivery.fulfilled} of ${delhivery} sent`} /><Meter part={s.delhivery.fulfilled} whole={delhivery} />
          {s.delhivery.booked > 0 && <><Line label="Picked up" value={picked(s.delhivery.pickedUp, isToday)} />
          <Line label="Pickup" value={s.delhivery.pickupToday ? 'booked' : 'not booked'} tone={s.delhivery.pickupToday ? 'text-[#25613f]' : 'text-[#9a1f18]'} /></>}
        </section>}
        {typed('Tirupati', s.tirupati, s.sent.tirupati)}{typed('India Post', s.indiaPost, s.sent.indiaPost)}{typed('International', s.international, s.sent.international)}
        {dtdc + delhivery + s.tirupati + s.indiaPost + s.international === 0 && <p className="mt-2 text-[15px] text-ink-soft">{s.day > today ? 'Nothing printed for this day yet.' : 'No order of this day is at a courier yet.'}</p>}
      </section>
    </div>
    <section aria-label="Other counts" className="rounded-card bg-surface p-4">
      <Line label="By hand" value={s.byHand} /><Line label="Held (see the Hold list)" value={s.held} />
      <Line label="Need an address" value={s.needAddress ? `${s.needAddress}: ${s.needAddressOrders.join(', ')}` : 0} />
      <Line label="Waiting to print" value={s.waiting} /><Line label="Cancelled" value={s.cancelled} /><Line label="Sent again" value={s.resent} />
      {s.noCourier > 0 && <Line label="No courier on the slip" value={s.noCourier} tone="text-[#9a1f18]" />}
    </section>
  </div>
}

export function DayView({ shown }: { shown: boolean }) {
  const today = istToday()
  const [day, setDay] = useState(today)
  const { data, error, loading, reload } = useView<DayData>(`part=day&day=${day}`, shown)
  const go = (next: string) => { if (/^\d{4}-\d{2}-\d{2}$/.test(next) && next <= today) setDay(next) }
  const pill = `inline-grid min-h-11 min-w-11 place-items-center rounded-pill bg-chip px-3 text-[15px] font-semibold ${ink}`
  return <div className="mt-4 grid gap-4">
    <div className="flex flex-wrap items-center gap-2">
      <button type="button" aria-label="The day before" onClick={() => go(shift(day, -1))} className={pill}>‹</button>
      <input type="date" aria-label="Day" value={day} max={today} onChange={event => go(event.target.value)} className={`min-h-11 rounded-pill bg-chip px-4 text-[15px] ${ink}`} />
      <button type="button" aria-label="The day after" disabled={day >= today} onClick={() => go(shift(day, 1))} className={pill}>›</button>
      <button type="button" disabled={day === today} onClick={() => setDay(today)} className={`min-h-11 rounded-pill bg-ink px-4 text-[15px] font-semibold text-white ${ink}`}>Today</button>
      {loading && <span className="text-[14px] text-ink-soft">Reading…</span>}
    </div>
    <p className="text-[14px] text-ink-soft">{longDay(day)} · orders from {shortDay(shift(day, -1))} 4:31 pm to 4:30 pm{day === today ? ' · live' : ''}</p>
    {error && <p role="alert" className="rounded-panel bg-[#f5ead2] p-3 text-[15px] text-[#76520f]">{error} <button type="button" onClick={reload} className="underline">Try again</button></p>}
    {data && data.summary.day === day && <DayBody data={data} today={today} onMarked={reload} />}
  </div>
}
