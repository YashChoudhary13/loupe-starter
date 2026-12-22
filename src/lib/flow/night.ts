import type { CourierId } from '@/lib/couriers/types'
import { delhiveryProof, dtdcProof, readStates, type Trail, type TrailRead } from '@/lib/couriers/proof'
import type { SlipStrip } from '@/lib/slips/types'
import { istDay } from './day'
import { assignedNumber } from './numbers'
import { heldReason, type FlowOrder } from './react'
import { cancelledOrRefunded, handCourier } from './summary'

/**
 * D230, the midnight report (owner, 22 Dec 2026: "if any parcel is not picked up the whole day, let the team know in midnight
 * report same day"). 23:55 IST, after the couriers' evening scans: every parcel of the last week that was packed or left on a
 * photograph, against the courier's own scans. Pure rules and one run; it only reads and sends one report.
 * - Photographed, or fulfilled, and the courier shows no pickup scan: the courier has to answer for it.
 * - Packed before the day's photographs, in none of them, no scan: it is still in the office.
 * A Delhivery parcel is collected the working day after it is booked, so today's are not late. A D or Tirupati number has no
 * scan Loupe can read (DTDC's tracking answers nothing for a D number, checked on 21 Dec's a day later): its photograph fulfils
 * it, so one packed, not photographed and still open is what is told. Nothing is told on a Sunday: no courier comes.
 */
export const NIGHT_DAYS = 7
/** How long one night reads the couriers; what it did not reach is named as not read. */
export const NIGHT_READ_MS = 120_000
/** A channel that did not confirm is sent to again, this long after. */
const SENDS = 3, RESEND_MS = 20_000
export const nightKey = (day: string): string => `night:${day}`
export const NIGHT_ACTOR = 'night-check'
/** The couriers whose parcels leave the office only by their pickup, numbered by hand. */
const BY_PHOTO: ReadonlySet<string> = new Set(['D tracking', 'Tirupati', 'India Post'])

export interface NightSlip { order_id: string; order_number: number; strip: SlipStrip; printed_at: string; settled_at: string | null; held_at: string | null }
export interface NightFacts {
  now: Date
  slips: readonly NightSlip[]
  /** When each order passed the packing check. */
  packed: ReadonlyMap<string, string>
  /** When a parcel photograph showed each number, and when the last window of today began (null: no photographs came today). */
  photos: ReadonlyMap<string, string>; photosFrom: string | null
  /** When the page that booked each number printed. */
  booked: ReadonlyMap<string, string>
  /** Numbers a courier's scan was already seen on. */
  scanned: ReadonlySet<string>
}
export interface NightParcel { courier: string; read: CourierId | null; number: string | null; orders: { id: string; number: number; settled: boolean }[]; packed: string | null; shown: string | null; booked: number }
export interface Missed { parcel: NightParcel; why: 'courier' | 'office' }

const DAY_MS = 86_400_000
const before = (a: string | null | undefined, b: string) => !!a && Date.parse(a) <= Date.parse(b)

/** The parcels a pickup was due for today, before any courier is asked. A held order is not going anywhere. */
export function dueToday(f: NightFacts): NightParcel[] {
  const day = istDay(f.now), until = f.photosFrom ?? f.now.toISOString(), parcels = new Map<string, NightParcel>()
  for (const slip of f.slips) {
    const assigned = assignedNumber(slip.strip), hand = handCourier(slip.strip)
    if ((slip.held_at && !slip.settled_at) || (!assigned && !(hand && BY_PHOTO.has(hand) && !slip.settled_at)) || slip.strip.takenOut) continue
    const read = assigned && !hand ? assigned.courier : null
    if (!read && slip.settled_at) continue // a hand number that was sent: its photograph or the desk said it left
    const key = read ? assigned!.number : `order:${slip.order_number}`, packed = f.packed.get(slip.order_id) ?? null
    const one = parcels.get(key) ?? { courier: read ?? hand!, read, number: read ? assigned!.number : null, orders: [], packed: null, shown: read ? f.photos.get(assigned!.number) ?? null : null,
      booked: Date.parse((read && f.booked.get(assigned!.number)) || slip.printed_at) }
    one.orders.push({ id: slip.order_id, number: slip.order_number, settled: !!slip.settled_at })
    if (packed && (!one.packed || packed > one.packed)) one.packed = packed // the last of a club to be packed closes the box
    parcels.set(key, one)
  }
  return [...parcels.values()].filter(parcel => {
    if (parcel.number && f.scanned.has(parcel.number)) return false
    if (parcel.read === 'Delhivery' && istDay(new Date(parcel.booked)) >= day) return false
    return !!parcel.shown || parcel.orders.some(order => order.settled) || before(parcel.packed, until)
  })
}

