import { describe, expect, it } from 'vitest'
import { react, type FlowOrder, type Traveller, type WatchRow } from '@/lib/flow/react'
import { cancelledUnsent, carrierNumbers, handRows, WAITING_STATES } from '@/lib/flow/summary'
import { decideParcel } from '@/lib/slips/club'
import { heldNow, num } from '@/lib/slips/plan'
import { NothingToPrint, type PrintOutcome } from '@/lib/slips/print'
import type { SlipOrder } from '@/lib/slips/types'
import { onHold, print, rows, swap, words, type World } from './helpers/club-world'
import { gid, order, printWorld, T0 } from './helpers/print-world'

/**
 * HM (the lead, 8 Dec): a page by hand stores what it says about its own parcel and nothing else: `parcelOf`, the parcel
 * its order is in by that page, and `with`, who the page says is in it. F reads the statement. Invented orders only.
 */
const GJ = { city: 'Ahmedabad', provinceCode: 'GJ', zip: '380001' } // Tirupati: a parcel numbered by hand
const who = (base: number, place = GJ) => (n: number): SlipOrder => ({ ...order(n), phone: order(base, {}, place).phone, shippingAddress: order(base, {}, place).shippingAddress })
const lifted = (o: SlipOrder): SlipOrder => ({ ...o, fulfillmentStatus: 'IN_PROGRESS', fulfillmentOrders: [{ id: `fo${num(o.name)}`, status: 'IN_PROGRESS', holdReasons: [] }] })
const flow = (o: SlipOrder): FlowOrder => ({ ...o, cancelledAt: o.cancelledAt ?? null, closed: false, fulfillments: [] })
/** The hand list as Dispatch loads it (GAP3, ASK 1, ASK 2). */
const hand = (w: World) => {
  const open = rows(w).filter(r => w.state.open.some(o => o.id === r.order_id)), named = carrierNumbers(open, new Set(open.map(r => r.order_number)))
  const gone = rows(w).filter(r => named.includes(r.order_number) && w.state.other.some(o => o.id === r.order_id && cancelledUnsent(o)))
  return handRows(w.state.open, [...open, ...gone] as never, [...w.state.pages.values()] as never, w.state.now)
}
const listed = (w: World) => hand(w).map(h => [h.orderName, h.travelsWith, h.held])
/** The watcher's pass over `n` (react on its row and the rows two levels round it), its pages in B's queue. */
async function tick(w: World, n: number) {
  const all = rows(w), withOf = (m: number) => (all.find(r => r.order_number === m)?.strip.with ?? []).map(i => i.number)
  const find = (m: number) => [...w.state.open, ...w.state.other].find(y => num(y.name) === m)
  const travellers = [...new Set([...withOf(n), ...withOf(n).flatMap(withOf)])].filter(m => m !== n).flatMap((m): Traveller[] => {
    const r = all.find(x => x.order_number === m), y = find(m)
    return r ? [{ order_id: r.order_id, order_number: m, held_at: (r as unknown as { held_at: string | null }).held_at ?? null, mark: r.mark, strip: r.strip, order: y ? flow(y) : null }] : []
  })
  for (const a of react({ ...(w.row(n) as unknown as WatchRow), riders: [], travellers }, flow(find(n)!), w.state.now, { compareFrom: T0.toISOString(), officeClosed: false })) {
    if (a.do === 'queue') await w.store.queuePage({ orderId: a.order?.id ?? gid(n), orderNumber: a.order?.number ?? n, kind: a.kind, by: 'order-watch' })
    if (a.do === 'held') Object.assign(w.row(n), { held_at: a.at })
  }
}
const hold = async (w: World, n: number) => { swap(w, n, onHold); await tick(w, n) }
const release = async (w: World, n: number) => { swap(w, n, lifted); await tick(w, n) }
const later = async (w: World) => { w.advance(60_000); return print(w) }

