'use client'

import { useCallback, useEffect, useRef, useState } from 'react'
import { useRouter } from 'next/navigation'
import { scanParcelAction } from '@/app/(shell)/dispatch/actions'
import { CameraScan } from '@/components/qc/CameraScan'
import { normalizeTracking } from '@/lib/dispatch/carrier'
import type { ScanOutcome, ScanOutcomeLine, ScanTone } from '@/lib/dispatch/scan'
import { playQcTone } from '@/lib/qc/sound'

/** Scan to fulfil (D191), the packing table's end of it: one scan of the slip's tracking barcode per parcel. */
const CARD: Record<ScanTone, string> = { green: 'bg-green text-white', red: 'bg-[#b3261e] text-white', amber: 'bg-amber text-black' }
const MARK: Record<ScanOutcomeLine['tone'], string> = { green: 'bg-green', red: 'bg-[#b3261e]', amber: 'bg-amber', plain: 'bg-ink' }
const DOT: Record<ScanTone, string> = { green: 'bg-green', red: 'bg-[#b3261e]', amber: 'bg-amber' }
const BUZZ: Record<ScanTone, number[]> = { green: [120], red: [400, 150, 400], amber: [150, 100, 150] }
/** The same code again within this long is the same parcel scanned twice; it is ignored. */
export const SAME_SCAN_MS = 2500
const time = (at: number) => new Date(at).toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Kolkata' })
const pill = 'min-h-11 rounded-pill px-5 py-2 text-[15px] font-medium focus-visible:outline-2 focus-visible:outline-offset-2 disabled:opacity-40'
const NO_ANSWER = (number: string): ScanOutcome => ({ tone: 'red', title: 'No answer', number, order: null, lines: [], fulfilled: 0,
  say: 'Loupe did not answer, so this phone does not know what happened. Scan the parcel again: Loupe checks Shopify first and never fulfils an order twice.' })

function feedback(tone: ScanTone): void {
  try { navigator.vibrate?.(BUZZ[tone]) } catch { /* unsupported */ }
  void playQcTone(tone === 'green' ? 'passed' : 'reject')
}

function Lines({ lines }: { lines: ScanOutcomeLine[] }) {
  return <ul className="mt-3 grid gap-2">{lines.map((line, i) => <li key={`${line.orderName}-${i}`} className="flex gap-2.5 rounded-panel bg-white p-3 text-[15px] leading-snug text-ink">
    <span aria-hidden="true" className={`mt-1.5 h-2.5 w-2.5 shrink-0 rounded-full ${MARK[line.tone]}`} /><span><span className="font-semibold">{line.orderName}</span> · {line.say}</span>
  </li>)}</ul>
}

