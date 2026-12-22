import type { Courier, CourierId, CourierLabel, Couriers } from '@/lib/couriers/types'
import { printedNumber } from './render'
import type { DocumentPage, SlipDocumentRow, SlipStrip } from './types'

/**
 * D225 (owner, 22 Dec 2026: Qimati10715 printed with a number and no label): a parcel Loupe booked goes to paper with its
 * courier's label or not at all. The print queue waits red for it (`book.ts`), and both reprints read a missing one again.
 */
/** A label is read up to three times, 2 s apart (D216 for Delhivery, D225 for DTDC too); each read waits at most 10 s. */
export const LABEL_TRIES = 3
export const LABEL_PAUSE_MS = 2_000
export async function readLabel(courier: Courier, number: string, sleep: (ms: number) => Promise<void>, deadline: number): Promise<CourierLabel | null> {
  for (let tries = 1; ; tries++) {
    try { return await courier.label(number) } catch (cause) { console.error('label not read', courier.id, number, cause instanceof Error ? cause.message : 'No answer.') }
    if (tries >= LABEL_TRIES || Date.now() >= deadline) return null
    await sleep(LABEL_PAUSE_MS)
  }
}

/** The number this page prints without its label; null when it has one or needs none (a rider, HOLD, roll sticker, D tracking,
 * a courier Loupe does not book). A row from before the print queue (no `courier`) reprints as it did. */
export function missingLabel(strip: SlipStrip, page?: DocumentPage): { courier: CourierId; number: string } | null {
  const printed = printedNumber(strip, page)
  if (!printed || printed.rides !== null || printed.label || (printed.number === strip.tracking?.number && !strip.tracking.courier)) return null
  return { courier: printed.courier, number: printed.number }
}
/** The strip with the label beside its number, be it the parcel's own, a further box's or a re-send's. */
export function putLabel(strip: SlipStrip, number: string, label: CourierLabel): SlipStrip {
  const on = <T extends { number: string }>(item: T): T => (item.number === number ? { ...item, label } : item), t = strip.tracking!
  return { ...strip, tracking: { ...on(t), ...(t.boxes ? { boxes: t.boxes.map(on) } : {}), ...(t.resent ? { resent: t.resent.map(on) } : {}) } }
}

export type LabelRead = (courier: CourierId, number: string) => Promise<CourierLabel>
export const labelReader = (live: Couriers): LabelRead => async (id, number) => {
  const courier = live[id]
  if (!courier) throw new Error(`${id} is not set up.`)
  return courier.label(number)
}
/** A stored slip to print again, its missing label read now; null when the courier does not give it.
 * ponytail: the label read here is not saved on the row, so the next reprint asks once more. */
export async function withLabel<R extends Pick<SlipDocumentRow, 'strip' | 'page'>>(row: R, read: LabelRead): Promise<R | null> {
  const lacks = missingLabel(row.strip, row.page)
  if (!lacks) return row
  const label = await read(lacks.courier, lacks.number).catch(cause => { console.error('label not read', lacks.courier, lacks.number, cause instanceof Error ? cause.message : 'No answer.'); return null })
  return label && { ...row, strip: putLabel(row.strip, lacks.number, label) }
}
