'use client'

import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react'
import type { ClubView, QcCommand, QcLine, QcView } from '@/lib/qc/types'
import { inBox } from '@/lib/qc/club-bring'
import { summarizeQc } from '@/lib/qc/summary'
import { playQcTone, vibrateQc, type QcTone } from '@/lib/qc/sound'
import { CameraScan } from './CameraScan'
import { orderScan, orderScanHref } from '@/lib/qc/order-scan'
import { button, cancelledRefusal, feedbackFor, ConfirmAction, HoldPanel, HoldPill, holdState, type Feedback } from './QcScreen'

/**
 * Club QC (D168): the same customer's open orders on one screen with one scan field. Each order keeps its own
 * checklist; a scan goes to /api/qc/club/<order> and the server counts it in the oldest order that still needs the
 * piece. An order that already passed is shown ticked and is not scanned again. Each unfinished order has its own
 * Recount / undo (owner, 30 Nov 2026); an order that passed or changed is still recounted on the single-order screen.
 */
const day = (value: string) => new Date(value).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', timeZone: 'Asia/Kolkata' })
const path = (gid: string) => gid.split('/').pop()!
interface Pending { url: string; command: QcCommand }
const num = (name: string) => Number(name.replace(/\D/g, '') || 0)

/**
 * The club after a refresh (D201). The server's club read drops an order that was cancelled, refunded or left unpaid, so
 * without this the order would vanish from the screen with its pieces still in the box. Every order the screen showed
 * stays: one missing from `fresh` (null when the club has ended) is shown from its own read, `alone`, and listed in `left`.
 */
export function mergeClub(had: ClubView, fresh: ClubView | null, alone: readonly QcView[]): ClubView {
  const kept = fresh?.members ?? []
  const gone = had.members.filter(member => !kept.some(item => item.order.id === member.order.id))
  const members = [...kept, ...gone.map(member => alone.find(view => view.order.id === member.order.id) ?? member)].sort((a, b) => num(a.order.name) - num(b.order.name))
  return { ...(fresh ?? had), members, left: gone.map(member => member.order.id) }
}

/** One GET as the screen needs it; injected so the refresh can be proven without a browser. */
export type ClubGet = (url: string) => Promise<{ ok: boolean; status: number; body: unknown }>
const browserGet: ClubGet = async url => { const response = await fetch(url, { cache: 'no-store' }); return { ok: response.ok, status: response.status, body: await response.json() } }

/**
 * What a refresh shows (D201). 409 means the order the screen was opened from is no longer clubbed: it may be the one that
 * left while the others still form a club, so the club is asked again through the oldest remaining order before it is
 * taken as ended. Every order that is then missing is read alone and kept on screen (`mergeClub`).
 */
export async function readClub(had: ClubView, get: ClubGet): Promise<ClubView> {
  let answer = await get(`/api/qc/club/${path(had.anchorId)}`)
  const other = had.members.find(member => member.order.id !== had.anchorId && !had.left?.includes(member.order.id))
  if (answer.status === 409 && other) answer = await get(`/api/qc/club/${path(other.order.id)}`)
  if (!answer.ok && answer.status !== 409) throw new Error((answer.body as { error?: string } | null)?.error || 'Could not refresh the club.')
  const fresh = answer.ok ? answer.body as ClubView : null
  const gone = had.members.filter(member => !fresh?.members.some(item => item.order.id === member.order.id))
  // A failed single read keeps the old view; the panel then says to open it alone, never that it is clear.
  const alone = await Promise.all(gone.map(member => get(`/api/qc/${path(member.order.id)}`).then(read => read.ok ? read.body as QcView : member, () => member)))
  return mergeClub(had, fresh, alone)
}

/**
 * The club screen's one lane (D201): a scan, a button action or Confirm, and a club refresh never overlap, so a refresh is
 * never thrown away for a scan. A code that arrives while the lane is busy waits, in order, and is sent once; a refresh
 * asked while the lane is busy runs as soon as it is free, before the waiting codes; the waiting codes run after it, also
 * when it failed. A scan that ended without an answer holds the waiting codes until a retry is answered (one saved
 * request at a time). Pure: the screen gives it the three doors and draws `busy` and `waiting`.
 */
