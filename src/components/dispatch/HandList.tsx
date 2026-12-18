'use client'

import { useEffect, useState } from 'react'
import { fulfilByHandAction } from '@/app/(shell)/dispatch/by-hand-actions'
import { fulfilTypedAction } from '@/app/(shell)/dispatch/typed-actions'
import { checkNumber, HAND_RULES } from '@/lib/dispatch/hand-number'
import { CARRIERS } from '@/lib/dispatch/types'
import type { HandCourier, HandRow } from '@/lib/flow/summary'
import { useView } from './useView'

/**
 * The Hand list tab (D196, R6.4, R6.5; screen draft notes section 3): the parcels that left without a number Loupe booked,
 * yesterday's and older, by courier, oldest first. One row opens at a time; its number is checked as staff type (a shape
 * only warns, the lead's ruling 5), and Fulfil sends it in one press (`fulfilTypedAction`), the server checking all again.
 * A D row also offers By hand, smaller, so it is never hit instead of Fulfil. A scanner's Enter in the field presses
 * nothing: a number is sent only by the button. The old list stays closed at the foot (ruling 4).
 */
export interface HandData { stopped?: string[]; owner: boolean; rows: HandRow[]; used: Record<string, string[]> }
interface Result { ok: boolean; message: string; lines: { orderName: string; say: string; ok: boolean }[] }
interface Done { orderName: string; how: string; at: string }

const COURIERS = Object.keys(HAND_RULES) as HandCourier[]
const TONE = { none: 'text-ink-soft', ok: 'text-[#25613f]', look: 'text-[#76520f]', stop: 'text-[#9a1f18]' } as const
const ink = 'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ink disabled:opacity-40'
const time = () => new Date().toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit', timeZone: 'Asia/Kolkata' })

function Age({ days }: { days: number }) {
  const tone = days >= 3 ? 'bg-[#f6dcd9] text-[#9a1f18]' : days === 2 ? 'bg-[#f5ead2] text-[#76520f]' : 'bg-chip text-ink-soft'
  return <span className={`shrink-0 rounded-pill px-3 py-1 text-[13px] font-semibold ${tone}`}>{days === 1 ? 'Yesterday' : `${days} days`}</span>
}
const Mark = ({ courier }: { courier: HandCourier }) => <span aria-hidden="true" className="inline-grid h-8 min-w-8 shrink-0 place-items-center rounded-[8px] bg-[#f0e3c4] px-1 text-[12px] font-extrabold text-[#5b430f]">{HAND_RULES[courier].mark}</span>

/** What the row's box holds besides the order itself, as staff must act on it. */
function boxLines(row: HandRow): string[] {
  return [
    ...row.travelsWith.map(name => `${name} goes with it, on the same number.`),
    ...row.waiting.map(name => `${name} is not In progress yet. It gets this number later, on its own row.`),
    ...row.held.map(name => `${name} is on hold. It does not go with this number.`),
    ...row.cancelled.map(name => `${name} is cancelled. Take its items out of this parcel.`),
  ]
}

