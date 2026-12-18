import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { checkHoldList, CRON_ACTOR, holdList, holdListDue, holdListDueNow, holdListLate, HoldListRefused, printHoldList, runHoldListCron, shouldPrintHoldList, type HoldList, type HoldListDeps, type HoldSlip } from '@/lib/flow/hold-list'
import { renderHoldList } from '@/lib/flow/hold-list-render'
import type { AlertInput } from '@/lib/flow/types'
import { NEED_ADDRESS, type SlipOrder } from '@/lib/slips/types'

// G's cases describe the list with parcels numbered by hand bringing held orders along ("packed in a parcel with no
// number"), the owner's open question (lead, 7 Dec): they run with `BRINGS_HELD.hand` on. With it off, the setting that goes
// live, a held order is never in such a parcel and is listed plainly: the last describe here runs the same lists that way.
const brings = vi.hoisted(() => ({ booked: true, hand: true }))
vi.mock('@/lib/slips/plan', async importOriginal => ({ ...(await importOriginal<typeof import('@/lib/slips/plan')>()), BRINGS_HELD: brings }))

// Day 2026-12-07. Its window: placed 16:31 IST on 6 Dec (11:01Z) to 16:30:59 IST on 7 Dec (11:00:59Z). Invented orders only.
const DAY = '2026-12-07'
const WINDOW = '2026-12-07T05:00:00Z', OLDER = '2026-12-05T05:00:00Z'
const IST = (hhmm: string) => new Date(`${DAY}T${hhmm}:00+05:30`)
type Hold = 'shopify' | 'note' | 'tag' | 'none'
interface Opts { at?: string; fin?: string; hold?: Hold; note?: string; street?: string }
const gid = (n: number) => `gid://shopify/Order/${n}`
const O = (n: number, { at = WINDOW, fin = 'PAID', hold = 'shopify', note, street = '1 Test Lane' }: Opts = {}): SlipOrder => ({
  id: gid(n), name: `Qimati${n}`, createdAt: at, note: note ?? (hold === 'note' ? 'please hold' : null), tags: hold === 'tag' ? ['hold-later'] : [], email: null, phone: null,
  financialStatus: fin, fulfillmentStatus: hold === 'shopify' ? 'ON_HOLD' : 'UNFULFILLED', total: 100, customer: null, billingAddress: null,
  shippingAddress: { name: 'Test Buyer', phone: null, address1: street, address2: null, city: 'Testpur', provinceCode: null, zip: '302001', country: null },
  fulfillmentOrders: [{ id: `gid://shopify/FulfillmentOrder/${n}`, status: hold === 'shopify' ? 'ON_HOLD' : 'OPEN', holdReasons: [] }], lines: [],
})
const S = (n: number, strip: Partial<HoldSlip['strip']> = {}, heldAt: string | null = null, mark: HoldSlip['mark'] = 'PACK'): HoldSlip => ({ orderId: gid(n), orderNumber: n, mark, heldAt, strip: { detail: '', flags: [], how: [], heldWith: [], with: [], carrier: 'DTDC', ...strip } })
const live = (number = 'X12345678') => ({ tracking: { number, addressKey: '' } })
const names = (rows: { orderName: string }[]) => rows.map(row => Number(row.orderName.replace(/\D/g, '')))