export const LANE_FULL = '20 codes are waiting. Wait for them, then scan this piece again.'
export function clubLane(io: { scan: (code: string) => Promise<boolean>; refresh: () => Promise<void>; changed: (busy: boolean, waiting: number) => void }) {
  const waiting: string[] = []
  let busy = false, refreshDue = false, held = false
  const run = (work: () => Promise<boolean | void>, then: (answered: boolean | void) => void = () => {}) => {
    busy = true; io.changed(true, waiting.length)
    void work().then(then, () => {}).finally(() => { busy = false; io.changed(false, waiting.length); next() })
  }
  function next() {
    if (busy) return
    if (refreshDue) { refreshDue = false; run(io.refresh); return }
    const code = held ? undefined : waiting.shift()
    if (code !== undefined) run(() => io.scan(code), answered => { if (answered === false) held = true })
  }
  return {
    /** Null when taken. Refused only when 20 codes already wait; the screen says so and empties the field, so the gun's next
     * code cannot glue onto this one (review-k). */
    code(code: string): string | null { if (waiting.length >= 20) return LANE_FULL; waiting.push(code); io.changed(busy, waiting.length); next(); return null },
    refresh() { refreshDue = true; next() },
    /** A button, Confirm or a retry: refused while the lane is busy (the buttons are disabled then). An answer lifts a hold. */
    action(work: () => Promise<boolean>): boolean { if (busy) return false; run(work, answered => { if (answered) held = false }); return true },
    /** A request saved without an answer (restored after a reload) holds the codes until its retry is answered. */
    hold() { held = true },
    get busy() { return busy },
    get waiting() { return waiting.length },
  }
}

const SEVERITY = { cancelled: 3, held: 2, clear: 0 } as const
const severity = (view: QcView) => view.order.hold ? SEVERITY[view.order.hold.state] : 1 // not checked: worse than clear
/**
 * A scan or Confirm answer as it meets the screen (D201, lead's rule): its checklist is the latest, but it may only make the
 * member's hold state worse (clear, not checked, held, cancelled), never better. A scan can be answered from the server's
 * snapshot of up to 15 seconds (D133), taken before a cancel the screen already shows; only a club read, which always
 * reads Shopify fresh, makes a member better, so a lifted hold shows at the next club read.
 */
export function answerMember(have: QcView, answer: QcView): QcView {
  return severity(have) > severity(answer) ? { ...answer, order: have.order } : answer
}

/** What Confirm says when every order passed. */
export const CLUB_PASSED = 'QC passed for the whole club.'
/**
 * Whether a club read still holds the club's pass as Confirm said it (D201): no order left the club, none got a worse hold
 * (held, not checked, cancelled), and every order still in it is still passed. When it does not, the screen drops the
 * "QC passed" line, so the only verdict on screen is the current one (a red take-out box, a hold).
 */
export function passStillHolds(before: ClubView, after: ClubView): boolean {
  if ((after.left ?? []).some(id => !(before.left ?? []).includes(id))) return false
  return after.members.filter(member => !after.left?.includes(member.order.id)).every(member => {
    const was = before.members.find(item => item.order.id === member.order.id)
    return member.session.status === 'passed' && (!was || severity(member) <= severity(was))
  })
}

/**
 * Green (or the red take-out box) only on a club read that started after the last Confirm answer landed (D201): Confirm
 * passes one order on a fresh read of that order alone; whether the others were cancelled meanwhile is known only from the
 * club read that follows. `confirms` counts Confirm answers; `readAfter` is that count when the latest landed read began.
 */
export interface PackChecks { confirms: number; readAfter: number }
export const afterConfirm = (checks: PackChecks): PackChecks => ({ ...checks, confirms: checks.confirms + 1 })
export const afterRead = (checks: PackChecks, startedAt: number): PackChecks => ({ ...checks, readAfter: Math.max(checks.readAfter, startedAt) })
export const readyToPack = (checks: PackChecks) => checks.readAfter >= checks.confirms

export { inBox }
const takeOut = (view: QcView) => { const n = inBox(view); return n ? `Take its ${n} checked piece${n === 1 ? '' : 's'} out of the parcel.` : 'None of its pieces were checked in. Keep them out of the parcel.' }

/** An order that left the club (D201): its pieces stay out of this parcel; its own state is said when its read knows it. */
function LeftPanel({ view }: { view: QcView }) {
  const said = holdState(view.order.hold, false)
  const note = `It left this club. ${takeOut(view)}`
  if (said === 'held' || said === 'cancelled') return <HoldPanel hold={view.order.hold} readFailed={false} order={view.order.name} note={note} />
  return <div role="alert" className="mt-2 rounded-card bg-amber p-4 text-black" data-qc-hold="left">
    <p className="text-[15px] font-semibold uppercase tracking-wide">Not in this club now · {view.order.name}</p>
    <p className="mt-1 text-[26px] font-semibold leading-tight">Open it alone.</p>
    <p className="mt-2 text-[16px] font-semibold leading-snug">{note}</p>
  </div>
}

function state(view: QcView) {
  const stale = view.session.status === 'stale'
  const passed = view.session.status === 'passed'
  const lines = stale ? view.order.lines : view.session.snapshot.lines
  const wrap = summarizeQc(view.session, view.events, view.shortages)
  const required = lines.reduce((sum, line) => sum + line.required, 0)
  const checked = stale ? 0 : lines.reduce((sum, line) => sum + (view.session.counts[line.id] ?? 0), 0)
  const short = stale ? 0 : view.shortages.reduce((sum, item) => sum + item.quantity, 0)
  return { view, stale, passed, lines, wrap, required, checked, short, open: !stale && !passed && !view.order.blockedReason }
}

