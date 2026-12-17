import { describe, expect, it } from 'vitest'
import { scanParcel } from '@/lib/dispatch/scan'
import { gid, rider, shopOrder, slip, world } from './helpers/scan-world'
import { by, X } from './helpers/scan-case'
import type { SlipLine, SlipPrintRow } from '@/lib/slips/types'
import type { DispatchOrderDetail } from '@/lib/dispatch/types'
import { slipLines } from '@/lib/flow/react'

// ED (lead, 8 Dec): an order edited after its slip printed carries `strip.edited: true` on its own slip row until a page
// writing its lines prints. Its added items are not in the box, so no door may send it; invented orders only.
const edited = (row: SlipPrintRow): SlipPrintRow => ({ ...row, strip: { ...row.strip, edited: true } })
const STOP = (n: number) => `Qimati${n} was edited after its slip printed. Its new slip has not printed yet. Open Print slips and press Print, then scan again. If nothing prints, wait 3 minutes and press Print again.`
const WAITS = 'Not sent: this parcel waits.'
const outcomes = (w: ReturnType<typeof world>) => w.events.filter(event => event.event === 'dispatch.scanned').map(event => event.detail.outcome)

describe('case A: an edited order that is not held stops the whole parcel, the last of the stops', () => {
  it('the carrier: red Stop, nothing sent, recorded as edited; once its page prints, the parcel goes', async () => {
    const row = edited(slip(7401, { number: X }))
    const w = world([shopOrder(7401)], [row])
    expect(await scanParcel(X, by, w.deps)).toMatchObject({ tone: 'red', title: 'Stop', say: STOP(7401) })
    expect(w.calls).toEqual([]); expect(outcomes(w)).toEqual(['edited'])
    delete row.strip.edited
    expect(await scanParcel(X, by, w.deps)).toMatchObject({ title: 'Fulfilled' }); expect(w.calls).toEqual(['fulfil fo7401'])
  })
  it('a listed partner: the whole parcel stops, the carrier is not sent either', async () => {
    const w = world([shopOrder(7400), shopOrder(7401)], [slip(7400, { number: X }, [[7401, 'In progress']]), edited(slip(7401, null))])
    const outcome = await scanParcel(X, by, w.deps)
    expect(outcome).toMatchObject({ tone: 'red', say: STOP(7401) })
    expect(outcome.lines).toEqual([{ orderName: 'Qimati7400', tone: 'plain', say: WAITS }])
    expect(w.calls).toEqual([])
  })
  it('a rider: the whole parcel stops', async () => {
    const w = world([shopOrder(7400), shopOrder(7402)], [slip(7400, { number: X }), edited(rider(7402, 7400, X))])
    expect(await scanParcel(X, by, w.deps)).toMatchObject({ tone: 'red', say: STOP(7402) }); expect(w.calls).toEqual([])
  })
  it('also a partner the scan would not send: its own courier, or taken out by a slip (Print clears it)', async () => {
    const own = world([shopOrder(7400), shopOrder(7401)], [slip(7400, { number: X }, [[7401, 'In progress']]), edited(slip(7401, null, [], 'Speed Post'))])
    expect(await scanParcel(X, by, own.deps)).toMatchObject({ tone: 'red', say: STOP(7401) })
    const taken = edited(rider(7402, 7400, X))
    const out = world([shopOrder(7400), shopOrder(7402)], [slip(7400, { number: X }), { ...taken, strip: { ...taken.strip, takenOut: { order: 7400, number: X } } }])
    expect(await scanParcel(X, by, out.deps)).toMatchObject({ tone: 'red', say: STOP(7402) })
    expect([...own.calls, ...out.calls]).toEqual([])
  })
  it('an older order held at print whose hold staff lifted (its released page waits): the whole parcel stops', async () => {
    const w = world([shopOrder(7401), shopOrder(7390, 'OPEN')], [slip(7401, { number: X }, [[7390, 'HOLD']]), edited(slip(7390, null))])
    expect(await scanParcel(X, by, w.deps)).toMatchObject({ tone: 'red', say: STOP(7390) }); expect(w.calls).toEqual([])
  })
  it('last of the stops: a typed row, or the carrier\'s own stop, keeps its words', async () => {
    const typed = world([shopOrder(7400), shopOrder(7401)], [slip(7400, { number: X }, [[7401, 'In progress']]), edited(slip(7401, null))])
    typed.stage('X9999999', [7401])
    expect((await scanParcel(X, by, typed.deps)).say).toBe('Qimati7401 has X9999999 typed under All In progress orders at the foot of the Hand list. Clear it there first, then scan again.')
    const archived = world([shopOrder(7401, 'IN_PROGRESS', { closed: true })], [edited(slip(7401, { number: X }))])
    expect((await scanParcel(X, by, archived.deps)).say).toBe('Qimati7401 is archived in Shopify. Do not send this parcel; ask the owner.')
  })
  it('the confirm tap reads again: a flag set after the sheet stops the tap, nothing sent', async () => {
    const partner = slip(7401, null)
    const w = world([shopOrder(7400), shopOrder(7401)], [slip(7400, { number: X }, [[7401, 'In progress']]), partner])
    const sheet = await scanParcel(X, by, w.deps)
    expect(sheet).toMatchObject({ title: 'Confirm', sends: 2 })
    partner.strip.edited = true
    expect(await scanParcel(X, by, w.deps, sheet.confirm)).toMatchObject({ tone: 'red' }); expect(w.calls).toEqual([])
  })
  it('a parcel that already left: a rescan says so and sends nothing, flag or not', async () => {
    const row = slip(7401, { number: X })
    const w = world([shopOrder(7401)], [row])
    await scanParcel(X, by, w.deps)
    row.strip.edited = true
    expect(await scanParcel(X, by, w.deps)).toMatchObject({ title: 'Already fulfilled' }); expect(w.calls).toEqual(['fulfil fo7401'])
  })
  it('a partner already fulfilled with this number (by hand), edited since: done here, its flag does not hold back the carrier', async () => {
    const done = shopOrder(7401, 'CLOSED', { fulfillments: [{ id: 'f1', status: 'SUCCESS', tracking: [{ company: 'DTDC', number: X }] }] })
    done.fulfillmentOrders.push({ id: 'fo7401b', status: 'IN_PROGRESS', canFulfil: true, remaining: 1, locationId: 'loc1', complete: true })
    const w = world([shopOrder(7400), done], [slip(7400, { number: X }, [[7401, 'In progress']]), edited(slip(7401, null))])
    expect(await scanParcel(X, by, w.deps)).toMatchObject({ title: 'Fulfilled' }); expect(w.calls).toEqual(['fulfil fo7400'])
  })
  it('a number that is not an X number: "Send as usual" becomes the stop, without reading Shopify', async () => {
    const w = world([shopOrder(7401)], [edited(slip(7401, { number: 'D1017550054' }))])
    let reads = 0; const read = w.deps.readOrder; w.deps.readOrder = id => { reads++; return read(id) }
    expect(await scanParcel('D1017550054', by, w.deps)).toMatchObject({ tone: 'red', say: STOP(7401) })
    expect(reads).toBe(0); expect(outcomes(w)).toEqual(['edited'])
  })
})