describe('hold list: who is on it (R4.7)', () => {
  it('lists every held order of the window, couriers without a number first, then by number', () => {
    const orders = [O(201), O(202), O(203), O(204), O(205), O(206), O(207), O(208), O(209), O(210), O(211), O(212, { hold: 'none' }),
      O(213, { at: '2026-12-07T11:01:00Z' }), O(214, { at: '2026-12-07T11:00:59Z' }), O(215, { at: '2026-12-06T11:01:00Z' }), O(216, { at: '2026-12-06T11:00:59Z' })]
    const slips = [S(201), S(202, { dTracking: true }), S(203, { carrier: 'Tirupati' }), S(204, { carrier: 'Speed Post' }), S(205, { carrier: 'International' as never }),
      S(206, { carrier: 'Delhivery' }), S(207, { carrier: undefined, flags: [NEED_ADDRESS] }), S(209, { roll: true }), S(210, { carrier: null }), S(211, { dTracking: true }),
      S(212), S(213), S(214, { carrier: 'Tirupati' }), S(215), S(216)]
    const rows = holdList(DAY, orders, slips)
    expect(rows.map(row => `${row.orderName} ${row.courier}`)).toEqual([
      'Qimati202 D tracking - DTDC', 'Qimati211 D tracking - DTDC', 'Qimati203 TIRUPATI', 'Qimati214 TIRUPATI', 'Qimati204 INDIA POST', 'Qimati205 INTERNATIONAL',
      'Qimati209 Roll sticker', 'Qimati201 DTDC', 'Qimati215 DTDC', 'Qimati206 DELHIVERY', `Qimati207 ${NEED_ADDRESS}`, 'Qimati208 No slip', 'Qimati210 Courier not set'])
    expect(rows.every(row => row.section === 'window' && row.reason === 'on hold in Shopify')).toBe(true)
    expect(JSON.stringify(rows)).not.toContain('CHECK COURIER')
  })
  it('puts an older printed order held (or no longer fully paid) since the window opened in its own section, and no other older order', () => {
    const orders = [O(201), O(150, { at: OLDER }), O(151, { at: OLDER }), O(152, { at: OLDER }), O(153, { at: OLDER }), O(154, { at: OLDER, hold: 'none' }),
      O(155, { at: OLDER, fin: 'PARTIALLY_PAID', hold: 'none' }), O(156, { at: OLDER }), O(158, { at: OLDER, fin: 'PENDING', hold: 'none' })]
    const slips = [S(201), S(150, {}, '2026-12-07T04:00:00Z'), S(151, { carrier: 'Tirupati' }, '2026-12-06T11:01:00Z'), S(152, {}, '2026-12-06T10:45:59Z'), S(154, {}, '2026-12-07T04:00:00Z'),
      S(155, { dTracking: true }, '2026-12-07T04:00:00Z'), S(156, {}, '2026-12-06T11:00:00Z'), S(158, {}, '2026-12-01T04:00:00Z')]
    const rows = holdList(DAY, orders, slips)
    // 155: edited after print, now partially paid (R0); 156: a hold E stamped 16:30:00 yesterday but wrote after yesterday's list read the rows
    expect(rows.map(row => [row.section, row.orderName, row.reason])).toEqual([['window', 'Qimati201', 'on hold in Shopify'], ['older', 'Qimati155', 'partially paid'],
      ['older', 'Qimati151', 'on hold in Shopify'], ['older', 'Qimati150', 'on hold in Shopify'], ['older', 'Qimati156', 'on hold in Shopify']])
  })
  it('puts window orders not fully paid in their own section, last', () => {
    const rows = holdList(DAY, [O(222, { fin: 'PARTIALLY_REFUNDED', hold: 'none' }), O(221, { fin: 'PARTIALLY_PAID' }), O(220, { fin: 'PENDING', hold: 'none' }), O(201)], [S(201)])
    expect(rows.map(row => [row.section, row.orderName, row.courier, row.reason])).toEqual([
      ['window', 'Qimati201', 'DTDC', 'on hold in Shopify'], ['unpaid', 'Qimati220', 'No slip', 'pending'], ['unpaid', 'Qimati221', 'No slip', 'partially paid']])
  })
  it('leaves out a held older order that travels in a newer, booked, unheld parcel of the same person (R3.4)', () => {
    const carrier = S(230, { heldWith: [160, 225, 231], ...live() }, null, 'CLUB')
    const orders = [O(160, { at: OLDER }), O(225), O(230, { hold: 'none' }), O(231)]
    const slips = [S(160, {}, '2026-12-07T04:00:00Z'), S(225), carrier, S(231)]
    expect(names(holdList(DAY, orders, slips))).toEqual([231]) // a held newer partner does not travel: still listed
    expect(names(holdList(DAY, orders, [...slips.slice(0, 2), S(230, { heldWith: [160, 225, 231], ...live('') }, null, 'CLUB'), S(231)]))).toEqual([225, 231, 160]) // no live number
    const carrierHeld = holdList(DAY, [O(160, { at: OLDER }), O(225), O(230), O(231)], slips) // the carrying order is held itself: its paper said "bring from hold"
    expect(carrierHeld.map(row => [Number(row.orderName.slice(6)), row.parcel])).toEqual([[225, 230], [230, undefined], [231, undefined], [160, 230]])
    expect(names(holdList(DAY, [O(160, { at: OLDER, street: '9 Other Road' }), O(225), O(230, { hold: 'none' }), O(231)], slips))).toEqual([231, 160]) // not the same person
    expect(names(holdList(DAY, [O(160, { at: OLDER }), O(225), O(231)], slips))).toEqual([225, 231, 160]) // the carrying order has left
  })
  it('names the parcel that holds the items of an order riding on another (R7.9), with that parcel\'s courier', () => {
    const slips = [S(100, { roll: true, ridesOn: { order: 102, number: 'X12345678', courier: 'DTDC' } }, '2026-12-07T06:30:00Z'), S(102, { ...live() })]
    expect(holdList(DAY, [O(100, { at: OLDER }), O(102, { hold: 'none' })], slips)).toEqual([{ orderName: 'Qimati100', courier: 'DTDC', reason: 'on hold in Shopify', section: 'older', parcel: 102 }])
    const dClub = [S(110, {}, '2026-12-07T04:00:00Z', 'HOLD'), S(112, { dTracking: true, heldWith: [110] }, null, 'CLUB'), S(113, { heldWith: [110] }, null, 'HOLD')]
    expect(holdList(DAY, [O(110), O(112, { hold: 'none' }), O(113)], dClub).map(row => `${row.orderName} ${row.courier} ${row.parcel}`)).toEqual(['Qimati110 D tracking - DTDC 112', 'Qimati113 DTDC undefined'])
  })
  it('gives the reason in fixed words, never the note text', () => {
    const rows = holdList(DAY, [O(240, { hold: 'note', note: 'hold please, call 9000000001 at 12 Test Street' }), O(241, { hold: 'tag' }), O(242, { note: 'wait for colour' })], [])
    expect(rows.map(row => row.reason)).toEqual(['hold word in note', 'hold tag', 'on hold in Shopify, hold word in note'])
    expect(JSON.stringify(rows)).not.toMatch(/9000000001|Test Street|colour/)
  })
})

