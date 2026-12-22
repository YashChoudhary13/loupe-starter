import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ShopifyClient } from '@/lib/shopify/client'

/** D215 review, defect 2: with AUTO_FULFIL=on the watcher's rows carry when the page that booked each live number printed,
 * read against a stand-in that answers like PostgREST (a select returns only the columns it names, `a:b->c->>d` included),
 * so a read that forgets a column fails here. Invented orders and numbers. */
type Row = Record<string, unknown>
const db = vi.hoisted(() => ({ tables: { slip_prints: [] as Record<string, unknown>[], slip_pages: [] as Record<string, unknown>[], number_cancels: [] as Record<string, unknown>[] } as Record<string, Record<string, unknown>[]>, reads: [] as string[] }))
vi.mock('server-only', () => ({}))
vi.mock('@/lib/shopify/client', () => ({ ShopifyClient: class { config = { storeDomain: 'shop' } } }))
/** What Shopify shows on the order: its live fulfilments, or an error. */
const shopify = vi.hoisted(() => ({ on: '', sent: [] as string[], status: 'SUCCESS', down: false }))
vi.mock('@/lib/shopify/dispatch-orders', () => ({ readDispatchOrder: async (_: unknown, id: string) => {
  if (shopify.down) throw new Error('Shopify timed out.')
  return { id, name: 'Qimati9801', fulfillments: (id === shopify.on ? shopify.sent : []).map(number => ({ id: 'f1', status: shopify.status, tracking: [{ company: 'DTDC', number }] })) }
} }))
const alerts = vi.hoisted(() => [] as { kind: string; key: string; headline: string; lines?: readonly string[] }[])
vi.mock('@/lib/flow/alerts', () => ({ raiseAlert: async (input: { kind: string; key: string; headline: string }) => { alerts.push(input); return 'raised' } }))
vi.mock('@/lib/supabase/server', () => ({ supabaseServer: () => ({ rpc: async (fn: string, args: Record<string, unknown> = {}) => {
  db.reads.push(`rpc:${fn}`)
  // flow_request_cancel takes the number off its slip in the same statement (tracking.number or a box -> tracking.cancelled)
  const row = db.tables.slip_prints!.find(r => r.order_id === args.p_order_id), t = (row?.strip as { tracking?: { number: string; boxes?: { number: string }[]; cancelled?: string[] } } | undefined)?.tracking
  if (t && (t.number === args.p_number || t.boxes?.some(box => box.number === args.p_number))) Object.assign(t, { number: t.number === args.p_number ? '' : t.number, boxes: t.boxes?.filter(box => box.number !== args.p_number), cancelled: [...(t.cancelled ?? []), args.p_number] })
  db.tables.number_cancels.push({number: args.p_number, order_id: args.p_order_id, courier: args.p_courier, state: 'due'})
  return { data: 'requested', error: null }
}, from: (table: string) => {
  const path = (row: Row, col: string): unknown => col.split(/->>?/).reduce<unknown>((value, key) => (value && typeof value === 'object' ? (value as Row)[key] : undefined), row)
  const q = { fields: '*', filters: [] as ((row: Row) => boolean)[] }
  const pick = (row: Row) => Object.fromEntries(q.fields.split(',').map(field => { const [alias, col] = field.includes(':') ? field.split(':') : [field.split(/->>?/).at(-1)!, field]; return [alias!, path(row, col!)] }).filter(([, value]) => value !== undefined))
  const b: Record<string, unknown> = {}
  b.select = (fields: string) => { q.fields = fields; db.reads.push(`${table}:${fields}`); return b }
  b.eq = (col: string, value: unknown) => { if (col !== 'shop_domain') q.filters.push(row => path(row, col) === value); return b }
  b.neq = (col: string, value: unknown) => { q.filters.push(row => path(row, col) !== value); return b }
  b.is = (col: string) => { q.filters.push(row => path(row, col) == null); return b }
  b.not = (col: string) => { q.filters.push(row => path(row, col) != null); return b }
  b.in = (col: string, values: unknown[]) => { q.filters.push(row => values.map(String).includes(String(path(row, col)))); return b }
  b.limit = () => b
  b.order = () => b
  b.insert = () => Promise.resolve({ data: null, error: null }) // the events row
  // number_cancels' unique (shop_domain, courier, number), as `ignoreDuplicates` meets it
  b.upsert = (row: Row) => { if (!db.tables[table]!.some(other => other.shop_domain === row.shop_domain && other.courier === row.courier && other.number === row.number)) db.tables[table]!.push(row); db.reads.push(`${table}:upsert`); return Promise.resolve({ data: null, error: null }) }
  b.then = (resolve: (value: unknown) => unknown) => Promise.resolve({ data: db.tables[table]!.filter(row => q.filters.every(test => test(row))).map(pick), error: null }).then(resolve)
  return b
} }) }))
import { requestCancel } from '@/lib/flow/cancels'
import { supabaseWatchDeps } from '@/lib/flow/watch'