/** Of those, what the couriers and Shopify say is still not picked up. `unread`: its courier did not answer. */
export function missed(parcels: readonly NightParcel[], trails: ReadonlyMap<string, Trail>, orders: ReadonlyMap<string, FlowOrder>): { missed: Missed[]; unread: NightParcel[] } {
  const out: Missed[] = [], unread: NightParcel[] = []
  for (const parcel of parcels) {
    const known = parcel.orders.map(order => orders.get(order.id)).filter((order): order is FlowOrder => !!order)
    const sent = (order: FlowOrder) => order.fulfillmentStatus === 'FULFILLED' || order.fulfillments.some(f => !['CANCELLED', 'ERROR', 'FAILURE'].includes(f.status) && f.tracking.some(info => info.number?.replace(/\s+/g, '').toUpperCase() === parcel.number))
    const going = known.filter(order => !cancelledOrRefunded(order) && (sent(order) || !heldReason(order)))
    if (known.length && !going.length) continue // cancelled or on hold: it was not to go
    const left = !!parcel.shown || going.some(sent)
    if (!parcel.read) { if (!left) out.push({ parcel, why: 'office' }); continue }
    const trail = trails.get(parcel.number!)
    if (!trail) { unread.push(parcel); continue }
    const proof = (parcel.read === 'DTDC' ? dtdcProof : delhiveryProof)(trail, parcel.booked)
    // Cancelled, returned, or a scan older than the booking: the courier-scan job tells those as their own alerts.
    if (!proof.proven && (proof.why === 'waiting' || (proof.why === 'unknown' && proof.at === undefined))) out.push({ parcel, why: left ? 'courier' : 'office' })
  }
  return { missed: out, unread }
}

