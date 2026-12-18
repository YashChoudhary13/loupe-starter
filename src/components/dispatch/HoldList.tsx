'use client'

import { useEffect, useState } from 'react'
import { markHoldListCheckedAction } from '@/app/(shell)/dispatch/hold-list-actions'
import { checkNote, holdName, holdFingerprint, holdSections, holdTotals, isCheck, OWNER_UNREAD, PULL, type HoldList as List } from '@/lib/flow/hold-list'
import { useView } from './useView'

/**
 * The Hold list tab (D196 with G's D197, R4.7, R4.8; screen draft notes section 4): a state banner, then the day's held
 * orders by section, as on the paper. The screen mirrors the paper and repeats no tick; the one button names the count,
 * so pressing it is a statement about that many parcels. No undo (lead, 8 Dec); the server records who pressed, from the
 * session. It sticks to the bottom on a phone and sits in a right column on a laptop.
 */
export interface HoldData { owner: boolean; day: string; list: List | null; guarded?: boolean; due: boolean; late: boolean }
const BANNER = { wait: 'bg-chip text-ink', look: 'bg-[#f5ead2] text-[#5b430f]', stop: 'bg-[#f6dcd9] text-[#9a1f18]', ok: 'bg-[#e3f1e8] text-[#25613f]' } as const
const ink = 'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ink disabled:opacity-40'
const clock = (iso: string) => new Date(iso).toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit', timeZone: 'Asia/Kolkata' })

/** What the banner says and whether the button may be pressed, from the stored list and the time. */
export function holdState(data: Pick<HoldData, 'list' | 'due' | 'late'>): { tone: keyof typeof BANNER; say: string; press: boolean; print: boolean } {
  const { list, due, late } = data
  if (!due) return { tone: 'wait', say: 'The hold list is made at 4:30 pm, when the day\'s orders close.', press: false, print: false }
  if (list?.ownerUnread) return { tone: 'stop', say: OWNER_UNREAD, press: false, print: true }
  if (list?.checkedAt) return { tone: 'ok', say: `Checked${list.checkedBy ? ` by ${list.checkedBy}` : ''} at ${clock(list.checkedAt)}.`, press: false, print: true }
  if (list && !list.rows.length) return { tone: 'ok', say: 'No held orders today. Nothing to print or check.', press: false, print: false }
  if (list?.rows.some(row => row.replacement !== undefined)) return {
    tone: late ? 'stop' : 'look', press: !!list.printedAt, print: true,
    say: (late ? 'Not checked by 5:00 pm. The owner was told on the bot. ' : '') + (list.printedAt ? '' : 'Print the hold list. ') +
      'Tick each line. Remove old labels. Set aside only the parcels marked to stay, then press the button.',
  }
  if (late) return { tone: 'stop', say: 'Not checked by 5:00 pm. The owner was told on the bot. Tick each one on the paper, set it aside, then press the button.', press: !!list?.printedAt, print: true }
  if (!list?.printedAt) return { tone: 'look', say: 'Print the hold list, tick each order on the paper and set its parcel aside, then press the button. Due by 5:00 pm.', press: false, print: true }
  return { tone: 'look', say: 'Tick each order on the paper and set its parcel aside, then press the button. Due by 5:00 pm.', press: true, print: true }
}
/** The red "!" on the tab: from 4:30 pm until a list with orders is checked. */
export const holdDue = (data: Pick<HoldData, 'list' | 'due'>): boolean => data.due && !data.list?.checkedAt && (!data.list || !!data.list.ownerUnread || data.list.rows.length > 0)

