'use client'

import Link from 'next/link'
import { usePathname } from 'next/navigation'
import { useEffect, useState } from 'react'

import type { Operator } from '@/lib/auth/authorize'
import { FACE_KEYS, FACES, faceHome, owningFace, screenAllowed, type Face } from '@/lib/faces/faces'
import { LIVE_ACTIVITY_EVENT, restockCandidateDelta, type LiveActivityUpdate } from '@/lib/live/types'
import { cn } from '@/lib/utils'

import { LiveActivity } from '@/components/live/LiveActivity'

/**
 * Shared authenticated navigation for the operator workspace.
 *
 * Rendered once by the (shell) layout with the face the proxy chose (D136):
 * only that face's screens are listed, and an Apps switcher links the other
 * three. Those are links inside the app (D172): the screen on show decides the
 * face, so after a switch the menu, the name and the palette follow the path
 * while the address stays the one the page was opened on. Rendering once here also keeps it mounted across section
 * switches instead of remounting — which keeps the LiveActivity poller and
 * its cursor alive across navigation. The attention badge starts from the
 * server-rendered count and then follows the live heartbeat.
 */
type SectionKey = 'home' | 'console' | 'enhance' | 'find' | 'tracking' | 'identify' | 'restock' | 'demand' | 'workflows' | 'labels' | 'qc' | 'dispatch' | 'print'
type SectionHref = '/home' | '/console' | '/enhance' | '/find' | '/tracking' | '/identify' | '/restock' | '/demand' | '/workflows' | '/labels' | '/qc' | '/dispatch' | '/dispatch/print'

const ITEMS: readonly { key: SectionKey; href: SectionHref; label: string; icon: React.ReactNode }[] = [
  { key: 'home', href: '/home', label: 'Home', icon: <HomeIcon /> },
  { key: 'console', href: '/console', label: 'Console', icon: <SearchIcon /> },
  { key: 'enhance', href: '/enhance', label: 'Enhance', icon: <UploadIcon /> },
  { key: 'find', href: '/find', label: 'Find', icon: <SearchIcon /> },
  { key: 'identify', href: '/identify', label: 'Identify', icon: <SearchIcon /> },
  { key: 'restock', href: '/restock', label: 'Restock', icon: <ListIcon /> },
  { key: 'demand', href: '/demand', label: 'Demand', icon: <ListIcon /> },
  { key: 'tracking', href: '/tracking', label: 'Tracking', icon: <AlertIcon /> },
  { key: 'workflows', href: '/workflows', label: 'Workflows', icon: <PlayIcon /> },
  { key: 'labels', href: '/labels', label: 'Labels', icon: <ListIcon /> },
  { key: 'qc', href: '/qc', label: 'Order QC', icon: <ListIcon /> },
  { key: 'dispatch', href: '/dispatch', label: 'Dispatch', icon: <ListIcon /> },
  { key: 'print', href: '/dispatch/print', label: 'Print slips', icon: <ListIcon /> },
]