export function ClubQcScreen({ initialClub }: { initialClub: ClubView }) {
  const router = useRouter()
  const [club, setClub] = useState(initialClub)
  const [code, setCode] = useState('')
  const [busy, setBusy] = useState(false)
  const [pending, setPending] = useState<Pending | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [cameraError, setCameraError] = useState('')
  const [notice, setNotice] = useState<string | null>(null)
  const [feedback, setFeedback] = useState<(Feedback & { order: string }) | null>(null)
  const [verified, setVerified] = useState(false)
  // The last club read failed: an order that read clear is shown as not checked until a read succeeds (D201).
  const [readFailed, setReadFailed] = useState(false)
  const input = useRef<HTMLInputElement>(null)
  const [queued, setQueued] = useState(0)
  const cameraOpen = useRef(false)
  const cameraOpenChanged = useCallback((open: boolean) => { cameraOpen.current = open }, [])
  const anchor = path(club.anchorId)
  // Keyed by the order the screen opened from: the club's anchor can move to another order when that one leaves (readClub).
  const pendingKey = `loupe.qc.pending.club.${club.operatorId}.${initialClub.anchorId}`
  const signal = (tone: QcTone) => { void playQcTone(tone); vibrateQc(tone) }
  // `latest` is the club as the lane last left it: a code that waited runs before React draws the refresh that let it go.
  const latest = useRef(club)
  const merge = (view: QcView) => {
    latest.current = { ...latest.current, members: latest.current.members.map(member => member.order.id === view.order.id ? answerMember(member, view) : member) }
    setClub(latest.current)
  }
  const [checks, setChecks] = useState<PackChecks>({ confirms: 0, readAfter: 0 })
  const confirms = useRef(0)

  // The hold and cancel state on screen is never more than about one refresh old however fast the gun fires (D201): the
  // refresh takes its turn in the lane, and the codes that arrive meanwhile wait for it.
  const refresh = useCallback(async () => {
    const startedAt = confirms.current
    try {
      // A club read is always fresh: loadQcView with no command never reuses a snapshot (D133 reuse is for scans only).
      const before = latest.current
      latest.current = await readClub(latest.current, browserGet)
      setClub(latest.current); setVerified(true); setReadFailed(false); setError(null); setChecks(current => afterRead(current, startedAt))
      if (!passStillHolds(before, latest.current)) setNotice(current => current?.startsWith(CLUB_PASSED) ? null : current)
    } catch (cause) {
      setVerified(false); setReadFailed(true); setError(cause instanceof Error ? cause.message : 'Connection interrupted. Refresh before scanning.')
    }
  }, [])
  const lane = useRef<ReturnType<typeof clubLane> | null>(null)
  const scanRef = useRef<(code: string) => Promise<boolean>>(async () => false)
  useEffect(() => { lane.current = clubLane({ scan: code => scanRef.current(code), refresh, changed: (now, waiting) => { setBusy(now); setQueued(waiting) } }) }, [refresh])

  useEffect(() => {
    try {
      const saved = sessionStorage.getItem(pendingKey)
      // eslint-disable-next-line react-hooks/set-state-in-effect -- a browser-only saved request, read after SSR.
      if (saved) { setPending(JSON.parse(saved)); lane.current?.hold(); setNotice('A previous request has no confirmed response. Retry it before scanning another unit.') }
    } catch { sessionStorage.removeItem(pendingKey) }
    lane.current?.refresh()
    input.current?.focus({ preventScroll: true })
    const interval = setInterval(() => { if (document.visibilityState === 'visible') lane.current?.refresh() }, 30000)
    const catchUp = () => { if (document.visibilityState === 'visible') lane.current?.refresh() }
    // A 2D scanner gun types into whatever is focused: pull stray keystrokes back into the code field.
    const capture = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null
      const editable = target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.tagName === 'SELECT' || target.isContentEditable)
      if (!editable && event.key.length === 1 && !event.metaKey && !event.ctrlKey && !event.altKey && !cameraOpen.current) input.current?.focus({ preventScroll: true })
    }
    document.addEventListener('visibilitychange', catchUp)
    window.addEventListener('focus', catchUp)
    window.addEventListener('keydown', capture)
    return () => { clearInterval(interval); document.removeEventListener('visibilitychange', catchUp); window.removeEventListener('focus', catchUp); window.removeEventListener('keydown', capture) }
  }, [pendingKey, refresh])

  async function post(url: string, command: QcCommand): Promise<QcView> {
    const response = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(command) })
    const payload = await response.json()
    if (!response.ok) throw new Error(payload.error || 'QC could not confirm this request. Retry it.')
    return payload as QcView
  }

  /** One saved request at a time; a lost answer is retried with the same request id, so a unit is never counted twice.
   * Runs in the lane; true when answered. */
  async function send(url: string, command: QcCommand): Promise<boolean> {
    setPending({ url, command }); setError(null)
    try {
      sessionStorage.setItem(pendingKey, JSON.stringify({ url, command }))
      const view = await post(url, command)
      merge(view); setVerified(true)
      sessionStorage.removeItem(pendingKey); setPending(null)
      const said = `${view.replayed ? 'Saved request confirmed. ' : ''}${view.event?.message ?? 'QC saved.'}`
      // A refused scan, an extra or a conflict must read as a warning, not as the usual grey line; a scan refused because its
      // order was cancelled reads in red, never as "order changed, recount" (D201).
      const refusal = cancelledRefusal(view, true)
      if (refusal) { setNotice(null); setError(`${view.order.name}: ${refusal}`) }
      else if (['accepted', 'passed', 'undone', 'removed', 'short'].includes(view.event?.outcome ?? '')) setNotice(said); else { setNotice(null); setError(said) }
      const next = feedbackFor(view)
      if (next) { signal(next.tone); setFeedback({ ...next, order: view.order.name }) }
      return true
    } catch (cause) {
      signal('reject')
      setError(cause instanceof Error ? cause.message : 'No confirmed response. Retry this request before scanning another unit.')
      return false
    } finally {
      if (!cameraOpen.current) input.current?.focus({ preventScroll: true })
    }
  }
  const act = (url: string, command: QcCommand) => { lane.current?.action(() => send(url, command)) }
  /** The slip of a box this club waits for was scanned (D228). Saved on the server, so another screen and a reload know it. */
  async function brought(member: QcView): Promise<boolean> {
    try {
      const response = await fetch(`/api/qc/club/${path(latest.current.anchorId)}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'brought', orderId: member.order.id }) })
      if (!response.ok) throw new Error(((await response.json()) as { error?: string }).error)
      latest.current = { ...latest.current, bring: latest.current.bring?.filter(id => id !== member.order.id) }
      setClub(latest.current); setError(null); setNotice(`${member.order.name} is here. Put its ${inBox(member)} piece${inBox(member) === 1 ? '' : 's'} in this parcel.`); signal('accept')
    } catch (cause) { signal('reject'); setError((cause instanceof Error && cause.message) || 'The slip was not saved. Scan it again.') }
    return true
  }
  /** A code's turn in the lane: a slip barcode opens its order, anything else is a scan into the club as it is now. */
  async function dispatch(code: string): Promise<boolean> {
    const slip = orderScan(code)
    if (slip) {
      // A packing slip's barcode opens that order; a slip of this club is already on the screen (D180), or its box was asked for (D228).
      const mine = latest.current.members.find(member => member.order.name.replace(/^#/, '').toLowerCase() === slip.toLowerCase())
      if (mine && latest.current.bring?.includes(mine.order.id)) return brought(mine)
      if (mine) setNotice(`${slip} is on this screen.`)
      else { setNotice(`Opening ${slip}…`); router.push(orderScanHref(slip)) }
      return true
    }
    if (!/^[\x21-\x7e]{1,64}$/.test(code)) { signal('reject'); setError('Scan a barcode or SKU of 1–64 characters.'); return true }
    return send(`/api/qc/club/${path(latest.current.anchorId)}`, { action: 'scan', requestId: crypto.randomUUID(), code })
  }
  useEffect(() => { scanRef.current = dispatch })

  const all = club.members.map(state)
  // Orders that left the club are shown apart and counted nowhere: nothing of theirs is scanned, confirmed or packed here.
  const departed = all.filter(member => club.left?.includes(member.view.order.id))
  const members = all.filter(member => !departed.includes(member))
  const open = members.filter(member => member.open)
  const allPassed = members.length > 0 && members.every(member => member.passed)
  const required = members.reduce((sum, member) => sum + member.required, 0)
  const checked = members.reduce((sum, member) => sum + member.checked, 0)
  const shortTotal = members.reduce((sum, member) => sum + member.short, 0)
  const openShort = open.reduce((sum, member) => sum + member.short, 0)
  const blocked = busy || !!pending || !verified
  const missing = members.filter(member => club.bring?.includes(member.view.order.id)), goes = (view: QcView) => !!club.goes?.includes(view.order.id)
  const canConfirm = !blocked && !missing.length && open.length > 0 && open.every(member => member.wrap.canPass)
  // Each order carries its own hold state; the others in the club stay normal.
  const flagged = members.filter(member => ['held', 'cancelled'].includes(holdState(member.view.order.hold, false) ?? ''))
  const unchecked = members.some(member => holdState(member.view.order.hold, readFailed) === 'unchecked')
  const apart = [...flagged.filter(member => !goes(member.view) || holdState(member.view.order.hold, false) === 'cancelled'), ...departed].map(member => member.view.order.name)
  const packLine = apart.length ? `Pack the others in one parcel. Keep ${apart.join(', ')} out of it.` : 'Pack them in one parcel.'
  // Pieces of an order that left the club, or was cancelled, may be in the box: no green until the screen has said to take them out.
  const ready = readyToPack(checks)
  const toTakeOut = [...departed, ...members.filter(member => holdState(member.view.order.hold, false) === 'cancelled')].filter(member => inBox(member.view) > 0)

  function submitCode(scanned: string): boolean {
    const trimmed = scanned.trim()
    if (!trimmed) return false
    const queue = lane.current
    if (!queue) return false
    // The gun fires faster than a round trip, and a club refresh takes a second: codes wait in order, each is sent once.
    const taken = (refused: string | null) => { if (refused) { signal('reject'); setError(refused) }; return true } // the field empties either way
    if (queue.busy || queue.waiting) return taken(queue.code(trimmed))
    if (!orderScan(trimmed) && blocked) return false // a slip barcode still opens its order
    if (!orderScan(trimmed) && !/^[\x21-\x7e]{1,64}$/.test(trimmed)) { signal('reject'); setError('Scan a barcode or SKU of 1–64 characters.'); return false }
    return taken(queue.code(trimmed))
  }
  // Only the form empties the field, as the scan leaves: see QcScreen.
  function scan(event: FormEvent) { event.preventDefault(); if (submitCode(code)) setCode('') }

  /** Passes every unfinished order, oldest first. Each pass tells the bot about that order's missing pieces. */
  function confirm() {
    if (!canConfirm) return
    lane.current?.action(async () => {
      setError(null)
      const said: string[] = []
      try {
        for (const member of open) {
          const view = await post(`/api/qc/${path(member.view.order.id)}`, { action: 'complete', requestId: crypto.randomUUID(), expectedVersion: member.view.session.version })
          merge(view); confirms.current++; setChecks(afterConfirm) // no green until a club read that starts after this lands
          if (view.event?.outcome !== 'passed') throw new Error(`${view.order.name}: ${view.event?.message ?? 'QC did not pass.'}`)
          if (view.botNotice) said.push(view.botNotice)
        }
        signal('passed'); setFeedback(null); setNotice([CLUB_PASSED, ...said].join(' '))
      } catch (cause) {
        signal('reject'); setError(cause instanceof Error ? cause.message : 'QC could not be confirmed. Press Confirm QC again.')
      } finally {
        // The club is read once more at the end of Confirm: a member cancelled after its own pass must not keep a green "Pack them".
        lane.current?.refresh()
      }
      return true
    })
  }

  function renderLine(member: ReturnType<typeof state>, line: QcLine, locked: boolean) {
    const count = member.stale ? 0 : member.view.session.counts[line.id] ?? 0
    const short = member.stale ? 0 : member.wrap.shortByLine[line.id] ?? 0
    const settled = count + short === line.required
    const image = member.view.order.lines.find(item => item.id === line.id)?.image ?? line.image ?? null
    return <article key={line.id} className={`flex min-h-24 items-center gap-3 rounded-panel border bg-white p-3 ${settled ? 'border-line' : 'border-transparent'}`}>
      {image
        // eslint-disable-next-line @next/next/no-img-element -- Shopify CDN thumbnail.
        ? <img src={image} alt="" className={`h-16 w-16 shrink-0 rounded-tile bg-chip object-cover ${settled ? 'opacity-50' : ''}`} />
        : <div className="flex h-16 w-16 shrink-0 items-center justify-center rounded-tile bg-chip text-[13px] text-ink-soft">No image</div>}
      <div className="min-w-0 flex-1"><h4 className={`text-[15px] font-medium ${settled ? 'text-ink-soft' : ''}`}>{count === line.required && '✓ '}{line.title}</h4><p className="text-[15px] text-ink-soft">{line.variantTitle || 'One option'}</p><p className="mt-1 break-all font-mono text-[13px]">{line.barcode || line.sku || 'No saved code'}</p>
        {!locked && !settled && <div className="mt-2"><ConfirmAction label={`Don’t have it · mark ${line.required - count - short} missing`} confirm="Mark missing" disabled={blocked} onConfirm={() => act(`/api/qc/${path(member.view.order.id)}`, { action: 'short', requestId: crypto.randomUUID(), lineId: line.id, expectedVersion: member.view.session.version })} /></div>}
      </div>
      <div className="shrink-0 text-right"><p className="text-[22px] font-medium tabular-nums">{count}<span className="text-[15px] text-ink-soft"> / {line.required}</span></p><p className="text-[13px] text-ink-soft">{count === line.required ? 'Checked' : settled ? `${short} missing` : `${line.required - count - short} to scan${short > 0 ? ` · ${short} missing` : ''}`}</p>
        {!locked && !settled && (line.barcode || line.sku) && <button type="button" disabled={blocked && !busy} onClick={() => submitCode(line.barcode || line.sku || '')} title="Use when the QR is cut or will not read; counts one unit exactly like a scan" className={`${button} mt-1 bg-chip`}>By hand</button>}
      </div>
    </article>
  }

  function renderMember(member: ReturnType<typeof state>) {
    const { view } = member
    const solo = `/qc/${path(view.order.id)}?solo=1`
    if (departed.includes(member)) return <section key={view.order.id} className={`rounded-card border-2 bg-surface p-3 md:p-4 ${holdState(view.order.hold, false) === 'cancelled' ? 'border-[#b3261e]' : 'border-amber'}`} data-club-member="left">
      <div className="flex flex-wrap items-center justify-between gap-2"><h3 className="flex flex-wrap items-center gap-2 text-[20px] font-medium">{view.order.name}<HoldPill state={holdState(view.order.hold, false)} /></h3><Link href={solo} className="inline-flex min-h-11 items-center text-[15px] underline">Open alone</Link></div>
      <LeftPanel view={view} />
    </section>
    const pill = member.passed ? ['bg-green text-white', `✓ QC done · ${day(view.session.completed_at ?? view.session.checked_at)}`]
      : member.stale ? ['bg-amber text-black', 'Recount needed'] : view.order.blockedReason ? ['bg-amber text-black', 'Blocked'] : ['bg-ink text-white', `${member.checked} / ${member.required}`]
    const hold = flagged.includes(member) ? holdState(view.order.hold, false) : null // "not checked" is said once, for the club
    const head = <div className="flex flex-wrap items-center justify-between gap-2"><h3 className="flex flex-wrap items-center gap-2 text-[20px] font-medium">{view.order.name}<HoldPill state={hold} />{hold !== 'cancelled' && <span className={`rounded-pill px-3 py-1 text-[15px] ${pill[0]}`}>{pill[1]}</span>}{member.short > 0 && <span className="rounded-pill bg-chip px-3 py-1 text-[15px]">{member.short} missing</span>}</h3><Link href={solo} className="inline-flex min-h-11 items-center text-[15px] underline">Open alone</Link></div>
    if (member.passed) return <details key={view.order.id} className="rounded-card border border-green/30 bg-surface p-3 md:p-4" data-club-member="passed">
      <summary className="cursor-pointer list-none">{head}{hold && <HoldPanel hold={view.order.hold} readFailed={false} goes={goes(view)} />}<p className="mt-1 text-[15px] text-ink-soft">Already checked; nothing to scan. Tap to see its {member.lines.length} item{member.lines.length === 1 ? '' : 's'}.</p></summary>
      <div className="mt-3 space-y-2">{member.lines.map(line => renderLine(member, line, true))}</div>
    </details>
    if (!member.open) return <section key={view.order.id} className={`rounded-card border-2 bg-surface p-3 md:p-4 ${hold === 'cancelled' ? 'border-[#b3261e]' : 'border-amber'}`} data-club-member="attention">{head}
      {hold ? <HoldPanel hold={view.order.hold} readFailed={false} goes={goes(view)} note={hold === 'cancelled' ? takeOut(view) : undefined} /> : null}
      {/* The scan that found it cancelled lands here (its answer is this order's view) until the club is read again. */}
      {cancelledRefusal(view, true) && <p role="alert" className="mt-2 rounded-panel bg-[#b3261e] p-3 text-[16px] font-semibold text-white" data-club-refusal>{cancelledRefusal(view, true)}</p>}
      {hold !== 'cancelled' && <p className="mt-2 text-[15px]">{view.order.blockedReason ?? 'This order changed in Shopify after it was checked. Open it alone, start a fresh checklist and recount it.'}</p>}
      {hold !== 'cancelled' && <Link href={solo} className={`${button} mt-3 inline-flex items-center bg-ink text-white`}>Open {view.order.name} alone →</Link>}
    </section>
    const url = `/api/qc/${path(view.order.id)}`
    const undone = new Set(view.events.filter(event => event.undo_of).map(event => event.undo_of))
    const lastOwn = view.events.find(event => event.outcome === 'accepted' && event.actor_id === club.operatorId && event.generation === view.session.generation && !undone.has(event.id))
    const toScan = member.lines.filter(line => (view.session.counts[line.id] ?? 0) + (member.wrap.shortByLine[line.id] ?? 0) < line.required)
    return <section key={view.order.id} className={`rounded-card bg-surface p-3 md:p-4 ${hold ? 'border-2 border-amber' : ''}`} data-club-member="open">{head}
      {hold && <HoldPanel hold={view.order.hold} readFailed={false} goes={goes(view)} />}
      {member.wrap.extras.length > 0 && <div className="mt-3 space-y-2">{member.wrap.extras.map(item => <article key={item.eventId} className={`flex flex-wrap items-center justify-between gap-2 rounded-panel p-3 ${item.removed ? 'bg-chip' : 'bg-amber text-black'}`}>
        <div className="min-w-0"><h4 className={`break-all text-[16px] font-medium ${item.removed ? 'line-through' : ''}`}>{item.title}</h4><p className="text-[15px]">{item.kind === 'wrong' ? 'Not on any unfinished order of this club' : 'Extra unit'}</p></div>
        {item.removed ? <p className="text-[15px] font-medium">✓ Removed</p> : <button disabled={blocked} onClick={() => act(`/api/qc/${path(view.order.id)}`, { action: 'clear_extra', requestId: crypto.randomUUID(), extraEventId: item.eventId, expectedVersion: view.session.version })} className={`${button} bg-ink text-white`}>Tick — removed</button>}
      </article>)}</div>}
      {view.shortages.length > 0 && <div className="mt-3 space-y-2">{view.shortages.map(item => <article key={item.id} className="rounded-panel border border-amber p-3">
        <h4 className="text-[16px] font-medium">Missing · {item.title}</h4><p className="text-[15px]">{item.variant_title || 'One option'} · {item.quantity} missing</p><div className="mt-2"><ConfirmAction label="Undo missing" confirm="Undo" disabled={blocked} onConfirm={() => act(`/api/qc/${path(view.order.id)}`, { action: 'undo', requestId: crypto.randomUUID(), undoEventId: item.event_id, expectedVersion: view.session.version })} /></div>
      </article>)}</div>}
      <div className="mt-3 space-y-2">{toScan.map(line => renderLine(member, line, false))}{member.lines.filter(line => !toScan.includes(line)).map(line => renderLine(member, line, false))}</div>
      <div className="mt-3 flex flex-wrap gap-2" data-club-correct>
        <ConfirmAction label="Undo my last scan" confirm={`Undo last scan · ${view.order.name}`} disabled={blocked || !lastOwn} onConfirm={() => lastOwn && act(url, { action: 'undo', requestId: crypto.randomUUID(), undoEventId: lastOwn.id, expectedVersion: view.session.version })} />
        <ConfirmAction label={`Recount ${view.order.name}`} confirm={`Start fresh · recount all ${member.required} units`} disabled={blocked} onConfirm={() => act(url, { action: 'reset', requestId: crypto.randomUUID(), expectedVersion: view.session.version })} />
      </div>
    </section>
  }

  const attention = [error, cameraError].filter(Boolean)
  return <section className="h-full min-h-0 min-w-0 overflow-auto md:grid md:grid-cols-[minmax(280px,0.9fr)_minmax(0,1.3fr)] md:gap-4 md:overflow-hidden" aria-label="Club QC checklist">
    <div className="flex min-h-0 min-w-0 flex-col gap-2 rounded-card bg-surface p-3 md:overflow-y-auto md:p-4 xl:gap-3">
      <div className="flex items-center justify-between gap-2"><Link href="/qc" className="inline-flex min-h-11 items-center rounded-pill text-[15px] underline">← Order QC</Link><Link href="/qc/shortages" className="inline-flex min-h-11 items-center rounded-pill px-3 text-[15px] underline">Shortages</Link></div>
      <div><p className="text-[15px] font-semibold text-ink-soft">CLUB · {members.length} orders · {club.customer}</p>
        <h1 className="text-[24px] font-medium tracking-[-0.025em]">{members.map(member => member.view.order.name.replace(/\D/g, '')).join(' + ')}</h1>
        <div className="mt-3 flex items-end justify-between gap-2"><p className="text-[36px] leading-none font-medium tabular-nums">{checked} <span className="text-[22px] text-ink-soft">/ {required}</span></p><p className="text-right text-[15px] text-ink-soft">checked{shortTotal > 0 && <span className="block">{shortTotal} missing</span>}</p></div>
        <progress aria-label="Units checked" value={checked} max={Math.max(1, required)} className="mt-2 block h-2 w-full overflow-hidden rounded-pill accent-green [&::-webkit-progress-bar]:bg-chip [&::-webkit-progress-value]:bg-green" />
      </div>
      {missing.length > 0 && <div role="alert" className="rounded-panel bg-[#b3261e] p-5 text-white" data-club-bring><h2 className="text-[24px] font-medium leading-tight">Bring {missing.length > 1 ? 'these boxes' : 'this box'} first</h2>
        <ul className="mt-3 text-[18px] font-semibold">{missing.map(({ view }) => <li key={view.order.id}>{view.order.name} · {inBox(view)} piece{inBox(view) === 1 ? '' : 's'} · {holdState(view.order.hold, false) === 'held' ? 'hold shelf' : 'packed earlier'}</li>)}</ul>
        <p className="mt-3 text-[15px]">Then scan the barcode with the order number on its slip, or type the order number (Qimati…). Not found? Do not pack; tell the office.</p></div>}
      {departed.map(member => <LeftPanel key={member.view.order.id} view={member.view} />)}
      {flagged.filter(member => apart.includes(member.view.order.name)).map(member => <HoldPanel key={member.view.order.id} hold={member.view.order.hold} readFailed={false} order={member.view.order.name} />)}
      {unchecked && <HoldPanel hold={undefined} readFailed />}
      {/* An unchecked hold state wins over a pass, and pieces to take out come before packing. */}
      {allPassed && !unchecked && !ready && <div role="status" className="rounded-panel bg-chip p-5 text-ink" data-club-checking><h2 className="text-[20px] font-medium leading-tight">Checking the club with Shopify…</h2><p className="mt-2 text-[15px]">Pack once this says what to pack.</p></div>}
      {allPassed && !unchecked && ready && toTakeOut.length > 0 && <div role="alert" className="rounded-panel bg-[#b3261e] p-5 text-white" data-club-take-out><h2 className="text-[24px] font-medium leading-tight">Take these pieces out first</h2>
        <ul className="mt-3 text-[16px] font-semibold">{toTakeOut.map(member => <li key={member.view.order.id}>{member.view.order.name}: {inBox(member.view)} piece{inBox(member.view) === 1 ? '' : 's'}</li>)}</ul>
        <p className="mt-3 text-[15px]">Then pack the others in one parcel.</p></div>}
      {allPassed && !unchecked && ready && !toTakeOut.length && !missing.length && <div role="status" className="rounded-panel bg-green p-5 text-white"><h2 className="text-[24px] font-medium leading-tight">QC passed · all {members.length} orders</h2><p className="mt-3 text-[15px]">{packLine}{shortTotal > 0 && ` ${shortTotal} unit(s) are missing; follow up under Shortages.`} Fulfil in Shopify after packing.</p><Link href="/qc" className={`${button} mt-4 inline-flex items-center bg-white text-ink`}>Back to order list →</Link></div>}
      <form onSubmit={scan} className="flex items-end gap-2"><label className="grid min-w-0 flex-1 gap-1 text-[15px]" htmlFor="qc-code">Scan or type the SKU<input ref={input} id="qc-code" value={code} onChange={event => setCode(event.target.value)} readOnly={blocked && !busy} autoComplete="off" autoCapitalize="none" spellCheck={false} maxLength={64} placeholder="Scan or type SKU" className="min-h-11 min-w-0 rounded-pill bg-chip px-4 py-2.5 font-mono text-[16px] focus:outline-2 focus:outline-ink" /></label><button disabled={(blocked && !busy) || !code.trim()} className={`${button} shrink-0 bg-ink text-white`}>Check ↵</button></form>
      <div className="flex items-center justify-between gap-2 text-[15px] text-ink-soft"><span>{busy ? (queued > 0 ? `${queued} waiting · keep scanning` : 'Checking…') : verified ? 'Shopify verified' : 'Verifying Shopify…'}</span><button disabled={busy || !!pending} onClick={() => lane.current?.refresh()} className={`${button} px-2 underline`}>Refresh</button></div>
      <div className={`min-h-[72px] shrink-0 rounded-panel p-3 text-[16px] leading-snug ${attention.some(message => String(message).includes('Cancelled, do not send.')) ? 'bg-[#b3261e] text-white' : attention.length ? 'bg-amber text-black' : 'bg-chip text-ink'}`} role={attention.length ? 'alert' : 'status'} aria-live={attention.length ? 'assertive' : 'polite'} aria-atomic="true">
        {attention.length ? attention.map(message => <p key={message}>{message}</p>) : <p>{notice || 'Scan a pouch. It is counted in the oldest order that still needs it.'}</p>}
        {/* A club scan is retried through the club's current anchor: the request id finds its checklist whichever order opened it. */}
        {pending && !busy && <button onClick={() => act(pending.url.startsWith('/api/qc/club/') ? `/api/qc/club/${anchor}` : pending.url, pending.command)} className={`${button} mt-2 bg-ink text-white`}>Retry the same request safely</button>}
      </div>
      {(!allPassed || missing.length > 0) && <div className="min-h-0 space-y-2 md:flex-1 md:overflow-auto">
        {feedback && <div className={`flex items-center gap-3 rounded-panel border-2 p-2 ${feedback.tone === 'reject' ? 'border-amber' : 'border-green'}`}>
          {feedback.image
            // eslint-disable-next-line @next/next/no-img-element -- Shopify CDN thumbnail of the scanned line.
            ? <img src={feedback.image} alt="" className="h-24 w-24 shrink-0 rounded-tile bg-chip object-cover" />
            : <div className="flex h-24 w-24 shrink-0 items-center justify-center rounded-tile bg-chip text-[15px] text-ink-soft">No image</div>}
          <div className="min-w-0"><p className="text-[18px] font-medium">{feedback.headline} · {feedback.order}</p>{feedback.progress && <p className="text-[20px] tabular-nums">{feedback.progress}</p>}{feedback.title && <p className="line-clamp-2 text-[15px]">{feedback.title} · {feedback.variantTitle || 'One option'}</p>}{feedback.code && !feedback.title && <p className="break-all font-mono text-[15px]">{feedback.code}</p>}</div>
        </div>}
        <CameraScan paused={blocked} onCode={submitCode} onOpenChange={cameraOpenChanged} onErrorChange={setCameraError} />
      </div>}
      {!allPassed && <div className="mt-auto grid shrink-0 gap-2">
        <button disabled={!canConfirm} onClick={() => void confirm()} className={`${button} bg-ink text-white`}>{`Confirm QC · ${open.length} order${open.length === 1 ? '' : 's'}${openShort > 0 ? ` · ${openShort} missing` : ''}`}</button>
        <p className="text-[13px] text-ink-soft">Scan every piece or mark it missing first. Missing pieces go to WhatsApp for the coupon. Recount / undo is under each order.</p>
      </div>}
    </div>
    <div className="min-h-0 min-w-0 space-y-4 pt-4 pb-4 md:overflow-y-auto md:overscroll-contain md:pt-0">{all.map(renderMember)}</div>
  </section>
}