describe('held orders packed into a parcel with no number (design 2.4 point 24)', () => {
  const LAST_WEEK = '2026-12-01T05:00:00Z'
  const held = S(300, {}, '2026-12-01T05:10:00Z', 'HOLD') // held since last week: on no other section
  const club = (strip: Partial<HoldSlip['strip']>) => S(302, { heldWith: [300], ...strip }, null, 'CLUB')
  const run = (strip: Partial<HoldSlip['strip']>, newer: Opts = { hold: 'none' }, older: Opts = { at: LAST_WEEK }) => holdList(DAY, [O(300, older), O(302, newer)], [held, club(strip)])
  it('lists the held order the newer slip told the desk to bring, for each courier without a number, in its own section first', () => {
    const cases: [Partial<HoldSlip['strip']>, string][] = [[{ dTracking: true }, 'D tracking - DTDC'], [{ carrier: 'Tirupati' }, 'TIRUPATI'], [{ carrier: 'Speed Post' }, 'INDIA POST'],
      [{ carrier: 'International' as never }, 'INTERNATIONAL'], [{ roll: true }, 'Roll sticker']]
    for (const [strip, courier] of cases) expect(run(strip)).toEqual([{ orderName: 'Qimati300', courier, reason: 'on hold in Shopify', section: 'brought', parcel: 302 }])
    const rows = holdList(DAY, [O(300, { at: LAST_WEEK }), O(302, { hold: 'none' }), O(201)], [held, club({ carrier: 'Tirupati' }), S(201, { dTracking: true })])
    expect(rows.map(row => [row.section, row.orderName])).toEqual([['brought', 'Qimati300'], ['window', 'Qimati201']])
  })
  it('does not list it when the newer parcel goes by X or Delhivery, is held, is not of today, or its slip does not name it', () => {
    expect(run({ carrier: 'DTDC' })).toEqual([])
    expect(run({ carrier: 'DTDC', ...live() })).toEqual([])
    expect(run({ carrier: 'Delhivery' })).toEqual([])
    expect(names(run({ dTracking: true }, {}))).toEqual([302]) // the newer order is held itself: it is listed, 300 is not
    expect(run({ dTracking: true }, { hold: 'none', at: '2026-12-06T05:00:00Z' })).toEqual([]) // the newer order is of yesterday's window
    expect(run({ dTracking: true, heldWith: [] })).toEqual([]) // the newer slip does not bring it
    // another address, same packing-list group: the slip still prints "→ 300 HOLD", so the packer may bring it
    expect(run({ dTracking: true }, { hold: 'none' }, { at: LAST_WEEK, street: '9 Other Road' }).map(row => [row.section, row.parcel])).toEqual([['brought', 302]])
    expect(run({ dTracking: true }, { hold: 'none' }, { at: LAST_WEEK, hold: 'none' })).toEqual([]) // its hold was lifted: it may go
  })
  it('counts in "N held" and in the 5:00 pm alert', async () => {
    const w = world([O(300, { at: LAST_WEEK }), O(302, { hold: 'none' })], [held, club({ dTracking: true })])
    const html = renderHoldList(await printHoldList(IST('16:31'), 'pc@example.test', w.deps))
    expect(html).toContain('<strong>1 held</strong>'); expect(html).toContain('Held orders packed in a parcel with no number · 1')
    expect(html).toContain('<td class=no>300</td><td class=co>D tracking - DTDC<small>in 302&#39;s parcel: lift the hold or take it out</small></td>')
    await runHoldListCron(IST('17:00'), w.deps)
    expect(w.alerts[0]).toMatchObject({ kind: 'hold_list_unchecked', orders: [300] })
  })
})

