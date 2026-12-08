'use client'

import { useState, useTransition } from 'react'
import { Button } from '@/components/ui/button'
import { markPickupBookedAction } from '../pickup-actions'
import type { PickupToday } from '@/lib/flow/morning'

/** R6.8 (D200): on a day with Delhivery bookings, one button to say the pickup is booked on Delhivery One. */
export function PickupMark({ today, markedAt }: { today: PickupToday; markedAt: string | null }) {
  const [said, setSaid] = useState<string | null>(null), [busy, start] = useTransition()
  if (!today.parcels) return null
  const text = said ?? (today.mark ? `Delhivery pickup marked by ${today.mark.by}${markedAt ? ` at ${markedAt}` : ''}.` : `Delhivery: ${today.parcels} parcel${today.parcels === 1 ? '' : 's'} booked today. Book the pickup on Delhivery One, then press the button.`)
  return (
    <div className="mx-auto flex max-w-5xl items-center gap-3 px-4 pt-3 text-sm">
      <span>{text}</span>
      {!today.mark && !said && <Button size="sm" disabled={busy} onClick={() => start(async () => setSaid((await markPickupBookedAction(today.day)).message))}>Delhivery pickup booked today</Button>}
    </div>
  )
}