const gid = (n: number) => `gid://shopify/Order/${n}`
const client = { config: { storeDomain: 'shop' } } as unknown as ShopifyClient
const deps = () => supabaseWatchDeps(client, async () => 'raised')
beforeEach(() => {
  Object.assign(shopify, { on: gid(9801), sent: [], status: 'SUCCESS', down: false })
  db.tables.dispatch_parcels = []; db.tables.dispatch_parcel_orders = []
  db.tables.events = []; db.tables.order_flow_state = []
  db.reads.length = 0
  db.tables.number_cancels = []
  alerts.length = 0
  // Printed PACK at 10:30 IST with X100; held, released and printed again by the button at 17:00 IST with X200 (X100 cancelled).
  db.tables.slip_prints = [{ id: 'r1', shop_domain: 'shop', order_id: gid(9801), order_name: 'Qimati9801', order_number: 9801, mark: 'PACK', printed_at: '2026-12-07T05:00:00Z', window_day: '2026-12-07', held_at: null, address_key: 'k', lines: [], settled_at: null,
    strip: { detail: '', flags: [], how: [], heldWith: [], with: [], carrier: 'DTDC', tracking: { number: 'X200', addressKey: 'k', cancelled: ['X100'], boxes: [{ number: 'X201' }] } } }]
  db.tables.slip_pages = [
    { shop_domain: 'shop', order_id: gid(9801), kind: 'slip', booked_number: 'X100', printed_at: '2026-12-07T05:00:00Z' },
    { shop_domain: 'shop', order_id: gid(9801), kind: 'released', booked_number: 'X200', printed_at: '2026-12-07T11:30:00Z' },
    { shop_domain: 'shop', order_id: gid(9801), kind: 'box', booked_number: 'X201', printed_at: null }, // booked, not printed yet
  ]
})
afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); vi.useRealTimers() })
/** Qimati9801's slip carries these numbers live (round 4, item 3: requestCancel reads the order's whole parcel). */
const carries = (number: string, boxes: string[] = []) => { db.tables.slip_prints![0]!.strip = { detail: '', flags: [], how: [], heldWith: [], with: [], carrier: 'DTDC', tracking: { number, addressKey: 'k', ...(boxes.length ? { boxes: boxes.map(box => ({ number: box })) } : {}) } } }

describe('D215: the watcher reads when each live number\'s page printed', () => {
  it('AUTO_FULFIL=on: each live number with the print time of the page that booked it; one not printed is left out', async () => {
    vi.stubEnv('AUTO_FULFIL', ' on ') // serverEnv.autoFulfil trims it
    const [row] = await deps().rowsOf([gid(9801)])
    expect(row!.booked).toEqual({ X200: '2026-12-07T11:30:00Z' })
  })
  it('off: booking times remain available', async () => {
    const [row] = await deps().rowsOf([gid(9801)])
    expect(row!.booked).toEqual({X200: '2026-12-07T11:30:00Z'})
    expect(db.reads.some(read => read.startsWith('slip_pages:'))).toBe(true)
  })
})