/** D228: a box of its own also names the customer's other open boxes of its courier; the records above it stay apart. */
const beside = (ns: string) => `Same customer as ${ns}. If ${/and/.test(ns) ? 'those parcels are' : 'that parcel is'} still here, send ${/and/.test(ns) ? 'all' : 'both'} in one parcel.`

describe('HM (lead): an heir takes the old carrier\'s parcel only (review-c\'s probe HM, fuzz seed 549)', () => {
  it('7402 released into 7405\'s parcel while 7407 prints as a box of its own; 7405 held: 7402 carries 7405\'s parcel, 7407 is untouched, two rows', async () => {
    const mk = who(7400), w = printWorld({ open: [onHold(mk(7401)), onHold(mk(7402)), mk(7405), mk(7406)], decide: decideParcel })
    await print(w) // 7405 carries 7406; 7401 and 7402 held
    await release(w, 7402); w.state.open.push(mk(7407)); await later(w)
    expect([words(w, 7402), words(w, 7407), w.row(7402).strip.with.map(i => i.number)]).toEqual(['Goes in 7405\'s parcel. Also in it: 7406. Stays out until staff lift its hold: 7401.',
      `Carries the parcel. Stays out until staff lift its hold: 7401. ${beside('7402, 7405 and 7406')}`, [7401, 7405, 7406]]) // 7402 stores its parcel: no 7407
    const box = words(w, 7407)
    await hold(w, 7405); await later(w)
    expect([words(w, 7402), words(w, 7407), listed(w)]).toEqual([`Carries the parcel. Also in this parcel: 7406. Stay out until staff lift their holds: 7401, 7405 (take it out of this parcel). ${beside('7407')}`, box,
      [['Qimati7402', ['Qimati7406'], ['Qimati7401', 'Qimati7405']], ['Qimati7407', [], []]]])
  })
})

describe('HM (lead): a carrier\'s page restates only its own box: a stated, not held order of another box never (c)', () => {
  it('7407 and 7408 print as boxes of their own beside 7405\'s; 7407 held and released, then 7405 held: each page restates its own box only', async () => {
    const mk = who(7400), w = printWorld({ open: [onHold(mk(7401)), onHold(mk(7402)), mk(7405), mk(7406)], decide: decideParcel })
    await print(w) // 7405 carries 7406
    await release(w, 7402); w.state.open.push(mk(7407), mk(7408)); await later(w) // 7402 joins 7405's parcel; 7407, 7408 alone
    const statement = (ns: number[]) => ns.map(n => { const s = w.row(n).strip; return [n, s.parcelOf, s.with.map(i => i.number), s.words] })
    const others = statement([7402, 7405, 7406, 7408])
    await hold(w, 7407); await release(w, 7407); await later(w) // 7407's released page, as carrier of its own box
    expect([words(w, 7407), w.row(7407).strip.parcelOf, statement([7402, 7405, 7406, 7408])]).toEqual([`Carries the parcel. Stays out until staff lift its hold: 7401. ${beside('7402, 7405, 7406 and 7408')}`, 7407, others])
    const mine = statement([7407, 7408])
    await hold(w, 7405); await later(w) // the heir 7402's page takes over 7405's box, and only it
    expect([statement([7407, 7408]), listed(w)]).toEqual([mine, [['Qimati7402', ['Qimati7406'], ['Qimati7401', 'Qimati7405']], ['Qimati7407', [], []], ['Qimati7408', [], []]]])
  })
})

