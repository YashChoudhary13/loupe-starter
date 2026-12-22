import { describe, expect, it, vi } from 'vitest'
import { CourierError } from '@/lib/couriers/types'
import { addressKey } from '@/lib/slips/dtdc'
import { decideParcel } from '@/lib/slips/club'
import { printSlips } from '@/lib/slips/print'
import { renderSlipDocument } from '@/lib/slips/render'
import { gid, held, order, printWorld, sameAs, seedRow } from './helpers/print-world'

/** D225 (owner, 22 Dec 2026: Qimati10715 printed with a number and no label): a parcel Loupe booked prints with its courier's
 * label or waits; it never prints the plain header. Invented orders only. */
const X = 'X9000000001'
const late = () => new CourierError('unknown', 'DTDC did not answer in time.', 'TIMEOUT')
const run = (w: ReturnType<typeof printWorld>) => printSlips('desk', null, w.deps)
const doc = (o: Awaited<ReturnType<typeof run>>) => renderSlipDocument({ rows: o.rows, orders: o.orders, title: 't', printedBy: 'desk', printedAt: o.printedAt, backHref: '/' })
const waiting = async (more: ReturnType<typeof late>[] = []) => {
  const w = printWorld({ open: [order(1)], dtdc: { label: [late(), late(), late(), ...more] } })
  return { w, first: await run(w) }
}