describe('hold list on paper', () => {
  const list: HoldList = { id: 'l1', day: DAY, printedAt: '2026-12-07T11:01:00Z', printedBy: 'desk@example.test', autoPrintedAt: null, checkedAt: null, checkedBy: null,
    rows: [{ orderName: 'Qimati202', courier: 'D tracking - DTDC', reason: 'on hold in Shopify', section: 'window' }, { orderName: 'Qimati201', courier: '<b>X</b>', reason: 'hold tag', section: 'window' },
      { orderName: 'Qimati150', courier: 'TIRUPATI', reason: 'on hold in Shopify', section: 'older', parcel: 9801 }] }
  it('shows the count on top, each order large with its courier and a tick box, sections with orders only', () => {
    const html = renderHoldList(list)
    expect(html).toContain('<strong>3 held</strong>')
    expect(html).toContain('<td class=box><i></i></td><td class=no>202</td><td class=co>D tracking - DTDC</td>')
    expect(html).toContain("Today's orders on hold · 2"); expect(html).toContain('Older orders put on hold today · 1'); expect(html).not.toContain('Not fully paid')
    expect(html).toContain('&lt;b&gt;X&lt;/b&gt;'); expect(html).toContain('7 December 2026')
    expect(html).toContain('<td class=co>TIRUPATI<small>in 9801&#39;s parcel: lift the hold or take it out</small></td>'); expect(html.match(/lift the hold/g)).toHaveLength(1)
    const stored = renderHoldList({ ...list, rows: [{ ...list.rows[0], parcel: '<i>9801</i>' as never }] }) // rows come back from jsonb: no type is guaranteed
    expect(stored).toContain('in &lt;i&gt;9801&lt;/i&gt;&#39;s parcel'); expect(stored).not.toContain('<i>9801')
  })
  it('prints no customer name, phone, address or reason', () => {
    const html = renderHoldList(list)
    for (const word of ['Test Buyer', 'Test Lane', '302001', 'hold tag', 'on hold in Shopify']) expect(html).not.toContain(word)
  })
})

function world(orders: SlipOrder[], slips: HoldSlip[] = []) {
  const lists = new Map<string, HoldList>()
  const events: { event: string; by: string; detail: Record<string, unknown> }[] = []
  const alerts: AlertInput[] = []
  const state = { orders, truncated: false, reads: 0 }
  const deps: HoldListDeps & { alert(input: AlertInput): Promise<void> } = {
    load: async day => (lists.has(day) ? { ...lists.get(day)!, rows: [...lists.get(day)!.rows] } : null),
    save: async (day, rows) => {
      if (lists.has(day)) return { list: { ...lists.get(day)! }, made: false }
      lists.set(day, { id: `list-${day}`, day, rows: [...rows], printedAt: null, printedBy: null, autoPrintedAt: null, checkedAt: null, checkedBy: null })
      return { list: { ...lists.get(day)! }, made: true }
    },
    markPrinted: async (day, by) => { const list = lists.get(day)!; if (list.printedAt) return false; Object.assign(list, { printedAt: '2026-12-07T11:01:30Z', printedBy: by }); return true },
    markAutoPrinted: async day => { const list = lists.get(day)!; if (list.autoPrintedAt) return false; list.autoPrintedAt = '2026-12-07T11:01:30Z'; return true },
    markChecked: async (day, by) => { const list = lists.get(day)!; if (list.checkedAt) return false; Object.assign(list, { checkedAt: '2026-12-07T11:20:00Z', checkedBy: by }); return true },
    record: async (_id, event, detail, by) => { events.push({ event, detail, by }) },
    openOrders: async () => { state.reads++; return { orders: state.orders, truncated: state.truncated } },
    slips: async ids => slips.filter(slip => ids.includes(slip.orderId)),
    alert: async input => { alerts.push(input) },
  }
  return { deps, lists, events, alerts, state }
}

