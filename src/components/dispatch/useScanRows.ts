'use client'

import { useCallback, useRef, useState } from 'react'
import { normalizeTracking } from '@/lib/dispatch/carrier'
import type { ScanOutcome } from '@/lib/dispatch/scan'
import { lookOf } from '@/lib/dispatch/scan-look'
import { admits, CLUB_SENT, confirming, dismissed, GIVE_UP_MS, noAnswer, READ_TICK, refused, repeated, settled, SIGNAL, started, type ScanRow } from '@/lib/dispatch/scan-rows'
import { playQcTone } from '@/lib/qc/sound'

/** One scan or confirm against `/api/dispatch/scan`. A route, so several run at once (server actions queue per page). */
async function ask(code: string, confirm?: ScanOutcome['confirm']): Promise<ScanOutcome> {
  try {
    const response = await fetch('/api/dispatch/scan', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ code, confirm }), signal: AbortSignal.timeout(GIVE_UP_MS) })
    if (response.ok) return await response.json() as ScanOutcome
    const body = await response.json().catch(() => null) as { error?: string } | null
    return refused(code, body?.error ?? 'Loupe refused the scan.')
  } catch { return noAnswer(code) }
}

function signal(outcome: ScanOutcome): void {
  const tone = lookOf(outcome).tone // an answer the screen does not know sounds as a stop
  const { buzz, sound } = tone === 'green' && outcome.fulfilled > 1 ? CLUB_SENT : SIGNAL[tone]
  try { navigator.vibrate?.(buzz) } catch { /* unsupported */ }
  void playQcTone(sound)
}

/** The scan list's behaviour (D191): rows, scanning, the confirm tap. No markup here, so the look can change freely. */
export function useScanRows(onFulfilled: () => void) {
  const [rows, setRows] = useState<ScanRow[]>([])
  // Read synchronously by the handlers, so a scanner's next code is judged against every row already started.
  const current = useRef<ScanRow[]>([])
  const update = useCallback((next: ScanRow[]) => { current.current = next; setRows(next) }, [])
  const answer = useCallback(async (id: string, code: string, confirm?: ScanOutcome['confirm']) => {
    const outcome = await ask(code, confirm)
    update(settled(current.current, id, outcome, Date.now()))
    signal(outcome)
    if (outcome.fulfilled) onFulfilled()
  }, [onFulfilled, update])

  const seq = useRef(0)
  /** Takes one code. A code that is not taken is the same parcel scanned twice, which is harmless. */
  const scan = useCallback((raw: string) => {
    const code = normalizeTracking(raw)
    if (!code) return
    if (!admits(current.current, code, Date.now())) { update(repeated(current.current, code)); return }
    try { navigator.vibrate?.(READ_TICK) } catch { /* unsupported */ }
    const id = `scan-${++seq.current}` // not crypto.randomUUID: a phone on the office Wi-Fi over plain http has none
    update(started(current.current, id, code))
    void answer(id, code)
  }, [answer, update])
  const confirm = useCallback((id: string) => {
    const next = confirming(current.current, id)
    if (!next.ask) return
    update(next.rows)
    void answer(id, next.ask.code, next.ask.confirm)
  }, [answer, update])
  const dismiss = useCallback((id: string) => update(dismissed(current.current, id, Date.now())), [update])
  return { rows, scan, confirm, dismiss }
}