describe('not a stop: the flagged order is left by its own line and the rest of the parcel goes', () => {
  const sendsOnly = async (w: ReturnType<typeof world>, line: { orderName: string; tone: string; say: string }) => {
    const sheet = await scanParcel(X, by, w.deps)
    expect(sheet.lines[1]).toEqual(line)
    expect(await scanParcel(X, by, w.deps, sheet.confirm)).toMatchObject({ title: 'Fulfilled', fulfilled: 1 })
    expect(w.calls).toEqual(['fulfil fo7400'])
  }
  it('case B: an older order held at print, still held and edited, is never released', async () => {
    const w = world([shopOrder(7400), shopOrder(7390, 'ON_HOLD')], [slip(7400, { number: X }, [[7390, 'HOLD']]), edited(slip(7390, null))])
    await sendsOnly(w, { orderName: 'Qimati7390', tone: 'red', say: 'Qimati7390 was edited while on hold. Loupe leaves it; take its items out of this parcel. It goes when staff lift its hold.' })
    expect(w.releaseHolds).not.toHaveBeenCalled()
  })
  it('cancelled: its own line', async () => {
    const w = world([shopOrder(7400), shopOrder(7401, 'IN_PROGRESS', { cancelledAt: '2026-12-08T05:00:00Z' })], [slip(7400, { number: X }, [[7401, 'In progress']]), edited(slip(7401, null))])
    await sendsOnly(w, { orderName: 'Qimati7401', tone: 'red', say: 'Qimati7401 is cancelled. Take its items out of the parcel.' })
  })
  it('not fully paid (held, R1.3): today\'s red line, unchanged', async () => {
    const w = world([shopOrder(7400), shopOrder(7401, 'IN_PROGRESS', { financialStatus: 'PARTIALLY_PAID' })], [slip(7400, { number: X }, [[7401, 'In progress']]), edited(slip(7401, null))])
    await sendsOnly(w, { orderName: 'Qimati7401', tone: 'red', say: 'Qimati7401 is no longer fully paid (partially paid). Take its items out of the parcel.' })
  })
  it('put on hold after the slip printed: its own true words', async () => {
    const w = world([shopOrder(7400), shopOrder(7401, 'ON_HOLD')], [slip(7400, { number: X }, [[7401, 'In progress']]), edited(slip(7401, null))])
    await sendsOnly(w, { orderName: 'Qimati7401', tone: 'red', say: 'Qimati7401 was put on hold after the slip printed (on hold in Shopify). Take its items out of the parcel.' })
  })
  it('a newer order held at print and still held, or not fully paid: its own amber line (held now is never a stop)', async () => {
    const held = world([shopOrder(7400), shopOrder(7401, 'ON_HOLD')], [slip(7400, { number: X }, [[7401, 'HOLD']]), edited(slip(7401, null))])
    const NEWER = 'Qimati7401 was on hold when this slip printed and is newer than this parcel; it has its own slip. Loupe leaves it unfulfilled.'
    await sendsOnly(held, { orderName: 'Qimati7401', tone: 'amber', say: NEWER })
    const unpaid = world([shopOrder(7400), shopOrder(7401, 'IN_PROGRESS', { financialStatus: 'PENDING' })], [slip(7400, { number: X }, [[7401, 'HOLD']]), edited(slip(7401, null))])
    await sendsOnly(unpaid, { orderName: 'Qimati7401', tone: 'amber', say: NEWER })
  })
  it('not In progress and not held at print: no page comes for it, so no stop that Print could never clear', async () => {
    const w = world([shopOrder(7400), shopOrder(7401, 'OPEN')], [slip(7400, { number: X }, [[7401, 'In progress']]), edited(slip(7401, null))])
    await sendsOnly(w, { orderName: 'Qimati7401', tone: 'amber', say: 'Qimati7401 is not In progress in Shopify. Loupe leaves it unfulfilled.' })
  })
})

