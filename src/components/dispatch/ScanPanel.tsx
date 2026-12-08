'use client'

import { memo, useCallback, useEffect, useRef, useState } from 'react'
import { useRouter } from 'next/navigation'
import { CameraScan } from '@/components/qc/CameraScan'
import type { ScanOutcome, ScanTone } from '@/lib/dispatch/scan'
import { awaitingTap, clock, confirmLabel, headingOf, lineShape, lookOf, moreOf, numberLine, serverTime, SHAPE, showsLines, takeOutOf, tally, unsureOf, type Shape } from '@/lib/dispatch/scan-look'
import { SLOW_MS, type ScanRow } from '@/lib/dispatch/scan-rows'
import { primeQcAudio } from '@/lib/qc/sound'
import { CheckingDots, ScanShape } from './ScanShapes'
import { pointerOnly, routeScannerKeys, tabEndsScan } from './scannerKeys'
import { useScanRows } from './useScanRows'

/**
 * Scan to fulfil (D191), the packing table's end of it, in the approved screen draft's look (`fulfilment-ux/notes.md`
 * section 2). Markup only: the behaviour is `useScanRows`, the row states `scan-rows.ts`, the words and shapes
 * `scan-look.ts`. The newest parcel is always the big plate; older ones shrink to rows; a club still waiting for its tap
 * is pinned above the newest plate as a slim bar, so it never scrolls away and never hides the parcel in the hand.
 * Phone below 860 px, desk (two columns) from 860 px, as in the draft.
 */
const PLATE: Record<ScanTone, string> = { green: 'bg-green text-white', amber: 'bg-amber text-[#1d1405]', red: 'bg-[#b3261e] text-white' }
const EDGE: Record<ScanTone, string> = { green: 'border-l-green', amber: 'border-l-amber', red: 'border-l-[#b3261e]' }
/** Coloured text that holds 4.5:1 on the light surfaces (screen draft). */
const TEXT: Record<Shape, string> = { ok: 'text-[#25613f]', look: 'text-[#76520f]', stop: 'text-[#9a1f18]', wait: 'text-ink-soft', dash: 'text-ink-soft' }
const DOT: Record<ScanTone, string> = { green: 'bg-green', amber: 'bg-amber', red: 'bg-[#b3261e]' }
const ink = 'focus-visible:outline-2 focus-visible:outline-offset-2 disabled:opacity-40'
const tool = `min-h-11 min-w-11 rounded-pill bg-white/15 px-3.5 text-[14px] font-semibold text-white backdrop-blur ${ink} focus-visible:outline-white`

function Lines({ outcome }: { outcome: ScanOutcome }) {
  return <ul className="mt-3 rounded-panel bg-white/95 px-3 py-1 text-ink">{outcome.lines.map((line, i) => {
    const shape = lineShape(line, outcome), loud = line.tone === 'red' || line.tone === 'amber'
    return <li key={`${line.orderName}-${i}`} className="flex items-start gap-2.5 border-t border-line py-2.5 first:border-t-0">
      <ScanShape shape={shape} className={`mt-px h-[22px] w-[22px] shrink-0 ${shape === 'ok' ? 'text-green' : TEXT[shape]}`} />
      <div className="min-w-0"><p className="text-[16px] font-bold">{line.orderName}</p><p className={`text-[15px] leading-snug ${loud ? `font-semibold ${TEXT[shape]}` : 'text-ink-soft'}`}>{line.say}</p></div>
    </li>
  })}</ul>
}

function Reads({ row }: { row: ScanRow }) {
  return (row.reads ?? 1) > 1 ? <span className="rounded-pill bg-white/25 px-2 py-0.5 text-[13px] font-bold">read ×{row.reads}</span> : null
}