describe('one print a day', () => {
  it('makes ordinary paper even when the owner lookup fails and counts the shared parcel once', async () => {
    vi.stubEnv('OWNER_CANCEL', 'guard')
    try {
      const w = world([O(201), O(202)], [S(201), S(202, { heldWith: [201], ...live() }, null, 'CLUB')])
      w.deps.markWarningPrinted = async () => true
      w.deps.ownerCancels = async () => { throw new Error('unread') }
      const paper = await printHoldList(IST('16:31'), 'pc', w.deps, { auto: true })
      expect(names(paper.rows)).toEqual([201, 202])
      expect(renderHoldList(paper)).toMatch(/1 held[\s\S]*Cancelled DTDC bookings could not be read[\s\S]*class=no>201<[\s\S]*class=no>202</)
      expect(w.lists.get(DAY)?.autoPrintedAt).toBeNull()
      expect(w.events.map(e => e.detail.held)).toEqual([1, 1])
      expect(await runHoldListCron(IST('17:00'), w.deps)).toMatchObject({ held: 1 })
      expect(w.alerts[0].lines?.[0]).toContain('1 held parcel')
    } finally { vi.unstubAllEnvs() }
  })
  it('makes and stores the list on the first print; a second print the same day reprints the stored list', async () => {
    const w = world([O(201), O(202, { hold: 'none' })], [S(201, { carrier: 'Tirupati' })])
    const first = await printHoldList(IST('16:31'), 'desk@example.test', w.deps)
    expect(names(first.rows)).toEqual([201]); expect(first.printedBy).toBe('desk@example.test')
    w.state.orders = [O(201, { hold: 'none' }), O(202)] // released and newly held after the list was made
    const again = await printHoldList(IST('18:00'), 'owner@example.test', w.deps)
    expect(again.rows).toEqual(first.rows); expect(again.printedBy).toBe('desk@example.test'); expect(w.state.reads).toBe(1)
    expect(w.events.map(event => `${event.event} ${event.by}`)).toEqual(['hold_list.made desk@example.test', 'hold_list.printed desk@example.test', 'hold_list.reprinted owner@example.test'])
  })
  it('makes one list when two requests arrive at once', async () => {
    const w = world([O(201)], [S(201)])
    const [a, b] = await Promise.all([printHoldList(IST('16:31'), 'pc@example.test', w.deps), printHoldList(IST('16:31'), 'desk@example.test', w.deps)])
    expect(a.rows).toEqual(b.rows)
    expect(w.events.map(event => event.event).sort()).toEqual(['hold_list.made', 'hold_list.printed', 'hold_list.reprinted'])
  })
  it('refuses before the window closes, reading nothing', async () => {
    const w = world([O(201)])
    await expect(printHoldList(IST('16:30'), 'desk@example.test', w.deps)).rejects.toThrow(HoldListRefused)
    expect(w.state.reads).toBe(0); expect(w.lists.size).toBe(0)
  })
  it('prints nothing when no order is held, and keeps that empty list for the day', async () => {
    const w = world([O(201, { hold: 'none' })])
    await expect(printHoldList(IST('16:31'), 'pc@example.test', w.deps)).rejects.toThrow('No held orders today. Nothing to print.')
    expect(w.lists.get(DAY)?.rows).toEqual([]); expect(w.lists.get(DAY)?.printedAt).toBeNull()
  })
  it('stores nothing when Shopify could not return every open order', async () => {
    const w = world([O(201)]); w.state.truncated = true
    await expect(printHoldList(IST('16:31'), 'pc@example.test', w.deps)).rejects.toThrow(/incomplete/)
    expect(w.lists.size).toBe(0)
  })
  it('tells the office PC to print once: after the cutoff, while the list is not made or not printed', () => {
    const rows = [{ orderName: 'Qimati1', courier: 'DTDC', reason: 'held', section: 'window' as const }]
    expect(holdListDue(IST('16:30'), null)).toBe(false)
    expect(holdListDue(IST('16:31'), null)).toBe(true)
    expect(holdListDue(IST('16:40'), { rows, autoPrintedAt: null })).toBe(true)
    expect(holdListDue(IST('16:40'), { rows, autoPrintedAt: '2026-12-07T11:01:30Z' })).toBe(false)
    expect(holdListDue(IST('16:40'), { rows: [], autoPrintedAt: null })).toBe(false)
  })
})

