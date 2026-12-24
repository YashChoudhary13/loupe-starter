'use client'

import { useEffect, useMemo, useState, type FormEvent } from 'react'
import { useRouter } from 'next/navigation'
import { useHoldListPrint } from '@/components/hold-list/useHoldListPrint'
import { answerStillHereAction, printWithRollStickerAction, retryPageAction, retryProgressAction } from '@/app/(shell)/dispatch/print/actions'
import { TOP_LINE, type PageKind } from '@/lib/flow/types'
import { AGENT_PRINTS, AUTO_EVERY_MS } from '@/lib/slips/auto'
import { fmtWhen } from '@/lib/slips/plan'
import { AT_PRINTER, type Mark } from '@/lib/slips/types'
import { autoWork, CHECK_JOB, CHECK_PATH, HOLD_LIST_JOB, PRINTED_NOT_RECORDED, printer, reprintJob, type Stage } from './printer'

export interface PreviewRow { id: string; number: number; name: string; mark: Mark; detail: string; flags: string[]; how: string[]; customer: string; phone: string; city: string; units: number; status: string }
/** `paper` (D212, paper watch on only): on paper, only sent to the printer, or closed; `atPrinter`: a job of it may still be
 * on its way, so Reprint is off. */
export interface PrintBatch { id: string; printedBy: string; printedAt: string; count: number; fromNumber: number | null; first: number | null; last: number | null; baseline: number; failed: { name: string; error: string }[]; paper?: string; atPrinter?: boolean }
/** Auto print (?auto): whether the server's clock is before the dispatch cutoff, and when it read the orders. `agent` (D239):
 * the office print agent prints, this page nothing by itself. */
export interface AutoPrint { due: boolean; readAt: string; agent?: boolean }
/** A page that did not print (D192): red (its booking or courier check failed, tried again by itself), a question (R3.6),
 * or stuck in a print that stopped. `stopped`: red for 2 days, so it waits for Retry. */
/** `code`: the page's red code; `PROOF_…` (D215) is a release waiting for the courier's status. */
export interface WaitingPage { id: string; name: string; kind: PageKind; state: 'red' | 'question' | 'working'; red: 'account' | 'check' | 'answer_lost' | 'wait' | null; code?: string | null; reason: string; since: string | null; older: number | null; stopped: boolean }
/** Point 37: a batch made more than two minutes ago that the page never acknowledged handing to the browser's print. */
/** D212, paper watch on only: `paper`, what the printer said of a batch handed to the print (null: never handed); `auto`,
 * whether the office PC's page may print it again by itself; `agent` (D239), the office print agent has it: Print now takes it
 * back first, and the server refuses once it is at the printer. */
export interface UnackedBatch { agent?: boolean; id: string; count: number; printedAt: string; first: number | null; last: number | null; paper?: { state: string; note: string } | null; auto?: boolean }
export interface PrintScreenProps {
  buffer?: { minutes: number; numbers: number[] }
  rows: PreviewRow[]; leftOut: string[]; unprinted: number; truncated: boolean; oldest: number | null; batches: PrintBatch[]; error?: string; auto?: AutoPrint | null
  waiting?: WaitingPage[]; due?: number; needAddress?: string[]; pairs?: string[][]; admin?: boolean; unacked?: UnackedBatch[]
  /** The office PC's copy of the day's hold list is due on this read (D197): `useHoldListPrint` prints it once. */
  holdDue?: boolean
  /** D215, AUTO_FULFIL on: a courier's last check before its pickup is due on this read (a line on it, its PC copy not out). */
  checkDue?: boolean
  /** D212: batches not on paper beyond the ones listed (the list shows the 10 oldest). */
  unackedMore?: number
}