export function Sidebar({
  operator,
  face,
  initialAttentionCount,
  initialRestockCount = 0,
  collapsed,
  onToggle,
}: {
  operator: Operator
  face: Face | null
  initialAttentionCount: number
  /** D148: restock candidates waiting for a choice. Follows the live events after the first render. */
  initialRestockCount?: number
  collapsed: boolean
  onToggle: () => void
}) {
  const pathname = usePathname()
  const [attentionCount, setAttentionCount] = useState(initialAttentionCount)
  const [restockCount, setRestockCount] = useState(initialRestockCount)
  const badgeFor = (key: SectionKey) => {
    const count = key === 'tracking' ? attentionCount : key === 'restock' ? restockCount : 0
    return count > 0 ? count : null
  }

  useEffect(() => {
    const onLive = (event: Event) => {
      const update = (event as CustomEvent<LiveActivityUpdate>).detail
      if (update?.snapshot) {
        setAttentionCount(update.snapshot.attention)
        const delta = restockCandidateDelta(update.snapshot.events)
        if (delta !== 0) setRestockCount((count) => Math.max(0, count + delta))
      }
    }
    window.addEventListener(LIVE_ACTIVITY_EVENT, onLive)
    return () => window.removeEventListener(LIVE_ACTIVITY_EVENT, onLive)
  }, [])

  // The screen decides the face (D172). On a full page load the two agree, because the proxy sends a screen to its own host.
  const shown = face === null ? null : owningFace(pathname) ?? face
  // The palette hangs on <html data-face>, which the root layout renders once per page load.
  useEffect(() => { if (shown) document.documentElement.dataset.face = shown }, [shown])

  // The face's own screens only (every screen on a dev machine without FACE_DEV). The current one is the longest-prefix match.
  const items = ITEMS.filter((item) => screenAllowed(shown, item.href))
  const active = [...items].sort((a, b) => b.href.length - a.href.length).find((item) => pathname === item.href || pathname.startsWith(`${item.href}/`))?.key ?? items[0]?.key
  const brand = shown ? FACES[shown].label : 'Loupe'
  const others = shown ? FACE_KEYS.filter((key) => key !== shown) : []

  return (
    <>
      {/* Phone top bar: same destinations, horizontally scrollable; the desktop aside below is display:none here
          but stays mounted so its LiveActivity poller keeps the attention badge current. */}
      <header className="flex shrink-0 items-center gap-2 md:hidden">
        <div className="grid size-[30px] shrink-0 place-items-center rounded-[9px] bg-ink text-[14px] font-semibold text-white">{brand[0]}</div>
        <nav aria-label="Sections" className="flex min-w-0 flex-1 gap-1 overflow-x-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
          {items.map((item) => (
            <NavItem
              key={item.href}
              href={item.href}
              label={item.label}
              active={active === item.key}
              collapsed={false}
              compact
              icon={item.icon}
              badge={badgeFor(item.key)}
            />
          ))}
          {others.map((key) => (
            <IntentLink key={key} href={faceHome(key)} aria-label={`Open ${FACES[key].label}`} className="flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-pill border border-chip px-3 py-2 text-[12px] font-medium text-ink-soft">
              {FACES[key].label}
            </IntentLink>
          ))}
        </nav>
        <form action="/api/auth/signout" method="post" className="shrink-0">
          <button
            type="submit"
            title={`Sign out ${operator.email}`}
            aria-label="Sign out"
            className="grid size-8 place-items-center rounded-full bg-chip text-[12px] text-ink-soft transition-colors hover:bg-[#ebebeb]"
          >
            ⏻
          </button>
        </form>
      </header>
    <aside className="hidden min-h-0 flex-col gap-[22px] overflow-hidden px-1 pt-2 md:flex">
      <div className="flex flex-col gap-3">
        <div className={cn('flex items-center gap-2.5', collapsed ? 'justify-center' : 'px-3')}>
          <div className="grid size-[30px] shrink-0 place-items-center rounded-[9px] bg-ink text-[14px] font-semibold text-white">
            {brand[0]}
          </div>
          {collapsed ? null : (
            <span className="font-medium tracking-[-0.01em]">{brand}</span>
          )}
        </div>
        <button
          type="button"
          onClick={onToggle}
          title={collapsed ? 'Expand sidebar' : 'Collapse sidebar'}
          aria-label={collapsed ? 'Expand sidebar' : 'Collapse sidebar'}
          aria-expanded={!collapsed}
          className="flex min-h-11 w-full items-center justify-center gap-2 rounded-pill bg-chip px-2 text-[15px] font-medium text-ink transition-colors hover:bg-line focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ink"
        >
          <svg
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.8"
            className={cn('size-5 shrink-0 transition-transform duration-200', collapsed && 'rotate-180')}
            aria-hidden
          >
            <path d="M15 5l-7 7 7 7" />
          </svg>
          {!collapsed && <span>Collapse sidebar</span>}
        </button>
      </div>

      <nav className="flex flex-col gap-1">
        {collapsed ? null : (
          <div className="mb-2 px-3.5 text-[10px] uppercase tracking-[0.13em] text-muted-foreground">
            Workspace
          </div>
        )}
        {items.map((item) => (
          <NavItem
            key={item.href}
            href={item.href}
            label={item.label}
            active={active === item.key}
            collapsed={collapsed}
            icon={item.icon}
            badge={badgeFor(item.key)}
          />
        ))}
      </nav>

      {others.length > 0 ? (
        <nav aria-label="Apps" className="flex flex-col gap-1">
          {collapsed ? null : (
            <div className="mb-2 px-3.5 text-[10px] uppercase tracking-[0.13em] text-muted-foreground">Apps</div>
          )}
          {others.map((key) => (
            <IntentLink
              key={key}
              href={faceHome(key)}
              title={collapsed ? FACES[key].label : undefined}
              aria-label={`Open ${FACES[key].label}`}
              className={cn('flex items-center gap-3 rounded-pill font-medium text-ink-soft transition-colors duration-150 hover:bg-chip', collapsed ? 'justify-center px-0 py-2.5' : 'px-4 py-2.5')}
            >
              <span className="grid size-4 shrink-0 place-items-center rounded-[5px] bg-chip text-[10px] font-semibold" aria-hidden>{FACES[key].label[0]}</span>
              {collapsed ? null : FACES[key].label}
            </IntentLink>
          ))}
        </nav>
      ) : null}

      <LiveActivity />

      <form action="/api/auth/signout" method="post" className="mt-auto">
        {collapsed ? (
          <div className="flex flex-col items-center gap-2 pb-1">
            <div
              title={operator.email}
              className="size-[30px] rounded-full bg-gradient-to-br from-[#c9c9cf] to-[#8e8e93]"
            />
            <button
              type="submit"
              title="Sign out"
              aria-label="Sign out"
              className="grid size-7 place-items-center rounded-full bg-chip text-[12px] text-ink-soft transition-colors hover:bg-[#ebebeb]"
            >
              ⏻
            </button>
          </div>
        ) : (
          <div className="flex items-center gap-2.5 rounded-pill bg-surface p-2.5">
            <div className="size-[30px] shrink-0 rounded-full bg-gradient-to-br from-[#c9c9cf] to-[#8e8e93]" />
            <div className="min-w-0 flex-1">
              <div className="truncate text-[12px] font-medium">
                {operator.name ?? operator.email.split('@')[0]}
              </div>
              <div className="truncate text-[11px] leading-tight text-muted-foreground">
                {operator.email}
              </div>
            </div>
            <button
              type="submit"
              title="Sign out"
              aria-label="Sign out"
              className="grid size-7 shrink-0 place-items-center rounded-full bg-chip text-[12px] text-ink-soft transition-colors hover:bg-[#ebebeb]"
            >
              ⏻
            </button>
          </div>
        )}
      </form>
    </aside>
    </>
  )
}

