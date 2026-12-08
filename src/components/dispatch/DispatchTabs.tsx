'use client'

import { useCallback, useState, useSyncExternalStore } from 'react'
import { HandList } from './HandList'
import { HoldList } from './HoldList'
import { DayView } from './DayView'
import { ScanPanel } from './ScanPanel'

/**
 * Dispatch's four parts as tabs of one page (D196, screen draft `fulfilment-ux/notes.md` section 1): a bottom bar on a
 * phone, a segmented control in the header on a laptop, in the same order on both. One route, so the camera is never
 * remounted: every tab stays mounted, Scan only pauses while another tab shows, and a number typed on the hand list
 * survives a look at Day. A phone opens on Scan, a laptop on Day (lead, 8 Dec); until the browser has said which it is,
 * CSS shows the right one, so the first paint never jumps. Each tab reads again whenever it is opened; the hand list and
 * the hold list also read at once, for their badges.
 */
export type Tab = 'scan' | 'hand' | 'hold' | 'day'
const TABS: readonly [Tab, string][] = [['scan', 'Scan'], ['hand', 'Hand list'], ['hold', 'Hold list'], ['day', 'Day']]
const WIDE = '(min-width: 860px)'
const ICON: Record<Tab, React.ReactNode> = {
  scan: <path d="M4 8V5a1 1 0 0 1 1-1h3M16 4h3a1 1 0 0 1 1 1v3M20 16v3a1 1 0 0 1-1 1h-3M8 20H5a1 1 0 0 1-1-1v-3M8 8v8M11 8v8M14 8v8M17 8v8" />,
  hand: <path d="M4 20h4L19 9l-4-4L4 16zM13.5 6.5l4 4" />,
  hold: <><rect x="4" y="4" width="16" height="16" rx="3" /><path d="M10 9v6M14 9v6" /></>,
  day: <><rect x="4" y="5" width="16" height="15" rx="2" /><path d="M4 10h16M9 3v4M15 3v4" /></>,
}
const onResize = (change: () => void) => { const query = window.matchMedia(WIDE); query.addEventListener('change', change); return () => query.removeEventListener('change', change) }
const focus = 'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ink'

export function DispatchTabs({ list }: { list: React.ReactNode }) {
  // null until the browser says how wide it is (and on the server): CSS alone shows Scan on a phone and Day on a laptop.
  const wide = useSyncExternalStore(onResize, () => window.matchMedia(WIDE).matches, () => null)
  const [chosen, setTab] = useState<Tab | null>(null)
  const tab: Tab | null = chosen ?? (wide === null ? null : wide ? 'day' : 'scan')
  const [badges, setBadges] = useState<{ hand?: number; hold?: boolean }>({})
  // Stable, and a no-op when nothing changed, so a tab's read never loops through the frame.
  const handCount = useCallback((hand: number) => setBadges(current => current.hand === hand ? current : { ...current, hand }), [])
  const wake = useCallback(() => setTab('scan'), [])
  const holdDue = useCallback((hold: boolean) => setBadges(current => current.hold === hold ? current : { ...current, hold }), [])
  /** Shown: the chosen tab, or before a choice the device's own first tab (`max`: phone, `min`: laptop). */
  const panel = (name: Tab) => tab ? (tab === name ? '' : 'hidden') : name === 'scan' ? 'min-[860px]:hidden' : name === 'day' ? 'hidden min-[860px]:block' : 'hidden'
  const current = (name: Tab, wide: boolean) => (tab ?? (wide ? 'day' : 'scan')) === name ? 'page' as const : undefined
  const badge = (name: Tab) => name === 'hand' && badges.hand ? <span className="inline-grid h-5 min-w-5 place-items-center rounded-full bg-amber px-1.5 text-[11px] font-bold text-[#1d1405]">{badges.hand}</span>
    : name === 'hold' && badges.hold ? <span aria-label="not checked" className="inline-grid h-5 min-w-5 place-items-center rounded-full bg-[#b3261e] text-[11px] font-bold text-white">!</span> : null

  return <section className="h-full overflow-auto px-3 pt-4 min-[860px]:px-8 min-[860px]:py-6">
    <header className="flex flex-wrap items-center justify-between gap-3">
      <h1 className="text-[26px] font-medium tracking-[-0.025em]">Dispatch</h1>
      <nav aria-label="Dispatch sections" className="hidden gap-0.5 rounded-pill bg-chip p-[3px] min-[860px]:flex">
        {TABS.map(([name, label]) => <button key={name} type="button" aria-current={current(name, true)} onClick={() => setTab(name)}
          className={`inline-flex min-h-10 items-center gap-[7px] rounded-pill px-[18px] text-[14px] font-semibold text-ink-soft aria-[current=page]:bg-ink aria-[current=page]:text-white ${focus}`}>{label}{badge(name)}</button>)}
      </nav>
    </header>
    <div className={panel('scan')}><ScanPanel active={tab === null || tab === 'scan'} onWake={wake} /></div>
    <div className={panel('hand')}><HandList shown={tab === 'hand'} list={list} onCount={handCount} /></div>
    <div className={panel('hold')}><HoldList shown={tab === 'hold'} onDue={holdDue} /></div>
    <div className={panel('day')}><DayView shown={tab === 'day'} /></div>
    <nav aria-label="Dispatch sections" className="sticky bottom-0 -mx-3 mt-4 grid grid-cols-4 gap-1 border-t border-line bg-surface px-2 pb-[calc(6px+env(safe-area-inset-bottom))] pt-1.5 min-[860px]:hidden">
      {TABS.map(([name, label]) => <button key={name} type="button" aria-current={current(name, false)} onClick={() => setTab(name)}
        className={`relative flex min-h-14 flex-col items-center justify-center gap-0.5 rounded-pill text-[13px] font-semibold text-ink-soft aria-[current=page]:bg-ink aria-[current=page]:text-white ${focus}`}>
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" className="h-[22px] w-[22px]">{ICON[name]}</svg>
        {label}{badge(name) && <span className="absolute right-[18%] top-1">{badge(name)}</span>}
      </button>)}
    </nav>
  </section>
}
