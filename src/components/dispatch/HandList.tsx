'use client'

/** The Hand list tab (D196). The old Dispatch list stays at its foot, closed (lead, ruling 4). */
export function HandList({ list }: { shown: boolean; list: React.ReactNode; onCount: (count: number) => void }) {
  return <details className="mt-6 rounded-card bg-surface p-4 min-[860px]:p-6"><summary className="cursor-pointer text-[15px] font-medium">All In progress orders</summary>{list}</details>
}
