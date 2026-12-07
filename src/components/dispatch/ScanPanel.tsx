'use client'

import { useCallback, useEffect, useRef, useState } from 'react'
import { useRouter } from 'next/navigation'
import { CameraScan } from '@/components/qc/CameraScan'
import type { ScanOutcomeLine, ScanTone } from '@/lib/dispatch/scan'
import { SLOW_MS, type ScanRow } from '@/lib/dispatch/scan-rows'
import { useScanRows } from './useScanRows'

/** Scan to fulfil (D191), the packing table's end of it: one scan of the slip's tracking barcode per parcel. Markup only;
 * the behaviour is `useScanRows`, the row states `scan-rows.ts`. */
const CARD: Record<ScanTone, string> = { green: 'bg-green text-white', red: 'bg-[#b3261e] text-white', amber: 'bg-amber text-black' }
const DOT: Record<ScanOutcomeLine['tone'], string> = { green: 'bg-green', red: 'bg-[#b3261e]', amber: 'bg-amber', plain: 'bg-ink' }
const pill = 'min-h-12 rounded-pill px-5 py-2 text-[16px] font-medium focus-visible:outline-2 focus-visible:outline-offset-2 disabled:opacity-40'

function Lines({ lines }: { lines: ScanOutcomeLine[] }) {
  return <ul className="mt-3 grid gap-2">{lines.map((line, i) => <li key={`${line.orderName}-${i}`} className="flex gap-2.5 rounded-panel bg-white p-3 text-[15px] leading-snug text-ink">
    <span aria-hidden="true" className={`mt-1.5 h-2.5 w-2.5 shrink-0 rounded-full ${DOT[line.tone]}`} /><span><span className="font-semibold">{line.orderName}</span> · {line.say}</span>
  </li>)}</ul>
}

function Checking({ code }: { code: string }) {
  const [slow, setSlow] = useState(false)
  useEffect(() => { const timer = setTimeout(() => setSlow(true), SLOW_MS); return () => clearTimeout(timer) }, [])
  return <li role="status" className="flex flex-wrap items-center gap-x-3 gap-y-1 rounded-card bg-chip p-4">
    <span aria-hidden="true" className="h-3 w-3 shrink-0 rounded-full bg-ink-soft motion-safe:animate-pulse" />
    <span className="text-[16px] font-semibold uppercase tracking-wide">Checking</span><span className="break-all font-mono text-[17px]">{code}</span>
    {slow && <span className="w-full text-[14px] text-ink-soft">Still checking. The network is slow. Keep scanning.</span>}
  </li>
}

function Row({ row, large, onConfirm, onDismiss }: { row: ScanRow; large: boolean; onConfirm: () => void; onDismiss: () => void }) {
  const outcome = row.outcome
  if (row.state === 'checking' || !outcome) return <Checking code={row.code} />
  if (!large) return <li className={`flex flex-wrap items-baseline gap-x-3 gap-y-1 rounded-card p-3 ${CARD[outcome.tone]}`}>
    <span className="text-[14px] font-semibold uppercase tracking-wide">{outcome.title}</span>
    {outcome.order && <span className="text-[16px] font-semibold">{outcome.order}</span>}
    <span className="break-all font-mono text-[15px]">{outcome.number}</span>
    <span className="w-full text-[14px] leading-snug">{outcome.say}</span>
  </li>
  return <li aria-live="assertive" className={`rounded-card p-5 ${CARD[outcome.tone]}`}>
    <p className="text-[15px] font-semibold uppercase tracking-wide">{outcome.title}</p>
    {outcome.order && <p className="mt-2 text-[34px] font-semibold leading-none">{outcome.order}</p>}
    <p className="mt-2 break-all font-mono text-[22px]">{outcome.number}</p>
    <p className="mt-3 text-[17px] leading-snug">{outcome.say}</p>
    {outcome.lines.length > 0 && <Lines lines={outcome.lines} />}
    {outcome.confirm && <>
      <p className="mt-3 text-[15px] leading-snug">Shopify emails each customer and the WhatsApp bot sends the shipped message. This cannot be taken back.</p>
      <div className="mt-4 flex flex-wrap gap-2">
        <button type="button" className={`${pill} bg-ink text-white`} onClick={onConfirm}>Fulfil {outcome.sends} order{outcome.sends === 1 ? '' : 's'}</button>
        <button type="button" className={`${pill} bg-white/90 text-ink`} onClick={onDismiss}>Not now</button>
      </div>
    </>}
  </li>
}

export function ScanPanel() {
  const router = useRouter()
  const field = useRef<HTMLInputElement>(null)
  const [value, setValue] = useState('')
  const [camera, setCamera] = useState(false)
  const [cameraError, setCameraError] = useState('')
  const cameraOpen = useRef(false)
  // The list below follows the scans, but one refresh after the table goes quiet, not one per parcel: a refresh reads
  // every In-progress order from Shopify again.
  const quiet = useRef<ReturnType<typeof setTimeout> | null>(null)
  const refresh = useCallback(() => { if (quiet.current) clearTimeout(quiet.current); quiet.current = setTimeout(() => router.refresh(), 4000) }, [router])
  useEffect(() => () => { if (quiet.current) clearTimeout(quiet.current) }, [])
  const { rows, scan, confirm, dismiss } = useScanRows(refresh)

  /** A handheld scanner types into whatever has focus, so the field takes it back — but not while the camera runs (the
   * phone's keyboard would cover the preview). */
  const refocus = useCallback(() => { if (!cameraOpen.current) field.current?.focus() }, [])
  useEffect(() => { refocus() }, [refocus])
  useEffect(() => { cameraOpen.current = camera; if (camera) field.current?.blur(); else refocus() }, [camera, refocus])
  const tap = (action: () => void) => () => { action(); setTimeout(refocus, 0) }
  // The newest answer is shown in full; a parcel still being checked never shrinks the one before it.
  const latest = rows.find(row => row.state === 'settled')?.id

  return <div className="mt-6 rounded-card bg-surface p-4 md:p-6">
    <h2 className="text-[17px] font-medium">Scan a parcel</h2>
    <p className="mt-1 text-[13px] text-ink-soft">Scan the tracking barcode on the slip. Loupe finds the order by the number it booked and fulfils it; a club&apos;s orders go together. Scan the next parcel straight away.</p>
    <form className="mt-3 flex gap-2" onSubmit={event => { event.preventDefault(); scan(value); setValue('') }}>
      <input ref={field} aria-label="Tracking number" value={value} onChange={event => setValue(event.target.value)} maxLength={64}
        onBlur={event => { if (!event.relatedTarget) setTimeout(refocus, 0) }}
        placeholder="Tracking number" autoComplete="off" autoCapitalize="characters" spellCheck={false} enterKeyHint="go"
        className="min-h-12 min-w-0 flex-1 rounded-pill bg-chip px-5 font-mono text-[18px] focus:outline-2 focus:outline-ink" />
      <button type="submit" className={`${pill} bg-ink text-white`}>Check</button>
    </form>
    <CameraScan onCode={scan} paused={false} onOpenChange={setCamera} onErrorChange={setCameraError} />
    {cameraError && <p role="alert" className="mt-2 rounded-panel bg-amber p-3 text-[15px] text-black">{cameraError}</p>}
    {rows.length > 0 && <ol className="mt-4 grid gap-2" aria-label="Scans this session">
      {rows.map(row => <Row key={row.id} row={row} large={row.id === latest || !!row.outcome?.confirm} onConfirm={tap(() => confirm(row.id))} onDismiss={tap(() => dismiss(row.id))} />)}
    </ol>}
  </div>
}