function Checking({ row, plate }: { row: ScanRow; plate: boolean }) {
  const [slow, setSlow] = useState(false)
  useEffect(() => { const timer = setTimeout(() => setSlow(true), SLOW_MS); return () => clearTimeout(timer) }, [])
  const heading = row.outcome ? headingOf(row.outcome) : 'Order not known yet'
  const say = slow ? 'Still checking. The network is slow. Keep scanning.' : null
  const word = row.outcome ? 'Sending' : 'Checking' // a club after its tap is being sent; a new scan is being checked
  if (!plate) return <li role="status" className="grid grid-cols-[26px_minmax(0,1fr)] items-start gap-x-2.5 gap-y-1 rounded-panel border-l-[5px] border-l-ink-soft bg-surface px-3 py-[11px] min-[860px]:border min-[860px]:border-l-[5px] min-[860px]:border-line min-[860px]:bg-white">
    <CheckingDots className="mt-2 text-ink-soft" />
    <div><span className="text-[13px] font-extrabold uppercase tracking-[.04em] text-ink-soft">{word}</span><span className="ml-1.5 break-all font-mono text-[15px]">{row.code}</span></div>
    {say && <p className="col-start-2 text-[15px] text-ink-soft">{say}</p>}
  </li>
  return <li role="status" className="rounded-card bg-chip px-4 pb-4 pt-3.5 text-ink">
    <div className="flex items-center gap-2.5"><CheckingDots /><span className="text-[26px] font-extrabold uppercase leading-none tracking-[.03em]">{word}</span><Reads row={row} /></div>
    <p className="mt-2.5 text-[25px] font-bold leading-tight tracking-[-.01em]">{heading}</p>
    <p className="mt-0.5 break-all font-mono text-[16px] opacity-90">{row.outcome ? numberLine(row.outcome) : row.code}</p>
    {say && <p className="mt-2.5 text-[18px] font-semibold leading-snug">{say}</p>}
    <div aria-hidden="true" className="mt-3 h-1 overflow-hidden rounded-[2px] bg-ink/10"><i className="block h-full w-2/5 rounded-[2px] bg-ink motion-safe:animate-pulse" /></div>
  </li>
}

/** The newest parcel, or a club opened from its bar: the one loud thing on the screen. */
function Plate({ row, outcome, onConfirm, onDismiss }: { row: ScanRow; outcome: ScanOutcome; onConfirm: () => void; onDismiss: () => void }) {
  const { word, tone } = lookOf(outcome), heading = headingOf(outcome), more = moreOf(outcome), takeOut = takeOutOf(outcome), unsure = unsureOf(outcome)
  const on = tone === 'amber' ? 'focus-visible:outline-ink' : 'focus-visible:outline-white'
  return <li aria-label={`${word}: ${heading}`} className={`rounded-card px-4 pb-4 pt-3.5 ${PLATE[tone]}`}>
    <div className="flex items-center gap-2.5">
      <ScanShape shape={SHAPE[tone]} className="h-8 w-8 shrink-0" />
      <span className="text-[26px] font-extrabold uppercase leading-none tracking-[.03em]">{word}</span><Reads row={row} />
      {row.answeredAt && <span className="ml-auto whitespace-nowrap text-right"><time className="text-[14px] font-semibold opacity-85">{clock(row.answeredAt)}</time>{serverTime(outcome) && <span title="Loupe's time for this answer" className="block text-[12px] font-medium tabular-nums opacity-70">{serverTime(outcome)}</span>}</span>}
    </div>
    <p className="mt-2.5 text-[25px] font-bold leading-tight tracking-[-.01em]">{heading}</p>
    {numberLine(outcome) && <p className="mt-0.5 break-all font-mono text-[16px] opacity-90">{numberLine(outcome)}</p>}
    <p className="mt-2.5 max-w-[34ch] text-[18px] font-semibold leading-snug min-[860px]:max-w-[52ch]">{unsure ?? outcome.say}</p>
    {unsure && <p className="mt-1.5 max-w-[52ch] text-[15px] opacity-95">{outcome.say}</p>}
    {more && <p className="mt-1.5 max-w-[40ch] text-[15px] opacity-95">{more}</p>}
    {takeOut && <p className="mt-2.5 max-w-[34ch] text-[18px] font-bold leading-snug min-[860px]:max-w-[52ch]">{takeOut}</p>}
    {outcome.confirm && <p className="mt-1.5 max-w-[52ch] text-[15px] leading-snug opacity-95">Shopify emails each customer and the WhatsApp bot sends the shipped message. This cannot be taken back.</p>}
    {showsLines(outcome) && <Lines outcome={outcome} />}
    {outcome.confirm && <div className="sticky bottom-0 -mx-4 -mb-4 mt-3 flex flex-col gap-1 rounded-b-card bg-inherit px-4 pb-3.5 pt-2.5">
      {/* A send answers only a tap or a click: a scanner's Enter or Tab can never press it. */}
      <button type="button" onClick={pointerOnly(onConfirm)} className={`min-h-14 w-full rounded-pill bg-ink px-5 text-[17px] font-semibold text-white ${ink} ${on}`}>{confirmLabel(outcome)}</button>
      <button type="button" onClick={onDismiss} className={`min-h-11 self-start px-1.5 text-[15px] font-semibold underline underline-offset-[3px] ${ink} ${on}`}>Not now, set it aside</button>
    </div>}
  </li>
}