export function HoldList({ shown, onDue }: { shown: boolean; onDue: (due: boolean) => void }) {
  const { data, error, loading, reload } = useView<HoldData>('part=hold', shown, true)
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null)
  useEffect(() => { if (data) onDue(holdDue(data)) }, [data, onDue])
  const rows = data?.list?.rows ?? [], state = data && holdState(data)
  const { held, labels } = holdTotals(rows, !!data?.guarded)
  const confirm = [held || !labels ? `All ${held} set aside` : '', labels ? `Old labels removed: ${labels}` : '', 'Hold list checked'].filter(Boolean).join(' · ')
  const check = () => {
    if (!data) return
    setBusy(true); setMessage(null)
    const result = data.guarded ? markHoldListCheckedAction(data.day, holdFingerprint(rows)) : markHoldListCheckedAction(data.day)
    result.then(answer => { setMessage({ ok: answer.ok, text: answer.message }); reload() })
      .catch(() => setMessage({ ok: false, text: 'Loupe could not be reached, so nothing was recorded. Try again.' })).finally(() => setBusy(false))
  }

  return <div className="mt-4 grid gap-4 min-[860px]:grid-cols-[minmax(0,1fr)_300px] min-[860px]:items-start">
    <div className="grid gap-4">
      <div><h2 className="text-[22px] font-semibold">Hold list</h2>
        <p className="mt-1 max-w-[60ch] text-[15px] text-ink-soft">{labels ? `${held} held · ${labels} label check${labels === 1 ? '' : 's'}. Tick each line on the paper.` : 'Every held order of the day, as on the paper. Tick them on the paper, not here.'}</p></div>
      {error && <p role="alert" className="rounded-panel bg-[#f5ead2] p-3 text-[15px] text-[#76520f]">{error} <button type="button" onClick={reload} className="underline">Try again</button></p>}
      {!data && !error && <p className="text-[15px] text-ink-soft">{loading ? 'Reading the hold list…' : ''}</p>}
      {state && <p role="status" className={`rounded-card p-4 text-[16px] font-semibold ${BANNER[state.tone]}`}>{state.say}</p>}
      {holdSections(rows).map(({ title, rows: held }) =>
        <section key={title} aria-label={title} className="rounded-card bg-surface p-4">
          <h3 className="text-[14px] font-bold uppercase tracking-[.04em]">{title} · {held.length}</h3>
          <ul className="mt-2 divide-y divide-line">{held.map(row => <li key={row.section === 'owner' ? row.number : row.orderName} className="flex items-baseline justify-between gap-3 py-2.5">
            <span className="text-[18px] font-semibold tabular-nums">{holdName(row)}</span>
            <span className="text-right text-[14px] font-semibold">{row.courier}{isCheck(row.section) ? <span className="block font-normal text-ink-soft">{checkNote(row)} {PULL}</span> : row.section === 'owner' ? <span className="block font-normal wrap-anywhere">{checkNote(row)}</span> : row.parcel ? <span className="block font-normal text-ink-soft">in Qimati{row.parcel}&apos;s parcel: lift the hold or take it out</span> : null}</span>
          </li>)}</ul>
        </section>)}
    </div>
    {state && (state.print || rows.length > 0) && <aside className="sticky bottom-[84px] grid gap-2 rounded-card bg-surface p-4 shadow-[0_-1px_0_var(--line)] min-[860px]:static min-[860px]:shadow-none">
      {state.print && (rows.length > 0 || data?.list?.ownerUnread) && <form method="post" action="/api/slips/hold-list" target="_blank"><button type="submit" className={`min-h-11 w-full rounded-pill bg-chip px-4 text-[15px] font-semibold ${ink}`}>{data?.list?.printedAt ? 'Print it again' : 'Print the hold list'}</button></form>}
      {data?.list?.ownerUnread ? <button type="button" onClick={reload} className={ink}>Try again</button> : <button type="button" disabled={!state.press || busy} onClick={check} className={`min-h-14 rounded-pill bg-ink px-5 text-[16px] font-semibold text-white ${ink}`}>{busy ? 'Saving…' : confirm}</button>}
      {message && <p role="status" className={`text-[14px] font-semibold ${message.ok ? 'text-[#25613f]' : 'text-[#9a1f18]'}`}>{message.text}</p>}
    </aside>}
  </div>
}