// ED2: an order whose lines as just read differ from the lines its slip stored, with or without the flag.
const piece = (sku: string, units: number, title = 'Ring'): SlipLine => ({ title, variantTitle: null, sku, quantity: units, unfulfilledQuantity: units, requiresShipping: true, imageUrl: null })
const PRINTED = [piece('RS1', 2)]
/** Its slip stored what it printed; Shopify now reads `now`. */
const stored = (row: SlipPrintRow, lines: SlipLine[] = PRINTED) => ({ ...row, lines: slipLines({ lines }) })
const reads = (order: DispatchOrderDetail, now: SlipLine[], complete = true): DispatchOrderDetail => ({ ...order, lines: now, linesComplete: complete })
const ADDED = [piece('RS1', 2), piece('CH9', 1, 'Chain')]

describe('the invariant: no scan sends an order edited since its slip printed, by the flag or by its lines', () => {
  // Every state a partner can be in, edited, beside a clean carrier; and the carrier edited beside each. Whatever the
  // answer, after the sheet and the tap no edited order has a fulfilment or a hold release.
  const states: [string, () => ReturnType<typeof shopOrder>, [number, string], (row: SlipPrintRow) => SlipPrintRow][] = [
    ['in progress', () => shopOrder(7401), [7401, 'In progress'], row => row],
    ['held at print, still held', () => shopOrder(7401, 'ON_HOLD'), [7401, 'HOLD'], row => row],
    ['held at print, lifted', () => shopOrder(7401, 'OPEN'), [7401, 'HOLD'], row => row],
    ['held after print', () => shopOrder(7401, 'ON_HOLD'), [7401, 'In progress'], row => row],
    ['unpaid', () => shopOrder(7401, 'IN_PROGRESS', { financialStatus: 'PENDING' }), [7401, 'In progress'], row => row],
    ['not in progress', () => shopOrder(7401, 'OPEN'), [7401, 'In progress'], row => row],
    ['own courier', () => shopOrder(7401), [7401, 'In progress'], row => ({ ...row, strip: { ...row.strip, carrier: 'Speed Post' } })],
    ['taken out', () => shopOrder(7401), [7401, 'In progress'], row => ({ ...row, strip: { ...row.strip, takenOut: { order: 7402, number: X } } })],
  ]
  for (const [name, order, listed, shape] of states) {
    for (const flagged of ['partner', 'carrier'] as const) for (const how of ['flag', 'lines'] as const) {
      it(`${flagged} edited (${how}), partner ${name}`, async () => {
        // The partner is older than the carrier (7401 < 7402), so a hold at print is the R7.8 case.
        const carrier = stored(slip(7402, { number: X }, [listed])), partner = stored(shape(slip(7401, null)))
        const mark = (row: typeof carrier) => (how === 'flag' ? edited(row) : row)
        const fresh = (o: DispatchOrderDetail, mine: boolean) => reads(o, mine && how === 'lines' ? ADDED : PRINTED)
        const w = world([fresh(shopOrder(7402), flagged === 'carrier'), fresh(order(), flagged === 'partner')], [flagged === 'carrier' ? mark(carrier) : carrier, flagged === 'partner' ? mark(partner) : partner])
        const sheet = await scanParcel(X, by, w.deps)
        if (sheet.confirm) await scanParcel(X, by, w.deps, sheet.confirm)
        const sent = (n: number) => w.calls.some(call => call.endsWith(`fo${n}`))
        expect(sent(flagged === 'carrier' ? 7402 : 7401)).toBe(false)
        if (flagged === 'partner') expect(w.releaseHolds).not.toHaveBeenCalled()
        expect(w.shop.get(gid(flagged === 'carrier' ? 7402 : 7401))!.fulfillments).toEqual([])
      })
    }
  }
})