describe('a slip never prints without its courier label', () => {
  it('one lost answer is asked again and the slip prints with its label', async () => {
    const w = printWorld({ open: [order(1)], dtdc: { label: [late()] } })
    const outcome = await run(w)
    expect(outcome).toMatchObject({ printed: 1, booked: { Qimati1: X }, red: [] })
    expect(doc(outcome)).toContain('<small>DST</small><b>C48</b>')
    expect(w.state.alerts).toEqual([])
  })
  it('no label after three tries: nothing prints, the number is kept, the owner hears once, and the next try prints it with the same number', async () => {
    const { w, first } = await waiting()
    expect(first).toMatchObject({ printed: 0, booked: { Qimati1: X } })
    expect(first.red).toEqual([{ name: 'Qimati1', reason: expect.stringContaining(`DTDC has not given the label of ${X}`) }])
    expect([w.row(1).strip.tracking?.number, w.state.cancels, w.state.reported]).toEqual([X, [], []])
    expect(w.pagesOf(1)[0]).toMatchObject({ state: 'red', red_kind: 'check', red_code: 'LABEL', booked_number: X })
    expect(w.state.alerts).toEqual([expect.objectContaining({ kind: 'courier_down', key: `label:${X}`, headline: 'DTDC label for 1 could not be read, so its slip is waiting.', orders: [1] })])
    w.advance(5 * 60_000)
    const second = await run(w)
    expect(second).toMatchObject({ printed: 1, red: [] })
    expect(doc(second)).toContain('<small>DST</small><b>C48</b>')
    expect(w.dtdc!.calls.book).toHaveLength(1)
    expect(w.row(1).strip.tracking).toMatchObject({ number: X, label: { dst: 'C48' } })
  })
  it('after the pickup hour, or after Retry, the same number still prints: no pickup check stands in its way', async () => {
    const { w } = await waiting()
    w.deps.pickedUp = vi.fn(async (_courier, numbers: readonly string[]) => new Map(numbers.map(n => [n, { state: 'unknown' as const }]))) as never
    Object.assign(w.pagesOf(1)[0]!, { state: 'queued', red_kind: null, red_code: null, red_since: null, next_try_at: null })
    w.advance(6.5 * 3_600_000) // 17:00 IST
    expect(await run(w)).toMatchObject({ printed: 1, red: [] })
    expect(w.dtdc!.calls.book).toHaveLength(1)
  })
  it('the address changes while it waits: the old number is cancelled and the slip prints with a new one, never the new address on the old number', async () => {
    const { w } = await waiting()
    const moved = order(1, {}, { address1: '9 New Road', zip: '400001' })
    w.state.open = [moved]; w.advance(5 * 60_000)
    const outcome = await run(w)
    expect(w.state.cancels).toEqual([expect.objectContaining({ number: X, reason: 'address' })])
    expect(outcome).toMatchObject({ printed: 1, booked: { Qimati1: 'X9000000002' }, red: [] })
    expect(w.row(1).strip.tracking).toMatchObject({ number: 'X9000000002', addressKey: addressKey(moved), label: { dst: 'C48' } })
    expect(new Set(w.dtdc!.calls.book.map(p => p.reference)).size).toBe(2)
  })
  it('two orders of one customer: one number for both, and each slip prints once with it', async () => {
    const w = printWorld({ open: [order(1), sameAs(1, 2)], decide: decideParcel, dtdc: { label: [late(), late(), late()] } })
    const first = await run(w)
    w.advance(5 * 60_000)
    const second = await run(w)
    expect(w.dtdc!.calls.book).toHaveLength(1); expect(w.state.cancels).toEqual([])
    expect([...first.rows, ...second.rows].map(row => row.order_number).sort()).toEqual([1, 2])
    expect(second.red).toEqual([]); expect(doc(second)).toContain('<small>DST</small><b>C48</b>')
    const live = [w.row(1), w.row(2)].map(row => [row.strip.tracking?.number || null, row.strip.ridesOn?.number ?? null])
    expect(live.flat().filter(Boolean)).toEqual([X, X])
  })
  it('held while it waits: the number is cancelled and the HOLD slip prints', async () => {
    const { w } = await waiting()
    w.state.open = [held(1)]; w.advance(5 * 60_000)
    const outcome = await run(w)
    expect(outcome).toMatchObject({ printed: 1, marks: { HOLD: 1 } })
    expect(w.state.cancels).toEqual([expect.objectContaining({ number: X, reason: 'hold' })])
  })
  it('the owner prints it with a roll sticker: the booked number is cancelled, so the parcel never has two', async () => {
    const { w } = await waiting([late(), late(), late()])
    Object.assign(w.pagesOf(1)[0]!, { state: 'queued', detail: { roll: true }, red_kind: null, red_code: null, red_since: null, next_try_at: null })
    const outcome = await run(w)
    expect(outcome.printed).toBe(1)
    expect(w.state.cancels).toEqual([expect.objectContaining({ number: X })])
    expect(doc(outcome)).toContain('ROLL STICKER'); expect(doc(outcome)).not.toContain(X)
  })
  it('an Order edited page of a slip that printed without its label reads the label and keeps it', async () => {
    const w = printWorld({ open: [order(1)] })
    seedRow(w, order(1), { carrier: 'DTDC', tracking: { number: 'X9000000055', addressKey: addressKey(order(1)), courier: 'DTDC' } })
    await w.store.queuePage({ orderId: gid(1), orderNumber: 1, kind: 'added', detail: { added: [{ title: 'Ring', sku: 'RS1', quantity: 1 }] } as never, by: 'desk' })
    const outcome = await run(w)
    expect(doc(outcome)).toContain('<small>DST</small><b>C48</b>')
    expect(w.row(1).strip.tracking?.label).toMatchObject({ dst: 'C48' })
  })
  it('a second box waits for its own label the same way', async () => {
    const w = printWorld({ open: [order(1)] })
    await run(w)
    w.dtdc!.answers.label.push(late(), late(), late())
    await w.store.queuePage({ orderId: gid(1), orderNumber: 1, kind: 'box', by: 'desk' })
    expect((await run(w)).red).toHaveLength(1)
    w.advance(5 * 60_000)
    const outcome = await run(w)
    expect(doc(outcome)).toContain('<small>DST</small><b>C48</b>')
    expect(w.dtdc!.calls.book).toHaveLength(2)
  })
})