const pill = 'rounded-pill px-4 py-2 text-[13px] focus-visible:outline-2 focus-visible:outline-offset-2 disabled:opacity-40'
const MARK_CLASS: Record<Mark, string> = { PACK: 'text-ink', HOLD: 'text-amber', CLUB: 'text-ink', 'CLUB + HOLD': 'text-amber' }
const count = (rows: PreviewRow[], mark: Mark) => rows.filter(row => row.mark === mark).length
const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`

/** D212: kiosk Chrome names the Windows print job after the top page's title, so while a batch prints the title is
 * `Qimati slips <batch id>` and the office PC's watcher can say which batch came out. The page's own title comes back 3 s
 * after the print returns; a print started meanwhile keeps the page's own title to come back to. */
export const TITLE_BACK_MS = 3_000
let titleBack: { title: string; cancel: () => void } | null = null
/** A print with no job name prints under the page's own title, even within 3 s of a batch's print. */
function pageTitle(): null {
  if (titleBack) { titleBack.cancel(); document.title = titleBack.title; titleBack = null }
  return null
}
function nameJob(name: string): () => void {
  titleBack?.cancel()
  const title = titleBack?.title ?? document.title
  document.title = name
  return () => {
    const id = setTimeout(() => { document.title = title; titleBack = null }, TITLE_BACK_MS)
    titleBack = { title, cancel: () => clearTimeout(id) }
  }
}

/** Opens the browser's print dialog on a slip document from a hidden frame, so it appears over this page and nothing leaves
 * it (D152, the D139 pattern). The frame's load waits for every product photo; after 15 s the dialog opens anyway, since a
 * stalled photo once held a print (2026-10-07). `handed` runs just before the print is called (point 37); a frame another
 * print replaced meanwhile has no window, so it is neither printed nor acknowledged, and its batch shows as not on paper.
 * `jobName` (D212): the top page's title while it prints, put back on every path. */
export function printDocument(html: string, handed?: () => void, jobName?: string): Promise<void> {
  return new Promise(resolve => {
    document.getElementById('slip-print-frame')?.remove()
    const frame = document.createElement('iframe')
    frame.id = 'slip-print-frame'
    frame.title = 'Packing slips'
    frame.setAttribute('aria-hidden', 'true')
    frame.style.cssText = 'position:fixed;right:0;bottom:0;width:0;height:0;border:0'
    let done = false
    const go = () => {
      if (done) return
      done = true
      const win = frame.isConnected ? frame.contentWindow : null
      if (win) {
        win.focus(); handed?.()
        const back = jobName ? nameJob(jobName) : pageTitle()
        try { win.print() } finally { back?.() }
      }
      resolve()
    }
    frame.onload = go
    setTimeout(go, 15_000)
    frame.srcdoc = html
    document.body.append(frame)
  })
}

/** D212, "Paper came out": a person holds the slips of a batch the printer has not confirmed. */
export async function paperCameOut(batchId: string): Promise<{ ok: boolean; message: string }> {
  const response = await fetch(`/api/slips/${batchId}/paper`, { method: 'POST', credentials: 'same-origin' })
  return { ok: response.ok, message: (await response.text()) || (response.ok ? 'Recorded as on paper.' : 'Not recorded. Try again.') }
}

const KIND_NAME = (kind: PageKind) => (kind === 'slip' ? 'First slip' : TOP_LINE[kind])
const RED_WORD: Record<NonNullable<WaitingPage['red']>, string> = { account: 'Courier not booking', check: 'No courier yet', answer_lost: 'Answer lost', wait: 'Waits for its parcel' }

export function PrintScreen({ rows, leftOut, unprinted, truncated, oldest, batches, error, auto = null, buffer, waiting = [], due = 0, needAddress = [], pairs = [], admin = false, unacked = [], holdDue = false, checkDue = false, unackedMore = 0 }: PrintScreenProps) {
  const router = useRouter()
  const [from, setFrom] = useState('')
  const [one, setOne] = useState('')
  const [single, setSingle] = useState('')
  const [messages, setMessages] = useState<Record<string, string>>({})
  const [busy, setBusy] = useState<string | null>(null)
  const [stage, setStage] = useState<Stage>('idle')
  const [note, setNote] = useState<string | null>(null)
  const [left, setLeft] = useState(0)
  const [unrecorded, setUnrecorded] = useState<string[]>([])
  const fromNumber = Number(from.replace(/\D/g, '')) || null
  const printing = fromNumber ? rows.filter(row => row.number >= fromNumber) : rows
  const baseline = fromNumber ? rows.length - printing.length : 0
  const toPack = printing.filter(row => row.mark === 'PACK' || row.mark === 'CLUB').reduce((sum, row) => sum + row.units, 0)
  // The page's printing (printer.ts): one print at a time across every caller (the buttons, the office PC's read, the hold
  // list), each document acknowledged as it is handed to the print (point 37), posted again while pages are left (point 36).
  const office = !!auto // D212: only the office PC's own page is in front of the watched printer
  const run = useMemo(() => printer({ fetch: (path, init) => fetch(path, init), printDocument, stage: setStage, note: setNote, left: setLeft, unrecorded: setUnrecorded, refresh: () => router.refresh(), sleep: ms => new Promise(resolve => setTimeout(resolve, ms)), office }), [router, office])
  const printFrom = run.printFrom, printBatch = run.printBatch
  // The hold list after 4:30 pm, a courier's check before it (never both on one read): one hook, the paper named by its route.
  useHoldListPrint(holdDue || checkDue, auto?.readAt, stage !== 'idle', (path, init) => printFrom(path, init, path === CHECK_PATH ? CHECK_JOB : HOLD_LIST_JOB), holdDue ? undefined : CHECK_PATH)
  const printAll = () => run.printAll(from)
  const print = (event: FormEvent<HTMLFormElement>) => { event.preventDefault(); return printAll() }
  /** One button on a waiting page: the server action, its answer shown on the row, the list read again. */
  const act = (id: string, run: () => Promise<{ ok: boolean; message: string }>) => {
    setBusy(id)
    run().then(state => { setMessages(current => ({ ...current, [id]: state.message })); if (state.ok) router.refresh() })
      .catch(() => setMessages(current => ({ ...current, [id]: 'Loupe could not be reached. Try again.' })))
      .finally(() => setBusy(null))
  }
  /** Auto print: re-read the open orders on a timer, and print whatever the latest read lists while it is before the
   * dispatch cutoff. Each server refresh hands over a new rows array, so the second effect runs once per read, never
   * when a print merely finishes; a failed print is tried again on the next read. */
  useEffect(() => {
    if (!auto) return
    const timer = setInterval(() => router.refresh(), AUTO_EVERY_MS)
    return () => clearInterval(timer)
  }, [auto, router])
  useEffect(() => {
    // A batch never acknowledged prints again first, at any hour (point 37); then, before the cutoff, new orders or pages
    // due (a released hold, a changed address, a red page whose next try has come).
    void run.read(autoWork({ auto, error, truncated, rows: rows.length - (buffer?.numbers.length ?? 0), due, unacked }), from)
  }, [rows]) // eslint-disable-line react-hooks/exhaustive-deps -- once per server read, see above
  const retry = (batchId: string) => {
    setBusy(batchId)
    retryProgressAction(batchId)
      .then(state => { setMessages(current => ({ ...current, [batchId]: state.message })); if (state.ok) router.refresh() })
      .catch(() => setMessages(current => ({ ...current, [batchId]: 'Loupe could not be reached. Try again.' })))
      .finally(() => setBusy(null))
  }

  return <section className="h-full overflow-auto px-3 py-4 md:px-8 md:py-6">
    <h1 className="text-[26px] font-medium tracking-[-0.025em]">Print slips</h1>
    <p className="mt-2 max-w-2xl text-[13px] text-ink-soft">Every open paid order without a slip yet, marked PACK, HOLD, CLUB or CLUB + HOLD by the packing-list rules. Print opens the browser&apos;s print dialog here with one slip per order, records them, and marks the PACK and CLUB orders In progress in Shopify. Click again later and only new orders print.</p>
    {auto?.agent && <p role="status" className="mt-4 rounded-panel bg-white p-4 text-[13px]">{AGENT_PRINTS}</p>}
    {auto && !auto.agent && <p role="status" className="mt-4 rounded-panel bg-white p-4 text-[13px]">Auto print on: this page re-reads the orders every {AUTO_EVERY_MS / 60_000} minutes and prints new slips here until 4:30 PM IST. Last read {auto.readAt} IST{auto.due ? '' : ', paused until tomorrow morning'}.</p>}
    {buffer && <p role="status" className="mt-2 text-[13px]">{plural(buffer.numbers.length, 'order')} {buffer.numbers.length === 1 ? 'is' : 'are'} waiting for auto print ({buffer.minutes}-minute delay) — {buffer.numbers.join(', ')}.</p>}
    {note && <p role="status" className="mt-4 rounded-panel bg-white p-4 text-[13px]">{note}</p>}
    {left > 0 && <p role="status" className="mt-4 rounded-panel bg-white p-4 text-[13px]">{plural(left, 'page')} left; printing them now.</p>}
    {unacked.length > 0 && <section aria-labelledby="unacked-title" className="mt-4 rounded-panel bg-white p-4 text-[13px] text-amber">
      <h2 id="unacked-title" className="font-medium">Not on paper</h2>
      <ul className="mt-2 grid gap-2">{unacked.map(batch => <li key={batch.id} className="flex flex-wrap items-center justify-between gap-2">
        <span>{plural(batch.count, 'slip')}{batch.first !== null && ` · Qimati${batch.first}${batch.last !== batch.first ? ` to Qimati${batch.last}` : ''}`} · made {fmtWhen(batch.printedAt)} IST, {unrecorded.includes(batch.id) ? <b>{PRINTED_NOT_RECORDED}</b> : batch.paper ? batch.paper.note : 'never handed to the printer'}</span>
        <span className="flex flex-wrap gap-2">
          {batch.paper && <button type="button" className={`${pill} bg-chip text-ink`} disabled={busy === batch.id} onClick={() => act(batch.id, () => paperCameOut(batch.id))}>Paper came out</button>}
          <button type="button" className={`${pill} bg-ink text-white`} disabled={stage !== 'idle' || (AT_PRINTER.has(batch.paper?.state ?? '') && !(batch.agent && batch.paper?.state === 'waiting'))} onClick={() => printBatch(batch.id)}>Print now</button>
        </span>
        {messages[batch.id] && <p role="status" className="w-full text-ink">{messages[batch.id]}</p>}
      </li>)}</ul>
      {unackedMore > 0 && <p className="mt-2">And {unackedMore} more {unackedMore === 1 ? 'batch' : 'batches'} not on paper, shown once these are settled.</p>}
    </section>}
    {error && <p role="alert" className="mt-4 rounded-panel bg-white p-4 text-[13px] text-amber">{error}</p>}
    {truncated && <p role="alert" className="mt-4 rounded-panel bg-white p-4 text-[13px] text-amber">Shopify has more open orders than Loupe reads in one go, so this list is incomplete and Print is off. Archive old fulfilled orders in Shopify.</p>}

    {waiting.length > 0 && <section aria-labelledby="waiting-title" className="mt-6 rounded-card bg-surface p-4 md:p-6">
      <h2 id="waiting-title" className="text-[15px] font-medium">Waiting · {plural(waiting.length, 'page')}</h2>
      <p className="mt-1 text-[13px] text-ink-soft">These did not print. A slip prints only once its courier has booked it; red pages are tried again every 5 minutes while the office prints.</p>
      <ul className="mt-3 grid gap-2">{waiting.map(page => <li key={page.id} className="rounded-panel border border-chip bg-white p-3 text-[13px]">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div><span className="font-medium">{page.name}</span><span className="text-ink-soft"> · {KIND_NAME(page.kind)}</span>{page.state === 'red' && page.red && <span className="ml-2 rounded-pill bg-chip px-2 py-0.5 text-[11px] text-amber">{page.code === 'LABEL' ? 'Waits for its label' : page.code?.startsWith('PROOF_') ? 'Waits for the courier' : RED_WORD[page.red]}</span>}{page.since && <span className="text-ink-soft"> · since {fmtWhen(page.since)} IST</span>}</div>
          <div className="flex flex-wrap gap-2">
            {page.state === 'question' ? <>
              <button type="button" className={`${pill} bg-ink text-white`} disabled={busy === page.id} onClick={() => act(page.id, () => answerStillHereAction(page.id, 'here'))}>Still here</button>
              <button type="button" className={`${pill} bg-chip`} disabled={busy === page.id} onClick={() => act(page.id, () => answerStillHereAction(page.id, 'left'))}>It has left</button>
            </> : <>
              <button type="button" className={`${pill} bg-chip`} disabled={busy === page.id} onClick={() => act(page.id, () => retryPageAction(page.id))}>{busy === page.id ? 'Working…' : 'Retry'}</button>
              {admin && <button type="button" className={`${pill} bg-chip`} disabled={busy === page.id} onClick={() => act(page.id, () => printWithRollStickerAction(page.id))}>Print with roll sticker</button>}
            </>}
          </div>
        </div>
        <p className="mt-1">{page.state === 'question' ? `Is Qimati${page.older} still in the office? ${page.name} clubs with it, and Qimati${page.older}'s slip printed more than 3 days ago.` : page.reason}</p>
        {page.stopped && <p className="mt-1 text-amber">Red for 2 days, so Loupe stopped trying. Press Retry once the cause is fixed.</p>}
        {messages[page.id] && <p role="status" className="mt-1">{messages[page.id]}</p>}
      </li>)}</ul>
    </section>}

    {(needAddress.length > 0 || pairs.length > 0) && <section className="mt-6 rounded-card bg-surface p-4 md:p-6 text-[13px]">
      {needAddress.length > 0 && <p><span className="font-medium">Need Address:</span> {needAddress.join(', ')}. Their slips printed without an address; a new slip prints once the address is in Shopify.</p>}
      {pairs.length > 0 && <p className={needAddress.length ? 'mt-2' : ''}><span className="font-medium">Same customer, different address:</span> {pairs.map(pair => pair.join(' + ')).join('; ')}. Loupe does not club these into one parcel; check them yourself.</p>}
    </section>}

    <form method="post" action="/api/slips" onSubmit={event => { event.preventDefault(); void run.printOne(single) }} className="mt-6 rounded-card bg-surface p-4 md:p-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 className="text-[15px] font-medium">Print one order</h2>
        <div className="flex flex-wrap items-center gap-2">
          <label className="flex items-center gap-2 text-[13px] text-ink-soft">Qimati
            <input name="one" inputMode="numeric" value={single} onChange={event => setSingle(event.target.value)} placeholder="Order number" aria-label="One order number to print" className="w-32 rounded-pill bg-chip px-3 py-2 text-[13px] text-ink focus:outline-2 focus:outline-ink" /></label>
          <button type="submit" className={`${pill} bg-ink text-white`} disabled={!single.trim() || stage !== 'idle'}>Print one</button>
        </div>
      </div>
      <p className="mt-2 text-[13px] text-ink-soft">First slip, or a reprint if it already printed. Other orders stay waiting. Linked first slips need Print all.</p>
    </form>

    <form method="post" action="/api/slips" onSubmit={print} className="mt-6 rounded-card bg-surface p-4 md:p-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 className="text-[15px] font-medium">Not printed yet · {plural(rows.length, 'order')}</h2>
        <div className="flex flex-wrap items-center gap-2">
          <label className="flex items-center gap-2 text-[13px] text-ink-soft">Print from Qimati
            <input name="from" inputMode="numeric" value={from} onChange={event => setFrom(event.target.value)} placeholder={oldest ? String(oldest) : ''} aria-label="First order number to print" className="w-24 rounded-pill bg-chip px-3 py-2 text-[13px] text-ink focus:outline-2 focus:outline-ink" /></label>
          <button type="submit" className={`${pill} bg-ink text-white`} disabled={truncated || !!error || (printing.length === 0 && due === 0) || stage !== 'idle'}>{stage === 'preparing' ? 'Preparing…' : stage === 'printing' ? 'Printing…' : `Print ${plural(printing.length, 'slip')}${due ? ` and ${plural(due, 'waiting page')}` : ''}`}</button>
        </div>
      </div>
      <p className="mt-2 text-[13px] text-ink-soft">
        {rows.length ? `PACK ${count(printing, 'PACK')} · CLUB ${count(printing, 'CLUB')} · HOLD ${count(printing, 'HOLD')} · CLUB + HOLD ${count(printing, 'CLUB + HOLD')} · ${toPack.toLocaleString('en-IN')} units to pack` : 'Every open paid order has a slip.'}
        {baseline > 0 && ` · ${plural(baseline, 'older order')} below Qimati${fromNumber} will be recorded as printed before Loupe and never print here.`}
        {unprinted !== rows.length && ` · ${unprinted} unprinted in Shopify`}
      </p>
      {leftOut.length > 0 && <p className="mt-2 text-[13px] text-amber">Left out, payment not received: {leftOut.join(', ')}</p>}
      {rows.length > 0 && <div className="mt-4 overflow-x-auto">
        <table className="w-full text-[13px]">
          <thead><tr className="text-left text-[11px] uppercase tracking-[0.04em] text-ink-soft"><th className="py-2 pr-3">Order</th><th className="py-2 pr-3">Mark</th><th className="py-2 pr-3">Customer</th><th className="py-2 pr-3">Phone</th><th className="py-2 pr-3">City</th><th className="py-2 pr-3 text-right">Units</th><th className="py-2 pr-3">Status</th></tr></thead>
          <tbody>{rows.map(row => {
            const skipped = fromNumber !== null && row.number < fromNumber
            return <tr key={row.id} className={`border-t border-chip align-top ${skipped ? 'opacity-40' : ''}`}>
              <td className="py-2 pr-3 whitespace-nowrap font-medium">{row.name}</td>
              <td className="py-2 pr-3"><b className={MARK_CLASS[row.mark]}>{row.mark}</b>{row.detail && <span className="text-ink-soft"> {row.detail}</span>}{row.flags.map(flag => <span key={flag} className="ml-2 rounded-[4px] bg-chip px-1.5 text-[11px]">{flag}</span>)}{row.how.length > 0 && row.mark !== 'PACK' && <div className="text-[11px] text-ink-soft">same {row.how.join(', ')}</div>}</td>
              <td className="py-2 pr-3">{row.customer}</td><td className="py-2 pr-3 whitespace-nowrap">{row.phone}</td><td className="py-2 pr-3">{row.city}</td><td className="py-2 pr-3 text-right tabular-nums">{row.units}</td><td className="py-2 pr-3 whitespace-nowrap">{row.status}</td>
            </tr>
          })}</tbody>
        </table>
      </div>}
    </form>

    <div className="mt-6 rounded-card bg-surface p-4 md:p-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 className="text-[15px] font-medium">Printed batches</h2>
        <form className="flex items-center gap-2 text-[13px] text-ink-soft" onSubmit={event => { event.preventDefault(); const number = one.replace(/\D/g, ''); if (number) void printFrom(`/api/slips/order/${number}`, undefined, reprintJob(number)) }}>
          <label className="flex items-center gap-2">Reprint one order: Qimati
            <input inputMode="numeric" value={one} onChange={event => setOne(event.target.value)} aria-label="Order number to reprint" className="w-24 rounded-pill bg-chip px-3 py-2 text-[13px] text-ink focus:outline-2 focus:outline-ink" /></label>
          <button type="submit" className={`${pill} bg-chip`} disabled={stage !== 'idle' || !one.replace(/\D/g, '')}>Reprint</button>
        </form>
      </div>
      {batches.length === 0 && <p className="mt-2 text-[13px] text-ink-soft">Nothing printed from Loupe yet.</p>}
      <div className="mt-3 grid gap-3">{batches.map(batch => <div key={batch.id} className="rounded-panel border border-chip bg-white p-3 md:p-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="text-[13px]"><span className="font-medium">{plural(batch.count, 'slip')}</span>{batch.first !== null && <span className="text-ink-soft"> · Qimati{batch.first}{batch.last !== batch.first && ` to Qimati${batch.last}`}</span>}<span className="text-ink-soft"> · {fmtWhen(batch.printedAt)} IST · {batch.printedBy}</span>{batch.paper && <span className={batch.paper === 'on paper' ? 'text-ink-soft' : 'text-amber'}> · {batch.paper}</span>}{batch.baseline > 0 && <span className="text-ink-soft"> · {plural(batch.baseline, 'older order')} recorded as printed before Loupe</span>}</div>
          <div className="flex flex-wrap gap-2">
            {batch.failed.length > 0 && <button type="button" className={`${pill} bg-chip`} disabled={busy === batch.id} onClick={() => retry(batch.id)}>{busy === batch.id ? 'Marking…' : `Retry marking ${plural(batch.failed.length, 'order')}`}</button>}
            {batch.count > 0 && <button type="button" className={`${pill} bg-chip`} disabled={stage !== 'idle' || batch.atPrinter} onClick={() => printFrom(`/api/slips/${batch.id}`)}>Reprint</button>}
          </div>
        </div>
        {batch.failed.length > 0 && <p className="mt-2 text-[13px] text-amber">Not marked In progress in Shopify: {batch.failed.map(item => `${item.name} (${item.error})`).join('; ')}</p>}
        {messages[batch.id] && <p role="status" className="mt-2 text-[13px]">{messages[batch.id]}</p>}
      </div>)}</div>
    </div>
  </section>
}