function NavItem({
  href,
  label,
  active,
  collapsed,
  compact = false,
  icon,
  badge = null,
}: {
  href: SectionHref
  label: string
  active: boolean
  collapsed: boolean
  /** Phone top bar: one short pill per section, never wrapping. */
  compact?: boolean
  icon: React.ReactNode
  badge?: number | null
}) {
  return (
    <IntentLink
      href={href}
      title={collapsed ? label : undefined}
      aria-label={label}
      aria-current={active ? 'page' : undefined}
      className={cn(
        'relative flex items-center gap-3 rounded-pill font-medium transition-colors duration-150',
        compact ? 'shrink-0 gap-1.5 whitespace-nowrap px-3 py-2 text-[12px]' : collapsed ? 'justify-center px-0 py-2.5' : 'px-4 py-2.5',
        active ? 'bg-ink text-white' : 'text-ink-soft hover:bg-chip',
      )}
    >
      {icon}
      {collapsed ? null : label}
      {badge !== null ? (
        collapsed ? (
          <span
            className="absolute right-1.5 top-1.5 size-2 rounded-full bg-amber"
            aria-label={`${badge} needing attention`}
          />
        ) : (
          <span
            className={cn(
              'ml-auto grid h-[18px] min-w-[18px] place-items-center rounded-[9px] px-1 text-[10px] font-semibold',
              active ? 'bg-white text-ink' : 'bg-amber text-white',
            )}
          >
            {badge}
          </span>
        )
      ) : null}
    </IntentLink>
  )
}

function HomeIcon() {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" className="size-4 shrink-0 opacity-85" aria-hidden>
      <path d="M4 11l8-7 8 7" />
      <path d="M6 10v9h12v-9" />
    </svg>
  )
}

function SearchIcon() {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" className="size-4 shrink-0 opacity-85" aria-hidden>
      <circle cx="11" cy="11" r="7" />
      <path d="M20 20l-4.5-4.5" />
    </svg>
  )
}

function PlayIcon() {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" className="size-4 shrink-0 opacity-85" aria-hidden>
      <circle cx="12" cy="12" r="9" />
      <path d="M10 8.5v7l5.5-3.5z" />
    </svg>
  )
}

function AlertIcon() {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" className="size-4 shrink-0 opacity-85" aria-hidden>
      <path d="M12 8v5M12 16.5v.5" />
      <circle cx="12" cy="12" r="9" />
    </svg>
  )
}

function ListIcon() {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" className="size-4 shrink-0 opacity-85" aria-hidden>
      <path d="M4 6h16M4 12h10M4 18h13" />
    </svg>
  )
}

function UploadIcon() {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" className="size-4 shrink-0 opacity-85" aria-hidden>
      <path d="M12 16V4M7 9l5-5 5 5" />
      <path d="M4 16v3a1 1 0 0 0 1 1h14a1 1 0 0 0 1-1v-3" />
    </svg>
  )
}

/**
 * A menu link that reads its screen in full the moment the pointer or a finger lands on it (D174).
 *
 * A link normally prefetches only the loading frame of a screen whose data is live, so the data is asked for at the
 * click. A hand rests on a button for a moment before it presses: asking then means the click often finds the screen
 * ready. The full read is asked for only while the intent lasts, so screens nobody is reaching for cost nothing.
 */
function IntentLink(props: React.ComponentProps<typeof Link>) {
  const [intent, setIntent] = useState(false)
  return <Link {...props} prefetch={intent ? true : null} onMouseEnter={() => setIntent(true)} onMouseLeave={() => setIntent(false)} onTouchStart={() => setIntent(true)} onTouchEnd={() => setIntent(false)} onTouchCancel={() => setIntent(false)} />
}