describe('HM (lead): a page that decides nothing leaves its order where its statement puts it (review-c\'s fuzz seed 833)', () => {
  it('a carrier with an older traveller (point 24) prints an Order edited page: the parcel stays as it is', async () => {
    const mk = who(7400), w = printWorld({ open: [onHold(mk(7401)), mk(7402), mk(7403)], decide: decideParcel })
    await print(w) // 7402 carries 7403; 7401 held in it
    await release(w, 7401); await later(w) // 7401 goes in 7402's parcel: 7402's list now names an older order going
    swap(w, 7402, o => ({ ...o, lines: [...o.lines, { title: 'Earrings', variantTitle: null, sku: 'ER1', quantity: 1, unfulfilledQuantity: 1, requiresShipping: true, imageUrl: null }] }))
    await tick(w, 7402)
    expect((await later(w)).rows.map(r => `${r.order_number} ${r.page?.kind}`)).toEqual(['7402 added'])
    expect([words(w, 7402), w.row(7402).strip.with.map(i => i.number), words(w, 7401), words(w, 7403), listed(w)]).toEqual(['Carries the parcel. Also in this parcel: 7401, 7403.', [7401, 7403],
      'Goes in 7402\'s parcel. Also in it: 7403.', 'Goes in 7402\'s parcel. Also in it: 7401.', [['Qimati7402', ['Qimati7401', 'Qimati7403'], []]]])
  })
})

describe('HM (lead): GAP3 reads the stated carrier, newer ones too', () => {
  it('7402 released into the newer 7405\'s parcel, which no newer order names; 7405 cancelled: the hand list hands that parcel to 7402 at once', async () => {
    const mk = who(7400), w = printWorld({ open: [onHold(mk(7401)), onHold(mk(7402)), mk(7405)], decide: decideParcel })
    await print(w)
    await release(w, 7402); await later(w)
    const o = w.state.open.find(y => num(y.name) === 7405)!
    w.state.open = w.state.open.filter(y => y !== o); w.state.other.push({ ...o, cancelledAt: w.state.now.toISOString() })
    expect(listed(w)).toEqual([['Qimati7402', [], ['Qimati7401']]])
  })
})

describe('HM (lead): a held order is the held member of one parcel only, the one its release names', () => {
  it('T held alone, K prints, N prints: K alone stores T; T\'s released page names K', async () => {
    const mk = who(7400), w = printWorld({ open: [onHold(mk(7401))], decide: decideParcel })
    await print(w)
    expect(w.row(7401).strip.parcelOf ?? null).toBeNull() // a HOLD slip that names no parcel states none
    w.state.open.push(mk(7402)); await later(w) // K: its page names T as its held member, and T's record follows
    w.state.open.push(mk(7404)); await later(w) // N: a box of its own; T stays in its words only
    expect([7402, 7404].map(n => [n, w.row(n).strip.with.map(i => i.number), w.row(n).strip.heldWith])).toEqual([[7402, [7401], [7401]], [7404, [], []]])
    expect([w.row(7401).strip.parcelOf, words(w, 7401), words(w, 7404)]).toEqual([7402, 'On hold in Shopify. Stays out of 7402\'s parcel until staff lift its hold.', `Carries the parcel. Stays out until staff lift its hold: 7401. ${beside('7402')}`])
    await release(w, 7401); await later(w)
    expect(words(w, 7401)).toBe('Goes in 7402\'s parcel.')
  })
})

describe('HM (lead): the departed carrier (review-c\'s DC probes)', () => {
  /** T = 7401 held; K = 7402 carries O = 7403 with T held in it; N = 7404 prints later, alone; T released into K's parcel. */
  async function setup() {
    const mk = who(7400), w = printWorld({ open: [onHold(mk(7401)), mk(7402), mk(7403)], decide: decideParcel })
    await print(w)
    w.state.open.push(mk(7404)); await later(w)
    await release(w, 7401); await later(w)
    expect([words(w, 7401), w.row(7401).strip.with.map(i => i.number), w.row(7401).strip.parcelOf]).toEqual(['Goes in 7402\'s parcel. Also in it: 7403.', [7402, 7403], 7402])
    return w
  }
  const leave = (w: World, ns: number[]) => { const left = w.state.open.filter(o => ns.includes(num(o.name))); w.state.open = w.state.open.filter(o => !left.includes(o)); w.state.other.push(...left.map(o => ({ ...o, fulfillmentStatus: 'FULFILLED' }))) }
  it('DC-a: K and O leave while T is held again; T released later goes alone, N untouched, two rows', async () => {
    const w = await setup(), n = words(w, 7404)
    await hold(w, 7401); leave(w, [7402, 7403])
    await release(w, 7401); await later(w)
    expect([words(w, 7401) ?? null, w.row(7401).strip.parcelOf, words(w, 7404), listed(w)]).toEqual([beside('7404'), 7401, n, [['Qimati7401', [], []], ['Qimati7404', [], []]]])
  })
  it('DC-c: K fulfilled alone; T held and released later goes alone, and O\'s stored words no longer send it to K\'s parcel', async () => {
    const w = await setup()
    leave(w, [7402]); await hold(w, 7401); await release(w, 7401); await later(w)
    expect([words(w, 7401) ?? null, words(w, 7403) ?? null, listed(w)]).toEqual([beside('7403 and 7404'), beside('7401 and 7404'), [['Qimati7401', [], []], ['Qimati7403', [], []], ['Qimati7404', [], []]]])
  })
  it('DC-b: K fulfilled alone outside Loupe: T and O stay rows of their own; no row holds N', async () => {
    const w = await setup()
    leave(w, [7402])
    expect(listed(w)).toEqual([['Qimati7401', [], []], ['Qimati7403', [], []], ['Qimati7404', [], []]])
  })
})

