import 'server-only'
import type { ProofRead } from '@/lib/couriers'
import type { SlipStrip } from '@/lib/slips/types'
import { raiseAlert } from './alerts'
import { custodyReader } from './custody'
import { assignedNumber, liveNumbers } from './numbers'
import { istDay } from './day'

type Printed = { order_number: number; strip: SlipStrip }

/** Never issue another barcode or box against a parcel with evidence of movement.
 * A sticker without a Loupe number has no electronic label to duplicate here. */
export async function deskBlock(rows: readonly Printed[], action: 'box' | 'reprint', read?: ProofRead, alert = raiseAlert): Promise<string | null> {
  const entries = rows.flatMap(row => {
    const assigned = assignedNumber(row.strip)
    if (!assigned) return []
    const own = liveNumbers(row.strip)
    return (own.some(n => n.number === assigned.number) ? own : [assigned]).map(n => ({...n, order:row.order_number}))
  })
  if (!entries.length) return null
  const until = Date.now() + 30_000
  const inspect = read ?? custodyReader()
  for (const courier of new Set(entries.map(item => item.courier))) {
    const group = entries.filter(item => item.courier === courier)
    const numbers = [...new Set(group.map(item => item.number))]
    for (let i=0; i<numbers.length; i+=50) {
      const part = numbers.slice(i, i+50)
      const states = await inspect(courier, part, new Map(), until).catch(() => null)
      const blocked = part.find(number => states?.get(number)?.state !== 'unproven')
      if (!blocked) continue
      const orders = group.filter(item => item.number === blocked).map(item => item.order)
      const picked = states?.get(blocked)?.state === 'proven'
      const message = `Qimati${orders[0]}: ${courier} ${blocked}. ${picked ? 'Pickup recorded' : 'Pickup cannot be ruled out'}. ${action === 'box' ? 'No extra box booked' : 'Reprint stopped'}.`
      await alert({ kind: picked ? 'picked_up_while_cancelling' : 'cancel_failed', key: `desk:${action}:${courier}:${blocked}:${istDay(new Date())}`, headline: message, orders,
        lines: ['Check with the courier before changing this parcel. Do not resend.'] })
      return message
    }
  }
  return null
}