const dayWord = (iso: string) => new Date(iso).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', timeZone: 'Asia/Kolkata' })
const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`
/** The team's WhatsApp template holds one line of 400 characters, so the parcels are told in parts of this many characters. */
const PART = 300
/** The report, in messages. Empty when every parcel was picked up and every courier answered. */
export function nightReport(now: Date, found: ReturnType<typeof missed>): { headline: string; lines: string[] }[] {
  const today = dayWord(now.toISOString()), name = (parcel: NightParcel) => {
    const since = parcel.shown ?? parcel.packed, old = since && dayWord(since) !== today ? `, since ${dayWord(since)}` : ''
    return `${parcel.orders.map(order => order.number).sort((a, b) => a - b).join('+')} (${parcel.courier}${old})`
  }
  const oldest = (a: NightParcel, b: NightParcel) => Math.min(...a.orders.map(order => order.number)) - Math.min(...b.orders.map(order => order.number))
  const of = (why: Missed['why']) => found.missed.filter(item => item.why === why).map(item => item.parcel).sort(oldest).map(name)
  const parts = (label: string, items: readonly string[]) => items.reduce<string[]>((lines, item) => {
    const last = lines.at(-1)
    if (last === undefined || last.length + item.length + 2 > PART) return [...lines, `${label} ${item}`]
    return [...lines.slice(0, -1), `${last}, ${item}`]
  }, [])
  const lines = [...parts('Packed but still in the office, look for:', of('office')), ...parts('In the photos but no courier scan, ask the courier:', of('courier')),
    ...parts('The courier did not answer for:', [...found.unread].sort(oldest).map(name))]
  if (!lines.length) return []
  const headline = found.missed.length ? `Not picked up today, ${today}: ${plural(found.missed.length, 'parcel')}.` : `Pickup check, ${today}: ${plural(found.unread.length, 'parcel')} could not be checked.`
  const messages: { headline: string; lines: string[] }[] = []
  for (const line of lines) {
    const last = messages.at(-1)
    if (last && [headline, ...last.lines, line].join('; ').length <= 390) last.lines.push(line)
    else messages.push({ headline, lines: [line] })
  }
  return messages
}

export type NightChannel = 'owner' | 'team'
export interface NightDeps {
  facts(now: Date, since: string): Promise<Omit<NightFacts, 'now'>>
  orders(ids: readonly string[]): Promise<FlowOrder[]>
  trails: Partial<Record<CourierId, TrailRead>>
  state(key: string): Promise<unknown>
  save(key: string, value: unknown): Promise<void>
  /** The day report's sender: each channel's outcome (sent, waiting, off, failed). */
  send(report: { headline: string; lines: string[] }, key: string, channels: readonly NightChannel[]): Promise<Partial<Record<NightChannel, string>>>
  record(event: string, detail: Record<string, unknown>, by: string): Promise<void>
  clock?(): number
  sleep?(ms: number): Promise<unknown>
}
export async function nightCheck(now: Date, deps: NightDeps): Promise<Record<string, unknown>> {
  const { clock = Date.now, sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms)) } = deps, day = istDay(now)
  if (new Date(`${day}T00:00:00Z`).getUTCDay() === 0) return { day, skipped: 'no courier comes on a Sunday' }
  if (await deps.state(nightKey(day))) return { day, sent: 'already' }
  const until = clock() + NIGHT_READ_MS, facts = await deps.facts(now, new Date(now.getTime() - NIGHT_DAYS * DAY_MS).toISOString())
  const due = dueToday({ now, ...facts }), trails = new Map<string, Trail>()
  await Promise.all((['DTDC', 'Delhivery'] as const).map(async id => {
    const track = deps.trails[id], numbers = due.filter(parcel => parcel.read === id).map(parcel => parcel.number!)
    if (track && numbers.length) for (const [number, trail] of await readStates({ id, track }, numbers, until, { clock, sleep })) trails.set(number, trail)
  }))
  // Shopify is asked only about the parcels no scan was seen on.
  const open = missed(due, trails, new Map()), ids = [...open.missed.map(item => item.parcel), ...open.unread].flatMap(parcel => parcel.orders.map(order => order.id))
  const found = missed([...open.missed.map(item => item.parcel), ...open.unread], trails, new Map((await deps.orders(ids)).map(order => [order.id, order])))
  const report = nightReport(now, found), numbers = (list: readonly NightParcel[]) => list.flatMap(parcel => parcel.orders.map(order => order.number)).sort((a, b) => a - b)
  const outcome = { day, checked: due.length, office: numbers(found.missed.filter(item => item.why === 'office').map(item => item.parcel)), courier: numbers(found.missed.filter(item => item.why === 'courier').map(item => item.parcel)), unread: numbers(found.unread) }
  const channels: Partial<Record<NightChannel, string>>[] = []
  for (const [at, part] of report.entries()) {
    let to: NightChannel[] = ['owner', 'team']
    for (let tries = 0; to.length && tries < SENDS; tries++) { // the same key each time: the bot never sends one twice
      if (tries) await sleep(RESEND_MS)
      channels[at] = { ...channels[at], ...await deps.send(part, `night_report:${day}:${at + 1}`, to) }
      to = to.filter(channel => channels[at][channel] === 'waiting')
    }
  }
  await deps.save(nightKey(day), { at: now.toISOString(), ...outcome, channels })
  await deps.record('order_flow.night_check', { ...outcome, channels }, NIGHT_ACTOR)
  return { ...outcome, messages: report.length, channels }
}