describe('D215 review, defect 1b: the watcher\'s proof, in every mode', () => {
  it('off or shadow: proof reader installed', () => {
    for (const value of ['', 'off', 'shadow']) { vi.stubEnv('AUTO_FULFIL', value); expect(deps().proof?.read).toBeTypeOf('function') }
  })
  it('on: P3\'s strict proof read with the DTDC key (a pretend DTDC here), and the number kept as a picked_up cancel, once', async () => {
    vi.stubEnv('AUTO_FULFIL', 'on'); vi.stubEnv('DTDC_API_KEY', 'test-key')
    const asked: string[] = []
    vi.stubGlobal('fetch', async (url: string) => { asked.push(String(url)); return new Response(JSON.stringify({ reference_number: 'X200', status: 'pickup_completed', events: [{ type: 'pickup_completed', event_time: Date.parse('2026-12-07T11:40:00Z') }] }), { status: 200 }) })
    const proof = deps().proof!
    expect((await proof.read('DTDC', ['X200'], new Map([['X200', Date.parse('2026-12-07T05:00:00Z')]]))).get('X200')).toEqual({ state: 'proven', at: Date.parse('2026-12-07T11:40:00Z'), by: 'pickup_completed' })
    expect(asked).toHaveLength(1); expect(asked[0]).toContain('reference_number=X200')
    expect((await proof.read('Delhivery', ['53190000000001'], new Map())).get('53190000000001')).toEqual({ state: 'unknown', why: 'Delhivery is not set up in Loupe' }) // no key: never read
    expect(await proof.kept('DTDC', 'X200')).toBe(false)
    const keep = { orderId: gid(9801), orderNumber: 9801, courier: 'DTDC' as const, number: 'X200', reason: 'hold' as const, by: 'order-watch' }
    await proof.keep(keep); await proof.keep(keep)
    expect(db.tables.number_cancels).toEqual([expect.objectContaining({ number: 'X200', state: 'picked_up', reason: 'hold', order_number: 9801 })])
    expect(await proof.kept('DTDC', 'X200')).toBe(true)
    expect(db.tables.slip_prints[0]!.strip).toMatchObject({ tracking: { number: 'X200' } }) // kept live on the slip
  })
})

describe('D215: a DTDC answer that does not name the number asked is not read (P3, 163e843)', () => {
  beforeEach(() => carries('X100'))
  const nameless = () => { vi.stubEnv('AUTO_FULFIL', 'on'); vi.stubEnv('DTDC_API_KEY', 'test-key'); vi.stubGlobal('fetch', async () => new Response(JSON.stringify({ status: 'pickup_completed', events: [{ type: 'pickup_completed', event_time: Date.parse('2026-12-07T11:40:00Z') }] }), { status: 200 })) }
  it('the watcher\'s proof reads it as unknown, so its late hold keeps nothing and cancels nothing', async () => {
    nameless()
    expect((await deps().proof!.read('DTDC', ['X200'], new Map([['X200', Date.parse('2026-12-07T05:00:00Z')]]))).get('X200')).toEqual({ state: 'unknown', why: 'not read' })
  })
  it('re-check 4, item 4: inside a print request whose time is up, the courier is not called at all; it waits', async () => {
    vi.stubEnv('AUTO_FULFIL', 'on'); vi.stubEnv('DTDC_API_KEY', 'test-key')
    const called: string[] = []
    vi.stubGlobal('fetch', async (url: string) => { called.push(String(url)); return new Response('{}', { status: 200 }) })
    vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(new Date('2026-12-08T03:35:00Z')) // 09:05 IST
    expect(await requestCancel({ orderId: gid(9801), orderNumber: 9801, courier: 'DTDC', number: 'X100', reason: 'address', by: 'staff', until: Date.now() - 1 })).toBe('unread')
    expect([called, db.reads.filter(read => read.startsWith('rpc:'))]).toEqual([[], []])
  })
  it('seam C by day: requestCancel waits (\'unread\'): no cancel queued, nothing kept', async () => {
    nameless()
    vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(new Date('2026-12-08T03:35:00Z')) // 09:05 IST; X100 printed 10:30 IST the day before
    expect(await requestCancel({ orderId: gid(9801), orderNumber: 9801, courier: 'DTDC', number: 'X100', reason: 'address', by: 'order-watch' })).toBe('unread')
    expect([db.reads.filter(read => read.startsWith('rpc:')), db.tables.number_cancels]).toEqual([[], []])
  })
})