describe('hold list cron at 16:31 and 17:00 (R4.8)', () => {
  it('says "Hold list: none today" when nothing is held, under one key for the day', async () => {
    const w = world([O(201, { hold: 'none' })])
    expect(await runHoldListCron(IST('16:31'), w.deps)).toMatchObject({ held: 0, alert: 'hold_list_none' })
    await runHoldListCron(IST('17:00'), w.deps)
    expect(w.alerts).toEqual([{ kind: 'hold_list_none', key: `hold_list_none:${DAY}`, headline: 'Hold list: none today' }, { kind: 'hold_list_none', key: `hold_list_none:${DAY}`, headline: 'Hold list: none today' }])
    expect(w.events[0]).toMatchObject({ event: 'hold_list.made', by: CRON_ACTOR })
  })
  it('makes the list at 16:31 without an alert; the office PC then prints that same list', async () => {
    const w = world([O(201)], [S(201)])
    expect(await runHoldListCron(IST('16:31'), w.deps)).toMatchObject({ held: 1, printed: false, checked: false })
    expect(w.alerts).toEqual([])
    w.state.orders = [O(201), O(202)]
    expect(names((await printHoldList(IST('16:33'), 'pc@example.test', w.deps)).rows)).toEqual([201])
  })
  it('alerts at 17:00 when the list was printed and nobody pressed Hold list checked', async () => {
    const w = world([O(201), O(150, { at: OLDER })], [S(201), S(150, {}, '2026-12-07T04:00:00Z')])
    await printHoldList(IST('16:31'), 'pc@example.test', w.deps)
    await runHoldListCron(IST('17:00'), w.deps)
    expect(w.alerts).toEqual([{ kind: 'hold_list_unchecked', key: `hold_list_unchecked:${DAY}`, headline: 'Hold list not checked by 5:00 pm',
      lines: ['2 held orders on today\'s list; nobody pressed Hold list checked in Dispatch.', expect.stringMatching(/^Sent to the printer at 0?4:31 pm IST\.$/i)], orders: [201, 150] }])
  })
  it('says the list was not printed when the office PC did not print it', async () => {
    const w = world([O(201)], [S(201)])
    await runHoldListCron(IST('16:31'), w.deps); await runHoldListCron(IST('17:00'), w.deps)
    expect(w.alerts[0].lines).toEqual(['1 held order on today\'s list; nobody pressed Hold list checked in Dispatch.', 'It was not printed. Use Print hold list in Dispatch.'])
  })
  it('sends nothing at 17:00 once the list was checked', async () => {
    const w = world([O(201)], [S(201)])
    await printHoldList(IST('16:31'), 'pc@example.test', w.deps); await checkHoldList(DAY, 'desk@example.test', w.deps)
    expect(await runHoldListCron(IST('17:00'), w.deps)).toMatchObject({ checked: true }); expect(w.alerts).toEqual([])
  })
  it('alerts at 17:00 when the list could not be made at all; before then the failure is only the cron\'s', async () => {
    const w = world([O(201)]); w.state.truncated = true
    await expect(runHoldListCron(IST('16:31'), w.deps)).rejects.toThrow(/incomplete/)
    expect(await runHoldListCron(IST('17:00'), w.deps)).toMatchObject({ alert: 'hold_list_unchecked' })
    expect(w.alerts[0].lines?.[0]).toMatch(/^Loupe could not make today's hold list: Shopify has more open orders/)
  })
  it('does nothing before 16:31', async () => {
    const w = world([O(201)])
    expect(await runHoldListCron(IST('16:30'), w.deps)).toMatchObject({ skipped: 'before 4:31 pm IST' })
    expect(w.state.reads + w.alerts.length + w.lists.size).toBe(0)
  })
})

describe('Hold list checked (R4.8)', () => {
  it('records who pressed it and when, once', async () => {
    const w = world([O(201), O(202)], [])
    await printHoldList(IST('16:31'), 'pc@example.test', w.deps)
    expect(await checkHoldList(DAY, 'desk@example.test', w.deps)).toBe('Hold list checked: 2 orders.')
    expect(w.lists.get(DAY)).toMatchObject({ checkedBy: 'desk@example.test', checkedAt: '2026-12-07T11:20:00Z' })
    expect(w.events.at(-1)).toMatchObject({ event: 'hold_list.checked', by: 'desk@example.test', detail: { day: DAY, held: 2 } })
    expect(await checkHoldList(DAY, 'other@example.test', w.deps)).toMatch(/^Already checked by desk@example\.test at 0?4:50 pm IST\.$/i)
    expect(w.lists.get(DAY)?.checkedBy).toBe('desk@example.test')
  })
  it('refuses a day without a list, without held orders, or not printed', async () => {
    const w = world([O(201)])
    await expect(checkHoldList('7 Dec', 'desk@example.test', w.deps)).rejects.toThrow('Reload Dispatch and try again.')
    await expect(checkHoldList(DAY, 'desk@example.test', w.deps)).rejects.toThrow('There is no hold list for that day yet.')
    await runHoldListCron(IST('16:31'), w.deps)
    await expect(checkHoldList(DAY, 'desk@example.test', w.deps)).rejects.toThrow(/^Print the hold list first/)
    const none = world([O(201, { hold: 'none' })]); await runHoldListCron(IST('16:31'), none.deps)
    await expect(checkHoldList(DAY, 'desk@example.test', none.deps)).rejects.toThrow('No held orders that day. Nothing to check.')
    expect(w.events.filter(event => event.event === 'hold_list.checked')).toEqual([])
  })
})


describe('the office PC prints the sheet by itself (D197, second half)', () => {
  const NEXT = (hhmm: string) => new Date(`2026-12-08T${hhmm}:00+05:30`)
  it('PC off at 16:31 and on at 16:50: due then, printed once, not late; never due again that day', async () => {
    const w = world([O(201)], [S(201)])
    await runHoldListCron(IST('16:31'), w.deps)
    expect(await holdListDueNow(IST('16:50'), w.deps.load)).toBe(true)
    await printHoldList(IST('16:50'), 'pc@example.test', w.deps, { auto: true })
    expect(holdListLate(DAY, IST('16:50'))).toBe(false); expect(holdListLate(DAY, IST('17:00'))).toBe(true)
    expect(await holdListDueNow(IST('16:53'), w.deps.load)).toBe(false)
  })
  it('PC on only at 18:00: the 17:00 alert has fired, and the sheet still prints that evening, marked late', async () => {
    const w = world([O(201)], [S(201)])
    await runHoldListCron(IST('16:31'), w.deps); await runHoldListCron(IST('17:00'), w.deps)
    expect(w.alerts.map(alert => alert.key)).toEqual([`hold_list_unchecked:${DAY}`]); expect(w.alerts[0].lines?.[1]).toBe('It was not printed. Use Print hold list in Dispatch.')
    expect(await holdListDueNow(IST('18:00'), w.deps.load)).toBe(true)
    const list = await printHoldList(IST('18:00'), 'pc@example.test', w.deps, { auto: true })
    expect(renderHoldList(list, holdListLate(DAY, IST('18:00')))).toContain('7 December 2026 · PRINTED LATE'); expect(renderHoldList(list)).not.toContain('PRINTED LATE')
  })
  it('the next morning the PC does not print yesterday\'s list by itself; Dispatch can, marked late', async () => {
    const w = world([O(201)], [S(201)])
    await runHoldListCron(IST('16:31'), w.deps)
    expect(await holdListDueNow(NEXT('09:00'), async day => w.lists.get(day) ?? null)).toBe(false)
    await expect(printHoldList(NEXT('09:00'), 'pc@example.test', w.deps, { day: DAY, auto: true })).rejects.toThrow('Reload Dispatch and try again.') // the PC's copy is today's only
    const list = await printHoldList(NEXT('09:00'), 'desk@example.test', w.deps, { day: DAY })
    expect(list.day).toBe(DAY); expect(names(list.rows)).toEqual([201]); expect(holdListLate(DAY, NEXT('09:00'))).toBe(true)
    expect(w.events.at(-1)).toMatchObject({ event: 'hold_list.printed', by: 'desk@example.test', detail: { day: DAY } })
  })
  it('never makes a list for a past day, and refuses a day to come', async () => {
    const w = world([O(201)], [S(201)])
    await expect(printHoldList(NEXT('09:00'), 'desk@example.test', w.deps, { day: DAY })).rejects.toThrow('No hold list was made that day.')
    await expect(printHoldList(IST('16:40'), 'desk@example.test', w.deps, { day: '2026-12-08' })).rejects.toThrow('Reload Dispatch and try again.')
    await expect(printHoldList(IST('16:40'), 'desk@example.test', w.deps, { day: '8 Dec' })).rejects.toThrow('Reload Dispatch and try again.')
    expect(w.state.reads).toBe(0); expect(w.lists.size).toBe(0)
  })
  it('prints one PC copy a day: a second tab or PC at the same time is refused it', async () => {
    const w = world([O(201)], [S(201)])
    const tries = await Promise.allSettled([printHoldList(IST('16:31'), 'pc@example.test', w.deps, { auto: true }), printHoldList(IST('16:31'), 'pc2@example.test', w.deps, { auto: true })])
    expect(tries.map(t => t.status).sort()).toEqual(['fulfilled', 'rejected'])
    expect(tries.find(t => t.status === 'rejected')).toMatchObject({ reason: new HoldListRefused('The office PC already printed today\'s hold list.') })
    expect(w.events.map(event => event.event)).toEqual(['hold_list.made', 'hold_list.printed']) // the refused tab records no print
    await expect(printHoldList(IST('16:34'), 'pc@example.test', w.deps, { auto: true })).rejects.toThrow(HoldListRefused)
  })
  it('a Dispatch print (its dialog may be cancelled on a phone) does not stop the PC; the alert says when it was sent', async () => {
    const w = world([O(201)], [S(201)])
    await printHoldList(IST('16:32'), 'phone@example.test', w.deps)
    expect(await holdListDueNow(IST('16:34'), w.deps.load)).toBe(true)
    await printHoldList(IST('16:34'), 'pc@example.test', w.deps, { auto: true })
    expect(await holdListDueNow(IST('16:37'), w.deps.load)).toBe(false)
    expect(w.events.map(event => `${event.event} ${event.by}`)).toEqual(['hold_list.made phone@example.test', 'hold_list.printed phone@example.test', 'hold_list.reprinted pc@example.test'])
    await runHoldListCron(IST('17:00'), w.deps)
    expect(w.alerts[0].lines?.[1]).toMatch(/^Sent to the printer at 0?4:31 pm IST\.$/i) // the fake store's first-print time
  })
  it('reads nothing before 16:31, and a failed read never breaks the page', async () => {
    const load = vi.fn(async () => { throw new Error('hold_lists is not there') })
    expect(await holdListDueNow(IST('16:30'), load)).toBe(false); expect(load).not.toHaveBeenCalled()
    vi.spyOn(console, 'error').mockImplementation(() => {})
    expect(await holdListDueNow(IST('16:40'), load)).toBe(false)
  })
  it('tries at most once per read of the page, and never during another print', () => {
    expect(shouldPrintHoldList(true, false, '04:31 pm', null)).toBe(true)
    expect(shouldPrintHoldList(true, false, '04:31 pm', '04:31 pm')).toBe(false)
    expect(shouldPrintHoldList(true, true, '04:34 pm', '04:31 pm')).toBe(false)
    expect(shouldPrintHoldList(true, false, '04:34 pm', '04:31 pm')).toBe(true)
    expect(shouldPrintHoldList(false, false, '04:34 pm', null)).toBe(false)
    expect(shouldPrintHoldList(true, false, undefined, null)).toBe(false)
  })
})

describe('the live setting, BRINGS_HELD.hand off (lead): a parcel numbered by hand never brings a held order', () => {
  beforeEach(() => { brings.hand = false })
  afterEach(() => { brings.hand = true })
  const couriers: [Partial<HoldSlip['strip']>, string][] = [[{ dTracking: true }, 'D tracking - DTDC'], [{ carrier: 'Tirupati' }, 'TIRUPATI'], [{ carrier: 'Speed Post' }, 'INDIA POST'],
    [{ carrier: 'International' as never }, 'INTERNATIONAL'], [{ roll: true }, 'Roll sticker'], [{ carrier: 'Delhivery' }, 'DELHIVERY']]
  it('each courier without a number (Delhivery while its booking is off too): the held order a newer slip names is listed plainly, under its own courier, no parcel', () => {
    for (const [strip, courier] of couriers) {
      const rows = holdList(DAY, [O(300), O(302, { hold: 'none' })], [S(300, strip, '2026-12-07T05:10:00Z', 'HOLD'), S(302, { heldWith: [300], ...strip }, null, 'CLUB')])
      expect([courier, rows]).toEqual([courier, [{ orderName: 'Qimati300', courier, reason: 'on hold in Shopify', section: 'window' }]])
    }
  })
  it('G\'s point-24 case (held since last week): never "brought"; with no new hold it is on no section', () => {
    for (const [strip] of couriers) expect(holdList(DAY, [O(300, { at: '2026-12-01T05:00:00Z' }), O(302, { hold: 'none' })], [S(300, {}, '2026-12-01T05:10:00Z', 'HOLD'), S(302, { heldWith: [300], ...strip }, null, 'CLUB')])).toEqual([])
  })
  it('host: a held order a hand slip names gets no parcel, under its own courier; a ride on a booked parcel keeps it (R7.9)', () => {
    const dClub = [S(110, {}, '2026-12-07T04:00:00Z', 'HOLD'), S(112, { dTracking: true, heldWith: [110] }, null, 'CLUB'), S(113, { heldWith: [110] }, null, 'HOLD')]
    expect(holdList(DAY, [O(110), O(112, { hold: 'none' }), O(113)], dClub).map(row => `${row.orderName} ${row.courier} ${row.parcel}`)).toEqual(['Qimati110 DTDC undefined', 'Qimati113 DTDC undefined'])
    const slips = [S(100, { roll: true, ridesOn: { order: 102, number: 'X12345678', courier: 'DTDC' } }, '2026-12-07T06:30:00Z'), S(102, { ...live() })]
    expect(holdList(DAY, [O(100, { at: OLDER }), O(102, { hold: 'none' })], slips)).toEqual([{ orderName: 'Qimati100', courier: 'DTDC', reason: 'on hold in Shopify', section: 'older', parcel: 102 }])
  })
  it('a booked parcel still takes its older held order off the list (R3.4), as with the switch on', () => {
    const carrier = S(230, { heldWith: [160, 225, 231], ...live() }, null, 'CLUB')
    expect(names(holdList(DAY, [O(160, { at: OLDER }), O(225), O(230, { hold: 'none' }), O(231)], [S(160, {}, '2026-12-07T04:00:00Z'), S(225), carrier, S(231)]))).toEqual([231])
  })
})