export function ScanPanel() {
  const router = useRouter()
  const field = useRef<HTMLInputElement>(null)
  const dialog = useRef<HTMLDialogElement>(null)
  const [value, setValue] = useState('')
  const [busy, setBusy] = useState('')
  const [result, setResult] = useState<ScanOutcome | null>(null)
  const [sheet, setSheet] = useState<ScanOutcome | null>(null)
  const [history, setHistory] = useState<{ at: number; outcome: ScanOutcome }[]>([])
  const [camera, setCamera] = useState(false)
  const [cameraError, setCameraError] = useState('')
  // Read by handlers synchronously, so a scanner's second Enter cannot race a render.
  const inFlight = useRef(false)
  const sheetOpen = useRef(false)
  const cameraOpen = useRef(false)
  const last = useRef<{ code: string; at: number } | null>(null)

  /** A handheld scanner types into whatever has focus, so the field takes it back — but not while the camera runs (the
   * phone's keyboard would cover the preview) and not while the sheet is open. */
  const refocus = useCallback(() => { if (!cameraOpen.current && !sheetOpen.current) field.current?.focus() }, [])
  useEffect(() => { refocus() }, [refocus])
  useEffect(() => { cameraOpen.current = camera; if (camera) field.current?.blur(); else refocus() }, [camera, refocus])
  useEffect(() => {
    sheetOpen.current = !!sheet
    const box = dialog.current
    if (!box) return
    if (sheet && !box.open) box.showModal()
    // Chrome hands focus back to the field when a modal closes, but typed keys then insert nothing until the field is
    // focused afresh (seen on the twin: keydown reached the field, no input event followed). Blur, then focus again.
    if (!sheet && box.open) { box.close(); field.current?.blur(); refocus() }
  }, [sheet, refocus])

  const show = useCallback((outcome: ScanOutcome) => {
    setResult(outcome)
    setHistory(current => [{ at: Date.now(), outcome }, ...current].slice(0, 20))
    feedback(outcome.tone)
  }, [])
  const run = useCallback(async (code: string, confirm?: ScanOutcome['confirm']) => {
    inFlight.current = true
    setBusy(code)
    let outcome: ScanOutcome
    try { outcome = await scanParcelAction(code, confirm) } catch { outcome = NO_ANSWER(code) }
    inFlight.current = false
    setBusy('')
    last.current = { code, at: Date.now() }
    if (outcome.confirm) { setSheet(outcome); feedback('amber') } else show(outcome)
    if (outcome.fulfilled) router.refresh()
    setTimeout(refocus, 0)
  }, [refocus, router, show])

  /** False when the scan was not taken (one is still being answered), so the field keeps what was typed. */
  const scan = useCallback((raw: string): boolean => {
    const code = normalizeTracking(raw)
    if (!code) return true
    if (inFlight.current || sheetOpen.current) return false
    if (last.current?.code === code && Date.now() - last.current.at < SAME_SCAN_MS) return true
    void run(code)
    return true
  }, [run])
  const onCode = useCallback((code: string) => { scan(code) }, [scan])

  const confirm = () => {
    if (!sheet?.confirm || inFlight.current) return
    const { number, confirm: shown } = sheet
    setSheet(null)
    void run(number, shown)
  }
  const cancel = () => {
    if (!sheet) return
    show({ ...sheet, tone: 'amber', title: 'Not sent', say: 'The sheet was closed. Nothing was fulfilled.', confirm: undefined })
    setSheet(null)
    setTimeout(refocus, 0)
  }

  return <div className="mt-6 rounded-card bg-surface p-4 md:p-6">
    <h2 className="text-[17px] font-medium">Scan a parcel</h2>
    <p className="mt-1 text-[13px] text-ink-soft">Scan the tracking barcode on the slip. Loupe finds the order by the number it booked and fulfils it; a club&apos;s orders go together.</p>
    <form className="mt-3 flex gap-2" onSubmit={event => { event.preventDefault(); if (scan(value)) setValue('') }}>
      <input ref={field} aria-label="Tracking number" value={value} onChange={event => setValue(event.target.value)} maxLength={64}
        onBlur={event => { if (!event.relatedTarget) setTimeout(refocus, 0) }}
        placeholder="Tracking number" autoComplete="off" autoCapitalize="characters" spellCheck={false} enterKeyHint="go"
        className="min-h-12 min-w-0 flex-1 rounded-pill bg-chip px-5 font-mono text-[18px] focus:outline-2 focus:outline-ink" />
      <button type="submit" className={`${pill} bg-ink text-white`} disabled={!!busy}>Check</button>
    </form>
    <CameraScan onCode={onCode} paused={!!busy || !!sheet} onOpenChange={setCamera} onErrorChange={setCameraError} />
    {cameraError && <p role="alert" className="mt-2 rounded-panel bg-amber p-3 text-[15px] text-black">{cameraError}</p>}
    {busy && <p role="status" className="mt-3 text-[17px] font-medium">Checking <span className="font-mono">{busy}</span>…</p>}

    {result && !busy && <div role="status" aria-live="assertive" className={`mt-4 rounded-card p-5 ${CARD[result.tone]}`}>
      <p className="text-[15px] font-semibold uppercase tracking-wide">{result.title}</p>
      {result.order && <p className="mt-2 text-[34px] font-semibold leading-none">{result.order}</p>}
      <p className="mt-2 break-all font-mono text-[22px]">{result.number}</p>
      <p className="mt-3 text-[17px] leading-snug">{result.say}</p>
      {result.lines.length > 0 && <Lines lines={result.lines} />}
    </div>}

    {history.length > 0 && <div className="mt-5">
      <h3 className="text-[13px] font-medium text-ink-soft">This session</h3>
      <ul className="mt-2 grid gap-1.5">{history.map(({ at, outcome }, i) => <li key={`${at}-${i}`} className="flex items-center gap-2 text-[14px]">
        <span aria-hidden="true" className={`h-2.5 w-2.5 shrink-0 rounded-full ${DOT[outcome.tone]}`} />
        <span className="text-ink-soft">{time(at)}</span><span className="font-mono">{outcome.number}</span>
        <span className="font-medium">{outcome.order ?? ''}</span><span className="truncate">{outcome.title}</span>
      </li>)}</ul>
    </div>}

    <dialog ref={dialog} aria-label="Confirm the parcel" onCancel={event => { event.preventDefault(); cancel() }}
      className="m-auto max-h-[90vh] w-full max-w-lg overflow-auto rounded-card bg-white p-5 backdrop:bg-black/50">
      {sheet && <>
        <p className="text-[15px] font-semibold uppercase tracking-wide text-amber">Check, then confirm</p>
        <p className="mt-2 break-all font-mono text-[22px]">{sheet.number}</p>
        <p className="mt-2 text-[15px] text-ink-soft">Shopify emails each customer and the WhatsApp bot sends the shipped message. This cannot be taken back.</p>
        <Lines lines={sheet.lines} />
        <div className="mt-5 flex flex-wrap justify-end gap-2">
          <button type="button" className={`${pill} bg-chip`} onClick={cancel}>Cancel</button>
          <button type="button" className={`${pill} bg-ink text-white`} onClick={confirm}>Fulfil {sheet.sends} order{sheet.sends === 1 ? '' : 's'}</button>
        </div>
      </>}
    </dialog>
  </div>
}