describe('D215 re-check 3, fix 3: requestCancel never cancels or moves a number kept with the courier', () => {
  beforeEach(() => carries('X200'))
  const cancel = { orderId: gid(9801), orderNumber: 9801, courier: 'DTDC' as const, number: 'X200', reason: 'address' as const, by: 'order-watch' }
  it('on, kept: answers kept, never asks the database to move it, and tells the owner and the team once', async () => {
    vi.stubEnv('AUTO_FULFIL', 'on')
    db.tables.number_cancels.push({ shop_domain: 'shop', courier: 'DTDC', number: 'X200', state: 'picked_up' })
    expect(await requestCancel(cancel)).toBe('kept')
    expect(db.reads.filter(read => read.startsWith('rpc:'))).toEqual([])
    expect(alerts).toEqual([{ kind: 'picked_up_while_cancelling', key: 'picked_up_while_cancelling:DTDC:9801:kept', headline: 'Qimati9801\'s parcel is already with DTDC (X200).', lines: ['Loupe changed nothing.', 'Ask the owner.'], orders: [9801] }])
  })
  it('re-check 4, defect 1: the kept-number alert names the orders riding in that parcel', async () => {
    vi.stubEnv('AUTO_FULFIL', 'on')
    db.tables.number_cancels.push({ shop_domain: 'shop', courier: 'DTDC', number: 'X200', state: 'picked_up' })
    expect(await requestCancel({ ...cancel, riders: [9802, 9803] })).toBe('kept')
    expect(alerts).toEqual([expect.objectContaining({ lines: ['Loupe changed nothing.', 'Also in that parcel: Qimati9802, Qimati9803.', 'Ask the owner.'], orders: [9801, 9802, 9803] })])
  })
  it('unset switch and unknown custody do not authorize changes', async () => {
    vi.stubEnv('AUTO_FULFIL', 'on')
    vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(new Date('2026-12-07T06:30:00Z')) // 12:00 IST, before X200 printed (seam C)
    expect(await requestCancel(cancel)).toBe('unread')
    vi.stubEnv('AUTO_FULFIL', '')
    db.tables.number_cancels.push({ shop_domain: 'shop', courier: 'DTDC', number: 'X200', state: 'picked_up' })
    db.reads.length = 0
    expect(await requestCancel(cancel)).toBe('kept')
    expect(db.reads).not.toContain('rpc:flow_request_cancel')
  })
})