// --- the root check: every page by hand, after every print ------------------------------------------------------------

const rng = (seed: number) => () => { seed = (seed * 1_103_515_245 + 12_345) % 2_147_483_648; return seed / 2_147_483_648 }
const each = (text: string, re: RegExp) => [...text.matchAll(re)].flatMap(m => [...m[1].replace(/\([^)]*\)/g, '').matchAll(/\b(\d{4})\b/g)].map(x => Number(x[1])))
/** What a page's words say about its own parcel: the carrier they state (undefined: none) and the orders they put in it. */
function statement(self: number, text: string, heldMark: boolean): { carrier: number | undefined; inParcel: number[]; named: number[] } {
  const goes = /^(?:Goes|Waits) in (\d+)'s parcel/.exec(text), out = /Stays out of (\d+)'s parcel/.exec(text)
  const carrier = goes ? Number(goes[1]) : /^Carries the parcel/.test(text) ? self : out ? Number(out[1]) : heldMark ? undefined : self
  const inParcel = [...(carrier !== undefined && carrier !== self ? [carrier] : []), ...each(text, /Also in (?:this parcel|it): ([^.]*)\./g), ...each(text, /((?:\d{4})(?:(?:, | and )\d{4})*) no longer travels? with/g),
    ...each(text, /((?:\d{4})(?:(?:, | and )\d{4})*) leaves? /g), ...each(text, /Cancelled: ([^.]*)\./g)]
  return { carrier, inParcel, named: [...text.matchAll(/\b(\d{4})\b/g)].map(m => Number(m[1])).filter(n => n !== self) }
}
const isHeldMark = (mark: string) => mark.includes('HOLD')
/** (A) nothing stored the words do not name; (B) every order the words put in the parcel is stored; (C) `parcelOf` is the
 * carrier the words state; (D) an open order whose slip has the key, not held, no page waiting: the hand list row of its `parcelOf`. */
function rootCheck(w: World): string[] {
  const fails: string[] = [], list = hand(w), waits = new Set([...w.state.pages.values()].filter(p => WAITING_STATES.includes(p.state)).map(p => p.order_id))
  for (const r of rows(w)) {
    const o = w.state.open.find(y => y.id === r.order_id)
    if (!o || r.mark === 'BASELINE' || r.strip.ridesOn || r.strip.tracking?.number) continue
    const s = statement(r.order_number, r.strip.words ?? '', isHeldMark(r.mark)), stored = r.strip.with.map(i => i.number)
    stored.filter(n => !s.named.includes(n)).forEach(n => fails.push(`A ${r.order_number} stores ${n}: "${r.strip.words ?? ''}"`))
    s.inParcel.filter(n => !stored.includes(n)).forEach(n => fails.push(`B ${r.order_number} names ${n} in its parcel, stores ${stored}: "${r.strip.words ?? ''}"`))
    if ('parcelOf' in r.strip && (r.strip.parcelOf ?? undefined) !== s.carrier) fails.push(`C ${r.order_number} parcelOf ${r.strip.parcelOf}, its words state ${s.carrier}: "${r.strip.words ?? ''}"`)
    if (r.strip.parcelOf != null && !heldNow(o) && !waits.has(o.id)) {
      const row = list.find(h => h.orderName === o.name || h.travelsWith.includes(o.name) || h.waiting.includes(o.name))
      if (row && num(row.orderName) !== r.strip.parcelOf) fails.push(`D ${r.order_number} parcelOf ${r.strip.parcelOf}, hand list row ${row.orderName}`)
    }
  }
  return fails
}