export function Row({ row, used, onDone }: { row: HandRow; used: HandData['used']; onDone: (done: Done) => void }) {
  const rule = HAND_RULES[row.courier]
  const [value, setValue] = useState('')
  const [carrier, setCarrier] = useState<string>(rule.carrier)
  const [busy, setBusy] = useState(false)
  const [result, setResult] = useState<Result | null>(null)
  const check = checkNumber(row.courier, value, used, [row.orderName, ...row.travelsWith, ...row.waiting])
  const send = (work: () => Promise<{ ok: boolean; message: string; lines: { orderName: string; say: string; sent?: boolean; outcome?: string }[] }>, how: string) => {
    setBusy(true); setResult(null)
    work().then(answer => {
      setResult({ ok: answer.ok, message: answer.message, lines: answer.lines.map(line => ({ orderName: line.orderName, say: line.say, ok: line.sent ?? (line.outcome === 'fulfilled' || line.outcome === 'already') })) })
      if (answer.ok) onDone({ orderName: row.orderName, how, at: time() })
    }).catch(() => setResult({ ok: false, message: 'Loupe could not be reached, so nothing was sent. Check the network, then try again.', lines: [] }))
      .finally(() => setBusy(false))
  }
  const fulfil = () => send(() => fulfilTypedAction({ orderId: row.orderId, number: check.number, travelsWith: row.travelsWith, ...(rule.pick ? { carrier } : {}) }), `${rule.pick ? carrier : rule.name} · ${check.number}`)
  const byHand = () => send(() => fulfilByHandAction(row.orderId, row.travelsWith), 'given by hand')
  const many = row.travelsWith.length

  if (!row.inProgress) return <p className="px-4 pb-4 text-[15px] font-semibold text-[#76520f]">{row.orderName} is not In progress in Shopify. Retry its In progress mark on Print slips, or ask the owner; then fulfil it here.</p>
  return <div className="grid gap-2.5 px-4 pb-4">
    {boxLines(row).length > 0 && <ul className="grid gap-1 text-[14px] text-ink-soft">{boxLines(row).map(line => <li key={line}>{line}</li>)}</ul>}
    {rule.pick && <label className="grid gap-1 text-[14px] font-semibold">Courier
      <select value={carrier} onChange={event => setCarrier(event.target.value)} className={`min-h-12 rounded-pill bg-chip px-4 text-[16px] ${ink}`}>{CARRIERS.map(name => <option key={name}>{name}</option>)}</select></label>}
    <label htmlFor={`hand-${row.orderId}`} className="text-[14px] font-semibold">Number for {row.orderName}</label>
    <input id={`hand-${row.orderId}`} autoFocus value={value} onChange={event => setValue(event.target.value)} onKeyDown={event => { if (event.key === 'Enter') event.preventDefault() }}
      placeholder={`${rule.name} number`} maxLength={40} autoComplete="off" autoCapitalize="characters" spellCheck={false} inputMode={rule.digits ? 'numeric' : 'text'} enterKeyHint="done" aria-describedby={`hint-${row.orderId}`}
      className="min-h-[52px] rounded-pill bg-chip px-[18px] font-mono text-[18px] font-semibold uppercase tracking-[.03em] focus:outline-[3px] focus:outline-ink" />
    <p id={`hint-${row.orderId}`} aria-live="polite" className={`text-[14px] font-semibold ${TONE[check.tone]}`}>{check.say}</p>
    <button type="button" disabled={!check.go || busy} onClick={fulfil} className={`min-h-[52px] rounded-pill bg-ink px-5 text-[16px] font-semibold text-white ${ink}`}>{busy ? 'Sending…' : many ? `Fulfil ${row.orderName} and ${many} more` : `Fulfil ${row.orderName}`}</button>
    {row.byHand && <button type="button" disabled={busy} onClick={byHand} className={`min-h-11 justify-self-start rounded-pill bg-chip px-4 text-[14px] font-semibold ${ink}`}>Given by hand, no number</button>}
    {result && <div role="status" className={`rounded-panel p-3 text-[15px] ${result.ok ? 'bg-[#e3f1e8] text-[#25613f]' : 'bg-[#f5ead2] text-[#76520f]'}`}>
      <p className="font-semibold">{result.message}</p>
      {result.lines.map(line => <p key={line.orderName} className="mt-1">{line.ok ? '✓' : '!'} {line.orderName}: {line.say}</p>)}
    </div>}
  </div>
}