describe('D215 seam C: every automatic cancel passes requestCancel, which holds back a number that may be in the van', () => {
  beforeEach(() => carries('X100'))
  // X100's page printed at 10:30 IST on 7 Dec, before that day's 16:30 pickup; X200's at 17:00, after it.
  const ask = (number: string, reason: 'address' | 'cancelled' = 'address', more: { deliberate?: true } = {}) => requestCancel({ orderId: gid(9801), orderNumber: 9801, courier: 'DTDC', number, reason, by: 'order-watch', ...more })
  const at = (iso: string) => { vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(new Date(iso)) }
  const rpcs = () => db.reads.filter(read => read.startsWith('rpc:'))
  const dtdc = (answer: Record<string, unknown> | null) => { vi.stubEnv('DTDC_API_KEY', 'test-key'); vi.stubGlobal('fetch', async () => (answer ? new Response(JSON.stringify({ reference_number: 'X100', ...answer }), { status: 200 }) : new Response('down', { status: 500 }))) }
  it.each(['off','shadow','on'])('10567 in %s: hub scan after pickup prevents a D switch, even with a deliberate request', async mode => {
    vi.stubEnv('AUTO_FULFIL', mode)
    at('2026-12-21T05:09:00Z')
    const number = 'X1011887500', orderId = gid(10567), printed_at = '2026-12-19T10:38:00Z'
    carries(number)
    Object.assign(db.tables.slip_prints[0], {order_id:orderId,order_number:10567,printed_at})
    db.tables.slip_pages = [{order_id:orderId,booked_number:number,printed_at}]
    dtdc({reference_number:number,status:'booked_at_hub',events:[
      {type:'booked_at_hub',event_time:Date.parse('2026-12-19T13:00:00Z')},
      {type:'pickup_completed',event_time:Date.parse('2026-12-19T12:09:00Z')}]})
    expect(await requestCancel({orderId,orderNumber:10567,number,courier:'DTDC',reason:'courier',by:'staff',deliberate:true})).toBe('kept')
    expect(rpcs()).toEqual([])
    expect(db.tables.slip_prints[0].strip).toMatchObject({tracking:{number}})
    expect(alerts).toContainEqual(expect.objectContaining({kind:'picked_up_while_cancelling',orders:[10567]}))
  })
  it.each(['off','shadow','on'])('an earlier trial pickup beats a later pre-pickup response in %s', async mode => {
    vi.stubEnv('AUTO_FULFIL',mode)
    at('2026-12-08T04:00:00Z')
    db.tables.events = [{entity_type:'order_flow',entity_id:null,event:'auto.would_fulfil',detail:{number:'X100',courier:'DTDC',proof:{by:'pickup_completed',at:'2026-12-07T11:40:00Z'}}}]
    dtdc({status:'softdata_upload',events:[{type:'softdata_upload',event_time:Date.parse('2026-12-07T05:10:00Z')}]})
    expect(await ask('X100')).toBe('unread')
    expect(rpcs()).toEqual([])
  })
  it('in the night after the pickup: not cancelled, nothing moved; the owner and the team are told once, with the reason', async () => {
    vi.stubEnv('AUTO_FULFIL', 'on')
    at('2026-12-07T12:00:00Z') // 17:30 IST
    expect(await ask('X100')).toBe('morning')
    const other = (n: number, number: string) => requestCancel({ orderId: gid(n), orderNumber: n, courier: 'DTDC', number, reason: 'address', by: 'order-watch' }) // orders with no slip row read: that number alone
    expect([await other(9802, 'X200'), await other(9803, 'X300')]).toEqual(['morning', 'morning']) // round 4: printed at 17:00, before the change; no print time at all
    alerts.splice(1)
    at('2026-12-07T20:30:00Z') // 02:00 IST
    expect(await ask('X100', 'cancelled')).toBe('morning')
    expect(rpcs()).toEqual([])
    expect(alerts).toEqual([
      { kind: 'hold_after_cutoff', key: 'hold_after_cutoff:9801:2026-12-08:X100:address', headline: 'Qimati9801 changed after the pickup time: its address changed.', lines: ['Its DTDC number X100 is not cancelled, and no new number is booked.', 'If the parcel is still in the office, keep it back. Loupe asks DTDC from 9:00 am.'], orders: [9801] },
      expect.objectContaining({ key: 'hold_after_cutoff:9801:2026-12-08:X100:cancelled', headline: 'Qimati9801 changed after the pickup time: it was cancelled in Shopify.' }),
    ])
  })
  it('manual requests and shadow mode cannot bypass custody', async () => {
    vi.stubEnv('AUTO_FULFIL', 'on')
    at('2026-12-07T12:00:00Z')
    expect(await ask('X100', 'address', { deliberate: true })).toBe('morning')
    at('2026-12-07T09:00:00Z') // 14:30 IST, before the 15:00 window (round 4)
    expect(await ask('X100')).toBe('unread')
    vi.stubEnv('AUTO_FULFIL', 'shadow'); db.reads.length = 0
    expect(await ask('X100')).toBe('unread')
    expect(db.reads).not.toContain('rpc:flow_request_cancel')
  })
  it('sent in Shopify but not yet scanned by the courier is not cancelled, and nor is anything while Shopify is down; a fulfilment a person cancelled no longer counts (Qimati10583)', async () => {
    vi.stubEnv('AUTO_FULFIL', 'on')
    at('2026-12-08T03:35:00Z') // 09:05 IST
    dtdc({ status: 'softdata_upload', events: [{ type: 'softdata_upload', event_time: Date.parse('2026-12-07T05:10:00Z') }] })
    shopify.sent = ['X100']
    for (const reason of ['address', 'cancelled'] as const) expect(await ask('X100', reason)).toBe('unread')
    expect(alerts[0]).toMatchObject({ key: 'cancel_failed:DTDC:X100:sent', headline: 'Qimati9801 was already sent with DTDC X100; nothing was cancelled.' })
    shopify.down = true
    expect(await ask('X100')).toBe('unread')
    expect(alerts.at(-1)).toMatchObject({ headline: 'Shopify could not be read for Qimati9801; nothing was cancelled.' })
    expect(rpcs()).toEqual([]); expect(db.tables.slip_prints[0].strip).toMatchObject({ tracking: { number: 'X100' } })
    // A club: the number went out on another order, not on the one that changed.
    Object.assign(shopify, { down: false, on: gid(9700) })
    db.tables.dispatch_parcels = [{ id: 'p1', shop_domain: 'shop', tracking_number: 'X100' }]
    db.tables.dispatch_parcel_orders = [{ parcel_id: 'p1', order_id: gid(9700), order_name: 'Qimati9700' }]
    expect(await ask('X100')).toBe('unread'); expect(rpcs()).toEqual([])
    shopify.status = 'CANCELLED'
    expect(await ask('X100')).toBe('requested')
  })
  it('from 09:00 the courier is asked first: unproven goes on; proven is kept and told; not read waits', async () => {
    vi.stubEnv('AUTO_FULFIL', 'on')
    at('2026-12-08T03:35:00Z') // 09:05 IST
    dtdc({ status: 'softdata_upload', events: [{ type: 'softdata_upload', event_time: Date.parse('2026-12-07T05:10:00Z') }] })
    expect(await ask('X100')).toBe('requested')
    db.reads.length = 0; db.tables.number_cancels = []; carries('X100') // the cancel took it off its slip; the next answers are about it live again
    dtdc(null)
    expect(await ask('X100')).toBe('unread')
    dtdc({ status: 'pickup_completed', events: [{ type: 'pickup_completed', event_time: Date.parse('2026-12-07T11:40:00Z') }] })
    expect(await ask('X100')).toBe('kept')
    expect(rpcs()).toEqual([])
    expect(db.tables.number_cancels).toEqual([expect.objectContaining({ number: 'X100', state: 'picked_up', reason: 'address' })])
    expect(alerts).toEqual([
      // re-check 4, defect 3: not read, told once a day to the owner and the team
      { kind: 'cancel_failed', key: 'cancel_failed:DTDC:X100:unread:2026-12-08', headline: 'Qimati9801\'s DTDC number X100 could not be read from DTDC; nothing was cancelled.', lines: ['It was to be cancelled: its address changed.', 'Loupe asks again by itself.'], orders: [9801], team: true },
      { kind: 'picked_up_while_cancelling', key: 'picked_up_while_cancelling:DTDC:9801:kept', headline: 'Qimati9801\'s parcel is already with DTDC (X100).', lines: ['Loupe changed nothing.', 'Ask the owner.'], orders: [9801] },
    ])
  })
})