/** A club still waiting for its tap, kept in view above the newest plate. */
function WaitingBar({ outcome, onOpen }: { outcome: ScanOutcome; onOpen: () => void }) {
  return <li className="sticky top-0 z-10 flex items-center gap-2.5 rounded-panel border-2 border-amber bg-[#f5ead2] py-2 pl-3 pr-2">
    <ScanShape shape="look" className="h-6 w-6 shrink-0 text-[#76520f]" />
    <div className="min-w-0"><p className="text-[15px] font-bold text-[#1d1405]">Waiting for your tap</p><p className="text-[14px] font-semibold text-[#76520f]">{headingOf(outcome)}</p><p className="break-all font-mono text-[14px] font-semibold text-[#76520f]">{outcome.number}</p></div>
    <button type="button" onClick={onOpen} className={`ml-auto min-h-11 shrink-0 rounded-pill bg-ink px-3.5 text-[14px] font-semibold text-white ${ink}`}>Open</button>
  </li>
}

/** An older parcel: the same word, shape and sentence, smaller, with a coloured edge. */
const Compact = memo(function Compact({ row, outcome }: { row: ScanRow; outcome: ScanOutcome }) {
  const { word, tone } = lookOf(outcome), shape = SHAPE[tone]
  return <li className={`grid grid-cols-[26px_minmax(0,1fr)_auto] items-start gap-x-2.5 gap-y-1 rounded-panel border-l-[5px] bg-surface px-3 py-[11px] min-[860px]:border min-[860px]:border-l-[5px] min-[860px]:border-line min-[860px]:bg-white ${EDGE[tone]}`}>
    <ScanShape shape={shape} className={`mt-px h-6 w-6 ${TEXT[shape]}`} />
    <div className="min-w-0">
      <span className={`text-[13px] font-extrabold uppercase tracking-[.04em] ${TEXT[shape]}`}>{word}</span><span className="ml-1.5 text-[16px] font-semibold">{headingOf(outcome)}</span>
      {(row.reads ?? 1) > 1 && <span className="ml-1.5 text-[13px] font-bold text-ink-soft">read ×{row.reads}</span>}
      {outcome.order && <p className="break-all font-mono text-[13px] text-ink-soft">{outcome.number}</p>}
    </div>
    {row.answeredAt ? <span className="whitespace-nowrap text-right"><time className="text-[13px] font-semibold text-ink-soft">{clock(row.answeredAt)}</time>{serverTime(outcome) && <span title="Loupe's time for this answer" className="block text-[12px] tabular-nums text-ink-soft">{serverTime(outcome)}</span>}</span> : <span />}
    <p className="col-start-2 col-end-4 text-[15px] leading-snug text-ink-soft">{unsureOf(outcome) ?? outcome.say}</p>
  </li>
})