describe('ED2: the scan compares the lines itself, with the watcher\'s own rule', () => {
  it('an edit with no flag yet: on the carrier, the whole parcel stops', async () => {
    const w = world([reads(shopOrder(7401), ADDED)], [stored(slip(7401, { number: X }))])
    expect(await scanParcel(X, by, w.deps)).toMatchObject({ tone: 'red', say: STOP(7401) }); expect(w.calls).toEqual([])
    expect(outcomes(w)).toEqual(['edited'])
  })
  it('on a rider, and on a traveller the slip lists: the whole parcel stops', async () => {
    const ride = world([reads(shopOrder(7400), PRINTED), reads(shopOrder(7402), ADDED)], [stored(slip(7400, { number: X })), stored(rider(7402, 7400, X))])
    expect(await scanParcel(X, by, ride.deps)).toMatchObject({ tone: 'red', say: STOP(7402) })
    const listed = world([reads(shopOrder(7400), PRINTED), reads(shopOrder(7401), ADDED)], [stored(slip(7400, { number: X }, [[7401, 'In progress']])), stored(slip(7401, null))])
    expect(await scanParcel(X, by, listed.deps)).toMatchObject({ tone: 'red', say: STOP(7401) })
    expect([...ride.calls, ...listed.calls]).toEqual([])
  })
  it('a piece taken off, and an equal-count swap (one piece for another): both caught', async () => {
    const off = world([reads(shopOrder(7401), [piece('RS1', 1)])], [stored(slip(7401, { number: X }))])
    expect((await scanParcel(X, by, off.deps)).say).toBe(STOP(7401))
    const swap = world([reads(shopOrder(7401), [piece('RS2', 2)])], [stored(slip(7401, { number: X }))])
    expect((await scanParcel(X, by, swap.deps)).say).toBe(STOP(7401))
  })
  it('a held older order whose lines changed, no flag: the R7.8 release is refused, the rest goes', async () => {
    const w = world([reads(shopOrder(7400), PRINTED), reads(shopOrder(7390, 'ON_HOLD'), ADDED)], [stored(slip(7400, { number: X }, [[7390, 'HOLD']])), stored(slip(7390, null))])
    const sheet = await scanParcel(X, by, w.deps)
    expect(sheet.lines[1]).toEqual({ orderName: 'Qimati7390', tone: 'red', say: 'Qimati7390 was edited while on hold. Loupe leaves it; take its items out of this parcel. It goes when staff lift its hold.' })
    await scanParcel(X, by, w.deps, sheet.confirm); expect(w.calls).toEqual(['fulfil fo7400']); expect(w.releaseHolds).not.toHaveBeenCalled()
  })
  it('lines that match and no flag: the parcel goes', async () => {
    const w = world([reads(shopOrder(7401), [piece('RS1', 1), piece('RS1', 1)])], [stored(slip(7401, { number: X }))])
    expect(await scanParcel(X, by, w.deps)).toMatchObject({ title: 'Fulfilled' }); expect(w.calls).toEqual(['fulfil fo7401'])
  })
  it('allows a legacy slip with no stored lines but stops incomplete Shopify reads at the page cap', async () => {
    const old = world([reads(shopOrder(7401), ADDED)], [slip(7401, { number: X })])
    expect(await scanParcel(X, by, old.deps)).toMatchObject({ title: 'Fulfilled' })
    const cut = world([reads(shopOrder(7401), ADDED, false)], [stored(slip(7401, { number: X }))])
    expect((await scanParcel(X, by, cut.deps)).say).toMatch(/too large/)
    expect(cut.fulfil).not.toHaveBeenCalled()
    const cutFlagged = world([reads(shopOrder(7401), PRINTED, false)], [edited(stored(slip(7401, { number: X })))])
    expect((await scanParcel(X, by, cutFlagged.deps)).say).toMatch(/too large/)
  })
  it('a carrier already fulfilled with this number reads no unfulfilled lines: not an edit, its partner still goes', async () => {
    const sent = reads(shopOrder(7400, 'CLOSED', { fulfillments: [{ id: 'f1', status: 'SUCCESS', tracking: [{ company: 'DTDC', number: X }] }] }), [{ ...piece('RS1', 2), unfulfilledQuantity: 0 }])
    const w = world([sent, reads(shopOrder(7401), PRINTED)], [stored(slip(7400, { number: X }, [[7401, 'In progress']])), stored(slip(7401, null))])
    const sheet = await scanParcel(X, by, w.deps)
    expect(sheet.confirm?.lines).toEqual([{ orderId: gid(7400), kind: 'already' }, { orderId: gid(7401), kind: 'fulfil' }])
    expect(await scanParcel(X, by, w.deps, sheet.confirm)).toMatchObject({ title: 'Fulfilled', fulfilled: 1 }); expect(w.calls).toEqual(['fulfil fo7401'])
  })
  it('a cancelled order\'s lines are never compared: its own line rules, the rest goes', async () => {
    const w = world([reads(shopOrder(7400), PRINTED), reads(shopOrder(7401, 'IN_PROGRESS', { cancelledAt: '2026-12-08T05:00:00Z' }), [])], [stored(slip(7400, { number: X }, [[7401, 'In progress']])), stored(slip(7401, null))])
    const sheet = await scanParcel(X, by, w.deps)
    expect(sheet.lines[1]).toMatchObject({ tone: 'red', say: 'Qimati7401 is cancelled. Take its items out of the parcel.' })
    await scanParcel(X, by, w.deps, sheet.confirm); expect(w.calls).toEqual(['fulfil fo7400'])
  })
})