describe('D215 round 4, item 3: requestCancel decides on all of the order\'s live numbers together, as the late hold does', () => {
  // Qimati9801's parcel: X100 (printed 10:30 IST on 7 Dec) and a second box X101 (printed 11:00); asked at 09:05 the next day.
  beforeEach(() => { carries('X100', ['X101']); db.tables.slip_pages!.push({ shop_domain: 'shop', order_id: gid(9801), kind: 'box', booked_number: 'X101', printed_at: '2026-12-07T05:30:00Z' }) })
  const ask = (number: string) => requestCancel({ orderId: gid(9801), orderNumber: 9801, courier: 'DTDC', number, reason: 'address', by: 'order-watch' })
  const PICKED = { status: 'pickup_completed', events: [{ type: 'pickup_completed', event_time: Date.parse('2026-12-07T11:40:00Z') }] }, WAITING = { status: 'softdata_upload', events: [{ type: 'softdata_upload', event_time: Date.parse('2026-12-07T05:40:00Z') }] }
  const courier = (answers: Record<string, Record<string, unknown> | null>) => {
    const asked: string[] = []
    vi.stubEnv('AUTO_FULFIL', 'on'); vi.stubEnv('DTDC_API_KEY', 'test-key')
    vi.stubGlobal('fetch', async (url: string) => { const number = new URL(String(url)).searchParams.get('reference_number')!; asked.push(number); const answer = answers[number]; return answer ? new Response(JSON.stringify({ reference_number: number, ...answer }), { status: 200 }) : new Response('down', { status: 500 }) })
    vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(new Date('2026-12-08T03:35:00Z'))
    return asked
  }
  const rpcs = () => db.reads.filter(read => read.startsWith('rpc:'))
  it('one box with the courier, one not (either way round): both kept, nothing cancelled, one "mixed" alert', async () => {
    for (const [first, second] of [[PICKED, WAITING], [WAITING, PICKED]]) {
      carries('X100', ['X101']); db.tables.number_cancels = []; db.reads.length = 0; alerts.length = 0
      courier({ X100: first!, X101: second! })
      expect([await ask('X100'), alerts.length]).toEqual(['kept', 1]) // the mixed answer raises its one alert, not a kept one beside it
      expect(await ask('X101')).toBe('kept')
      expect([rpcs(), db.tables.number_cancels.map(row => row.number).sort()]).toEqual([[], ['X100', 'X101']])
      // re-check 5: ONE alert for the parcel, the "mixed" one, under the order's kept key; the second box's kept answer is the same key
      expect([...new Set(alerts.map(alert => alert.key))]).toEqual(['picked_up_while_cancelling:DTDC:9801:kept'])
      expect(alerts[0]).toMatchObject({ headline: 'Qimati9801 changed after the pickup time (its address changed): one box is with the courier, one is not.' })
    }
  })
  it('both unproven: both cancelled from the first ask, and the second asks the courier nothing', async () => {
    const asked = courier({ X100: WAITING, X101: WAITING })
    expect(await ask('X100')).toBe('requested')
    expect([rpcs(), asked.sort()]).toEqual([['rpc:flow_request_cancel', 'rpc:flow_request_cancel'], ['X100', 'X101']])
    expect(await ask('X101')).toBe('already') // already off its slip: no second read
    expect(asked).toHaveLength(2)
  })
  it('one box not read: nothing cancelled, nothing kept, it waits', async () => {
    courier({ X100: PICKED, X101: null })
    expect(await ask('X100')).toBe('unread')
    expect([rpcs(), db.tables.number_cancels]).toEqual([[], []])
  })
  it('a number already off its slip is not judged by the parcel that replaced it: a stale request cannot authorize replacement', async () => {
    courier({}); vi.setSystemTime(new Date('2026-12-07T12:00:00Z')) // 17:30 IST; the slip carries X200 now (printed 17:00)
    carries('X200')
    expect([await ask('X100'), alerts]).toEqual(['unread', []])
  })
  it('in the night, either box: both wait, under one alert naming both', async () => {
    courier({}); vi.setSystemTime(new Date('2026-12-07T12:00:00Z')) // 17:30 IST
    expect([await ask('X100'), await ask('X101')]).toEqual(['morning', 'morning'])
    expect([...new Set(alerts.map(alert => alert.key))]).toEqual(['hold_after_cutoff:9801:2026-12-08:X100,X101:address']) // one key: raiseAlert sends it once
  })
})

describe('D215 round 4, item 4 (d): the print reads which live numbers are kept, in every mode', () => {
  it('on: each row with its kept live numbers; off or shadow: kept numbers remain protected', async () => {
    const { rowsOf } = await import('@/lib/slips/store')
    db.tables.number_cancels.push({ shop_domain: 'shop', courier: 'DTDC', number: 'X200', state: 'picked_up' }, { shop_domain: 'shop', courier: 'DTDC', number: 'X201', state: 'done' })
    vi.stubEnv('AUTO_FULFIL', 'on')
    expect((await rowsOf([gid(9801)]))[0]!.kept).toEqual(['X200'])
    vi.stubEnv('AUTO_FULFIL', 'shadow'); db.reads.length = 0
    expect((await rowsOf([gid(9801)]))[0]!.kept).toEqual(['X200'])
    expect(db.reads.some(read => read.startsWith('number_cancels:'))).toBe(true)
  })
})