/** `active` false (D196): another Dispatch tab shows. The camera stays open and stops reading, and a scanner's keys are
 * left where they land. */
export function ScanPanel({ active = true, onWake }: { active?: boolean; onWake?: () => void } = {}) {
  const router = useRouter()
  const field = useRef<HTMLInputElement>(null)
  const [value, setValue] = useState('')
  const [camera, setCamera] = useState(false)
  const [cameraError, setCameraError] = useState('')
  const [typing, setTyping] = useState(false)
  const [opened, setOpened] = useState<ReadonlySet<string>>(new Set())
  const cameraOpen = useRef(false)
  const typingRef = useRef(false)
  // The list below follows the scans, but one refresh after the table goes quiet, not one per parcel: a refresh reads
  // every In-progress order from Shopify again.
  const quiet = useRef<ReturnType<typeof setTimeout> | null>(null)
  const refresh = useCallback(() => { if (quiet.current) clearTimeout(quiet.current); quiet.current = setTimeout(() => router.refresh(), 4000) }, [router])
  useEffect(() => () => { if (quiet.current) clearTimeout(quiet.current) }, [])
  const { rows, scan, confirm, dismiss } = useScanRows(refresh)

  /** A handheld scanner types into whatever has focus, so the field takes it back — but not while the camera runs on a
   * phone (its keyboard would cover the viewfinder) unless the packer asked to type. */
  const refocus = useCallback(() => { if (!cameraOpen.current || typingRef.current) field.current?.focus() }, [])
  useEffect(() => { if (active) refocus() }, [refocus, active])
  useEffect(() => { cameraOpen.current = camera; if (camera && !typingRef.current) field.current?.blur(); else refocus() }, [camera, refocus])
  useEffect(() => { typingRef.current = typing; if (typing) field.current?.focus() }, [typing])
  const tap = (action: () => void) => () => { action(); setTimeout(refocus, 0) }
  // A scanner's keys typed while a button has focus land in the scan field, whole; its Enter submits the scan.
  // On another tab a scanner's burst still lands here (never on a focused button there) and brings Scan forward.
  // Read through refs so a tab change mid-burst never re-attaches the listener (and never loses the burst's Enter).
  const shown = useRef({ active, onWake })
  useEffect(() => { shown.current = { active, onWake } }, [active, onWake])
  useEffect(() => routeScannerKeys(document,
    character => { const { active: on, onWake: wake } = shown.current; if (!on) wake?.(); setValue(current => current + character); if (on && field.current?.offsetParent === null) setTyping(true); field.current?.focus() },
    () => field.current?.form?.requestSubmit()), [])

  // The newest parcel is the big plate; a club waiting for its tap stays pinned above it; the rest are rows.
  const [newest, ...older] = rows
  const pinned = older.filter(awaitingTap)
  const rest = older.filter(row => !awaitingTap(row))
  const count = tally(rows)
  const latest = rows.find(row => row.state === 'settled' && row.outcome)?.outcome
  // On a phone the box shows when the camera is not running, or when the packer taps Type; on a desk it always shows.
  const showType = typing || !!cameraError || !camera

  return <div className="mt-6 grid gap-2.5 min-[860px]:grid-cols-[380px_minmax(0,1fr)] min-[860px]:items-start min-[860px]:gap-[18px]">
    <h2 className="sr-only">Scan a parcel</h2>
    <div className="flex flex-col gap-2.5">
      <form className={`${showType ? 'flex' : 'hidden'} gap-2 min-[860px]:flex`} onSubmit={event => { event.preventDefault(); scan(value); setValue('') }}>
        <input ref={field} aria-label="Tracking number" value={value} onChange={event => setValue(event.target.value)} maxLength={64}
          onBlur={event => { if (!event.relatedTarget) setTimeout(refocus, 0) }}
        onKeyDown={event => { if (tabEndsScan(event, value)) { event.preventDefault(); event.currentTarget.form?.requestSubmit() } }}
          placeholder="Scan or type a tracking number" autoComplete="off" autoCapitalize="characters" spellCheck={false} enterKeyHint="go"
          className="min-h-[52px] min-w-0 flex-1 rounded-pill bg-surface px-[18px] font-mono text-[18px] font-semibold uppercase tracking-[.03em] placeholder:font-sans placeholder:text-[16px] placeholder:font-medium placeholder:normal-case placeholder:tracking-normal placeholder:text-ink-soft focus:outline-[3px] focus:outline-ink" />
        <button type="submit" className={`min-h-[52px] rounded-pill bg-ink px-5 text-[16px] font-semibold text-white ${ink}`}>Check</button>
      </form>
      <CameraScan look="finder" onCode={scan} paused={!active} checking={rows.some(row => row.state === 'checking')} onOpenChange={setCamera} onErrorChange={setCameraError} onStart={primeQcAudio}
        tools={<button type="button" aria-pressed={typing} onClick={() => setTyping(open => !open)} className={`${tool} min-[860px]:hidden`}>Type</button>} />
    </div>
    <div className="flex min-w-0 flex-col gap-2.5 min-[860px]:rounded-card min-[860px]:bg-surface min-[860px]:p-4">
      <div aria-label="This phone so far" className="flex gap-1.5 overflow-x-auto [scrollbar-width:none] min-[860px]:gap-5">
        {([['sent', count.sent, 'green'], ['to look at', count.look, 'amber'], ['stopped', count.stopped, 'red']] as const).map(([label, n, tone]) =>
          <span key={label} className="inline-flex min-h-10 shrink-0 items-center gap-[7px] whitespace-nowrap rounded-pill bg-surface px-3.5 text-[14px] text-ink-soft min-[860px]:min-h-0 min-[860px]:px-0">
            <span aria-hidden="true" className={`h-2 w-2 rounded-full ${DOT[tone]}`} /><b className="text-[16px] font-semibold tabular-nums text-ink">{n}</b>{label}</span>)}
      </div>
      {latest && <p className="sr-only" aria-live="assertive">{lookOf(latest).word}. {headingOf(latest)}. {unsureOf(latest) ?? latest.say}</p>}
      {rows.length === 0
        ? <p className="px-2 py-6 text-center text-[15px] text-ink-soft">Nothing scanned yet. Scan the tracking barcode on a slip; each parcel shows here, newest first.</p>
        : <ol aria-label="Scanned parcels, newest first" className="flex flex-col gap-2 min-[860px]:max-h-[70vh] min-[860px]:overflow-auto">
          {pinned.map(row => (row.state === 'checking' || opened.has(row.id)) ? (row.state === 'checking' ? <Checking key={row.id} row={row} plate /> : <Plate key={row.id} row={row} outcome={row.outcome!} onConfirm={tap(() => confirm(row.id))} onDismiss={tap(() => dismiss(row.id))} />)
            : <WaitingBar key={row.id} outcome={row.outcome!} onOpen={tap(() => setOpened(current => new Set(current).add(row.id)))} />)}
          {newest && (newest.state === 'checking' || !newest.outcome ? <Checking key={newest.id} row={newest} plate />
            : <Plate key={newest.id} row={newest} outcome={newest.outcome} onConfirm={tap(() => confirm(newest.id))} onDismiss={tap(() => dismiss(newest.id))} />)}
          {rest.map(row => row.state === 'checking' || !row.outcome ? <Checking key={row.id} row={row} plate={false} /> : <Compact key={row.id} row={row} outcome={row.outcome} />)}
        </ol>}
    </div>
  </div>
}