export function HandList({ shown, list, onCount }: { shown: boolean; list: React.ReactNode; onCount: (count: number) => void }) {
  const { data, error, loading, reload } = useView<HandData>('part=hand', shown, true)
  const [open, setOpen] = useState<string | null>(null)
  const [done, setDone] = useState<Done[]>([])
  // R6.4: the previous day's parcels and older; today's join tomorrow.
  const due = (data?.rows ?? []).filter(row => row.ageDays >= 1), today = (data?.rows.length ?? 0) - due.length
  useEffect(() => { if (data) onCount(due.length) }, [data, due.length, onCount])
  const finished = (item: Done) => { setDone(current => [item, ...current]); setOpen(null); reload() }

  return <div className="mt-4 grid gap-4 min-[860px]:grid-cols-[minmax(0,1fr)_300px] min-[860px]:items-start">
    <div className="grid gap-4">
      <div><h2 className="text-[22px] font-semibold">Hand list</h2>
        <p className="mt-1 max-w-[60ch] text-[15px] text-ink-soft">Parcels that left without a Loupe number, yesterday and older. Type the number from the courier receipt, then fulfil.</p></div>
      {error && <p role="alert" className="rounded-panel bg-[#f5ead2] p-3 text-[15px] text-[#76520f]">{error} <button type="button" onClick={reload} className="underline">Try again</button></p>}
      {!data && !error && <p className="text-[15px] text-ink-soft">{loading ? 'Reading the hand list…' : ''}</p>}
      {data?.stopped?.map(line => <p key={line} className="rounded-panel bg-[#f5ead2] p-3 text-[15px] text-[#76520f]">{line}</p>)}
      {data && !data.stopped?.length && due.length === 0 && <p className="rounded-card bg-surface p-6 text-center text-[15px] text-ink-soft">All done. Nothing waits for a number.</p>}
      {COURIERS.map(courier => [courier, due.filter(row => row.courier === courier)] as const).filter(([, rows]) => rows.length).map(([courier, rows]) =>
        <section key={courier} aria-label={HAND_RULES[courier].name} className="grid gap-2">
          <h3 className="flex items-center gap-2 text-[16px] font-semibold"><Mark courier={courier} />{HAND_RULES[courier].name}<span className="text-[14px] font-normal text-ink-soft">{rows.length} {rows.length === 1 ? 'parcel' : 'parcels'}</span></h3>
          {rows.map(row => { const isOpen = open === row.orderId
            return <div key={row.orderId} className={`rounded-card bg-surface ${isOpen ? 'border-2 border-ink' : ''}`}>
              <button type="button" aria-expanded={isOpen} onClick={() => setOpen(isOpen ? null : row.orderId)} className={`flex w-full items-center gap-3 rounded-card px-4 py-3 text-left ${ink}`}>
                <Mark courier={row.courier} />
                <span className="min-w-0 flex-1"><span className="block text-[17px] font-semibold">{row.orderName}</span>
                  {row.travelsWith.length > 0 && <span className="block text-[14px] text-ink-soft">with {row.travelsWith.join(', ')}</span>}</span>
                <Age days={row.ageDays} />
              </button>
              {isOpen && <Row row={row} used={data!.used} onDone={finished} />}
            </div> })}
        </section>)}
      {data && today > 0 && <p className="text-[14px] text-ink-soft">{today} {today === 1 ? 'parcel' : 'parcels'} of today join this list tomorrow.</p>}
    </div>
    <aside aria-label="Done today" className="rounded-card bg-surface p-4">
      <h3 className="text-[16px] font-semibold">Done today <span className="font-normal text-ink-soft">{done.length}</span></h3>
      {done.length === 0 ? <p className="mt-2 text-[14px] text-ink-soft">Orders fulfilled here show up here.</p>
        : <ul className="mt-2 grid gap-2">{done.map(item => <li key={`${item.orderName}-${item.at}`} className="text-[14px]"><b>{item.orderName}</b> <span className="text-ink-soft">{item.how} · {item.at}</span></li>)}</ul>}
    </aside>
    <details className="rounded-card bg-surface p-4 min-[860px]:col-span-2 min-[860px]:p-6"><summary className="cursor-pointer text-[15px] font-semibold">All In progress orders</summary>{list}</details>
  </div>
}