describe('HM (lead): the root check over random holds, releases, cancels, new orders, prints and parcels sent by hand', () => {
  it('reads zero on every page by hand after every print', async () => {
    const fails: string[] = []
    for (let seed = 1; seed <= Number(process.env.HM_SEEDS ?? 60); seed++) {
      const r = rng(seed), mk = who(7400), w = printWorld({ open: [], decide: decideParcel }), log: string[] = []
      let next = 7401
      for (let step = 0; step < 14; step++) {
        const x = r(), open = w.state.open, pick = (ok: (o: SlipOrder) => boolean) => { const c = open.filter(ok); return c.length ? c[Math.floor(r() * c.length)] : undefined }
        let printed: PrintOutcome | null = null
        if (x < 0.3) { const n = next++, held = r() < 0.3; open.push(held ? onHold(mk(n)) : mk(n)); log.push(`new${n}${held ? 'H' : ''}`) }
        else if (x < 0.4) { const o = pick(y => !heldNow(y) && !!w.state.rows.get(y.id)); if (o) { await hold(w, num(o.name)); log.push(`hold${num(o.name)}`) } }
        else if (x < 0.52) { const o = pick(y => !!heldNow(y) && !!w.state.rows.get(y.id)); if (o) { await release(w, num(o.name)); log.push(`lift${num(o.name)}`) } }
        else if (x < 0.56) { const o = pick(y => !!w.state.rows.get(y.id)); if (o) { const n = num(o.name); w.state.open = open.filter(y => y !== o); w.state.other.push({ ...o, cancelledAt: w.state.now.toISOString() }); await tick(w, n); log.push(`cancel${n}`) } }
        else if (x < 0.62) { // staff send one hand list row with its free travellers
          const rowsNow = hand(w).filter(h => h.inProgress)
          if (rowsNow.length) { const h = rowsNow[Math.floor(r() * rowsNow.length)], gone = [h.orderName, ...h.travelsWith]; const left = open.filter(o => gone.includes(o.name)); w.state.open = open.filter(o => !left.includes(o)); w.state.other.push(...left.map(o => ({ ...o, fulfillmentStatus: 'FULFILLED' }))); log.push(`sent${gone.map(g => g.replace('Qimati', '')).join('+')}`) }
        } else { printed = await later(w).catch(cause => { if (cause instanceof NothingToPrint) return null; throw cause }); log.push('print') }
        if (printed) for (const f of rootCheck(w)) fails.push(`seed ${seed}: ${f} | ${log.slice(-8).join(' ')}`)
      }
    }
    expect(fails.slice(0, 5)).toEqual([])
  }, 120_000)
})

describe('HM (lead): a page by hand lists in its header only its own parcel', () => {
  it('an order alone stores no order; two printed together store each other, both stating the older as carrier', async () => {
    const alone = printWorld({ open: [who(7400)(7401)], decide: decideParcel }), club = printWorld({ open: [who(7500)(7502), who(7500)(7503)], decide: decideParcel })
    await print(alone); await print(club)
    expect([[alone, 7401], [club, 7502], [club, 7503]].map(([w, n]) => { const strip = (w as World).row(n as number).strip; return [n, strip.with.map(i => i.number), strip.parcelOf] }))
      .toEqual([[7401, [], 7401], [7502, [7503], 7502], [7503, [7502], 7502]])
  })
})
