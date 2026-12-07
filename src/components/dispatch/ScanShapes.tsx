import type { Shape } from '@/lib/dispatch/scan-look'

/** The outcome shapes of the fulfilment scan (screen draft): tick in a circle, triangle with !, octagon with ×, clock,
 * dash. The shape carries the answer as well as the colour and the word. */
const PATHS: Record<Shape, React.ReactNode> = {
  ok: <><circle cx="12" cy="12" r="10" /><path d="M7.5 12.5l3 3 6-6.5" /></>,
  look: <><path d="M12 3 2.5 20h19z" /><path d="M12 10v4.5M12 17.4v.1" /></>,
  stop: <><path d="M8 2.5h8L21.5 8v8L16 21.5H8L2.5 16V8z" /><path d="M9 9l6 6M15 9l-6 6" /></>,
  wait: <><circle cx="12" cy="12" r="10" /><path d="M12 7v5l3 2" /></>,
  dash: <><circle cx="12" cy="12" r="10" /><path d="M8 12h8" /></>,
}
export function ScanShape({ shape, className }: { shape: Shape; className: string }) {
  return <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" className={className}>{PATHS[shape]}</svg>
}
/** Three dots for a parcel being checked; still under reduced motion. */
export function CheckingDots({ className = '' }: { className?: string }) {
  return <span aria-hidden="true" className={`inline-flex gap-[5px] ${className}`}>{[0, 150, 300].map(delay => <i key={delay} style={{ animationDelay: `${delay}ms` }} className="h-[7px] w-[7px] rounded-full bg-current motion-safe:animate-pulse" />)}</span>
}
