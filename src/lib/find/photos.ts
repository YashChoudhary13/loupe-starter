import { checkNumber, HAND_RULES } from '@/lib/dispatch/hand-number'
import { fulfilTyped, type TypedDeps } from '@/lib/dispatch/typed'
import { assignedNumber, liveNumbers } from '@/lib/flow/numbers'
import { handCourier, numberCancelled, type HandRow } from '@/lib/flow/summary'
import type { SlipPrintRow, SlipStrip } from '@/lib/slips/types'
import { pairOf, type Codes, type Pair } from './decode'
import type { OrderLive, ParcelStatus } from './query'

/**
 * D218 (P5): what a TRACKING window's photographs do once the window is read. A photograph with exactly one order barcode
 * and exactly one sticker barcode (an exact pair, `pairOf`) of a D or Tirupati parcel is the number typed on the hand
 * list for that row: it goes through the hand list's own engine (`fulfilTyped`, actor "partner photo"), which checks the
 * orders again on fresh reads and refuses what it must. An X or Delhivery sticker equal to the booked number is
 * confirmed and nothing is sent (the courier's scan fulfils it). Everything else is a line of the one report, for a
 * person, saying what to do. Nothing a model read is ever fulfilled from.
 * `PHOTO_FULFIL`: off (today's report), shadow (decides and reports, sends nothing), on.
 */
export type PhotoMode = 'off' | 'shadow' | 'on'
export const photoMode = (value: string | undefined = process.env.PHOTO_FULFIL): PhotoMode => (value === 'on' || value === 'shadow' ? value : 'off')
export const PHOTO_ACTOR = 'partner photo'
/** ponytail: the fulfilments run inside the runner's `done` request (about 2.5 s an order, two at a time); past this
 * budget the rest go to the hand list as lines. Move them to a timed job if windows grow past ~60 D and Tirupati parcels. */
export const BUDGET_MS = 80_000

/** One photograph of the window: its row (`orders` as filed, by barcode or Claude), and what its barcodes said (null: not
 * decoded). */
export interface Shot { id: string; status: ParcelStatus; orders: readonly number[]; codes: Codes | null }
export interface PairFacts {
  slip: SlipPrintRow | null
  /** Shopify now; null when it did not answer (the engine reads again before it sends). */
  live: OrderLive | null
  /** The hand list: the order's own row, and the row whose parcel names it. */
  row: HandRow | null; inRow: HandRow | null
  /** Order names that already hold the number: Dispatch parcels, live slips, slips it was cancelled on. */
  use: { orders: string[]; slips: string[]; cancelled: string[] }
}
/** `held`: orders the parcel names that are on hold now; they stay behind, as on the hand list. */
export type Plan = { act: 'fulfil'; orderId: string; travelsWith: string[]; held: string[] } | { act: 'booked' } | { act: 'already' } | { act: 'person'; say: string }
export interface PhotoResult { photos: number; fulfilled: number; would: string[]; booked: number; already: number; person: string[] }

const name = (n: number) => `Qimati${n}`
const list = (items: readonly string[]) => items.join(' and ')
const count = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`
const NO_USE: PairFacts['use'] = { orders: [], slips: [], cancelled: [] }

/**
 * Every photograph of the window that shows an order of the parcel, or its number, must show exactly that parcel: its
 * orders only, and that one number. Null when they all do, else the line for a person. A photograph without an order
 * barcode counts when it shows the number, or when Claude filed it under an order of the parcel (another box of it, or a
 * traveller that left on its own sticker): Claude's reading may stop a fulfilment, never make one.
 */
export function stray(n: string, number: string, box: readonly string[], shots: readonly Shot[]): string | null {
  const inBox = (order: number) => box.includes(name(order)), numbers = (codes: Codes) => codes.stickers.map(item => item.number)
  for (const { codes, status, orders } of shots) {
    if (!codes?.orders.length) {
      if (codes && numbers(codes).includes(number)) return `${number} is also on a photo without an order barcode. Check it, then type ${number} for ${n} on the hand list.`
      const guessed = status === 'matched' ? orders.filter(inBox).map(name) : []
      if (guessed.length) return `A photo without an order barcode looks like ${list(guessed)} (Claude's guess). Check it, then type ${number} for ${n} on the hand list.`
      continue
    }
    if (!codes.orders.some(inBox) && !numbers(codes).includes(number)) continue
    const strangers = codes.orders.filter(order => !inBox(order)).map(name)
    if (strangers.length && numbers(codes).includes(number)) return `${number} is on the photos of ${n} and ${list(strangers)}. Check them, then type the number on the hand list.`
    if (strangers.length) return `One photo shows ${list(codes.orders.map(name))} together. Check it, then type ${number} for ${n} on the hand list.`
    const others = numbers(codes).filter(other => other !== number)
    if (others.length) return `The photos of ${n}'s parcel show ${list([number, ...others])}. Check them, then type the right number on the hand list.`
    if (!codes.stickers.length) return `A photo of ${list(codes.orders.map(name))} shows no courier barcode, so it may be another parcel. Check it, then type ${number} for ${n} on the hand list.`
  }
  return null
}

/** Every number the slip's parcel may travel on: its own, its boxes', the re-sends', or its carrier's. */
const bookedOn = (strip: SlipStrip) => new Set([assignedNumber(strip)?.number, ...liveNumbers(strip).map(held => held.number), ...(strip.tracking?.resent ?? []).map(sent => sent.number)].filter((n): n is string => !!n))
const scannable = (strip: SlipStrip) => { const own = assignedNumber(strip); return !!own && (own.courier === 'Delhivery' || /^X/.test(own.number)) }

/** A sticker that is not what the slip says. Typed on the hand list only where the row takes exactly that shape. */
function mismatch(n: string, number: string, strip: SlipStrip, row: HandRow | null): string {
  if (strip.tracking?.cancelled?.includes(number)) return `${n} left on ${number}, which was cancelled. Ask the owner.`
  const own = assignedNumber(strip)
  if (own) return `${n} left on ${number}, not on its booked ${own.number}, which is unused. Ask the owner.`
  if (numberCancelled(strip)) return `${n} left on ${number}, but its number was cancelled and its new slip has not printed. Ask the owner.`
  if (row && checkNumber(row.courier, number).tone === 'ok') return `Type ${number} for ${n} on the hand list.`
  const courier = handCourier(strip)
  return `${n}'s photo shows ${number}, but its slip says ${courier ? HAND_RULES[courier].name : 'no courier'}. Ask the owner.`
}

/** One exact pair, from facts read before. Pure. Fulfil only when every check holds; any doubt is a line for a person. */
export function planPair(pair: Pair, f: PairFacts, shots: readonly Shot[]): Plan {
  const n = name(pair.order), number = pair.number
  const person = (say: string): Plan => ({ act: 'person', say })
  if (f.live && !f.live.found) return person(`${n} is not an order in Shopify, but its parcel was photographed with ${number}. Ask the owner.`)
  if (f.live?.cancelled) return person(`${n} is cancelled, but its parcel was photographed with ${number}. Ask the owner.`)
  if (f.live?.shippedAt) {
    if (f.live.tracking.some(item => item.number === number)) return { act: 'already' }
    return person(`${n} is already fulfilled with ${list(f.live.tracking.map(item => item.number)) || 'no number (By hand)'}, but its photo shows ${number}. Ask the owner.`)
  }
  if (!f.slip) return person(`${n} has no slip from Loupe, but its parcel was photographed with ${number}. Ask the owner.`)
  const strip = f.slip.strip
  if ((pair.kind === 'X' || pair.kind === 'Delhivery') && bookedOn(strip).has(number)) return { act: 'booked' }
  const want = pair.kind === 'D' ? 'D tracking' : pair.kind === 'Tirupati' ? 'Tirupati' : null
  // A slip printed with its own number (a D booking before 3 Dec) travels on that number only.
  if (!want || handCourier(strip) !== want || (assignedNumber(strip) && assignedNumber(strip)?.number !== number)) return person(mismatch(n, number, strip, f.row))
  // A D or Tirupati sticker on its own courier's slip. The parcel is the row and the orders it sends or will send.
  const box = f.row ? [f.row.orderName, ...f.row.travelsWith, ...f.row.waiting] : [n]
  const odd = stray(n, number, box, shots)
  if (odd) return person(odd)
  if (!f.row) {
    if (f.inRow?.held.includes(n)) return person(`${n} is on hold, but its parcel was photographed with ${number}. Ask the owner.`)
    if (f.inRow) return person(`${n} travels in ${f.inRow.orderName}'s parcel. Check it, then type ${number} for ${f.inRow.orderName} on the hand list.`)
    return person(`${n} is not on the hand list (on hold, or a page of it waits), but its parcel was photographed with ${number}. Ask the owner.`)
  }
  if (!f.row.inProgress) return person(`${n} is not In progress in Shopify, so it was not fulfilled. Retry its In progress mark on Print slips, then type ${number} for it on the hand list.`)
  // The hand list tells the desk this before Fulfil; a parcel that left cannot be asked, so a person decides.
  if (f.row.cancelled.length) return person(`${n} was not fulfilled: ${f.row.cancelled.map(other => `${other} is cancelled.`).join(' ')} Take its items out of this parcel, then type ${number} for ${n} on the hand list.`)
  if (f.use.cancelled.length) return person(`${number} was cancelled (${list(f.use.cancelled)}). Check the sticker on ${n}'s parcel.`)
  const holders = [...new Set([...f.use.orders, ...f.use.slips])].filter(other => !box.includes(other))
  if (holders.length) return person(`${number} is already on ${list(holders)}. Check the sticker on ${n}'s parcel.`)
  return { act: 'fulfil', orderId: f.row.orderId, travelsWith: [...f.row.travelsWith], held: [...f.row.held] }
}

export interface PhotoDeps {
  /** The hand list's engine and its reads (`typedDeps`), the same the Fulfil button uses. */
  typed: TypedDeps
  slips(numbers: readonly number[]): Promise<SlipPrintRow[]>
  handList(): Promise<HandRow[]>
  /** Null when Shopify did not answer. */
  live(number: number): Promise<OrderLive | null>
  record(photoIds: readonly string[], detail: Record<string, unknown>): Promise<void>
  now(): number
}

/** The window's photographs, decided. `on` fulfils through `fulfilTyped`; `shadow` sends nothing and lists what it would. */
export async function judgePhotos(shots: readonly Shot[], mode: 'shadow' | 'on', deps: PhotoDeps, parcelsUrl: string): Promise<PhotoResult> {
  const start = deps.now()
  const single = shots.filter(shot => shot.codes?.orders.length === 1), numbers = [...new Set(single.map(shot => shot.codes!.orders[0]))]
  const slipOf = new Map<number, SlipPrintRow>()
  for (const slip of [...await deps.slips(numbers)].sort((a, b) => a.printed_at.localeCompare(b.printed_at))) slipOf.set(slip.order_number, slip)
  const liveOf = new Map<number, OrderLive | null>()
  for (let at = 0; at < numbers.length; at += 5) await Promise.all(numbers.slice(at, at + 5).map(async n => liveOf.set(n, await deps.live(n).catch(() => null))))
  // One decision per parcel: the same order and sticker on two photographs is one parcel.
  const pairs = new Map<string, { pair: Pair; ids: string[] }>()
  for (const shot of single) {
    const pair = pairOf(shot.codes!)
    if (pair) pairs.set(`${pair.order}|${pair.number}`, { pair, ids: [...(pairs.get(`${pair.order}|${pair.number}`)?.ids ?? []), shot.id] })
  }
  const hand = (pair: Pair) => pair.kind === 'D' || pair.kind === 'Tirupati'
  const typeable = (pair: Pair) => { const slip = slipOf.get(pair.order); return !!slip && !!handCourier(slip.strip) }
  const needRows = [...pairs.values()].some(({ pair }) => hand(pair) || typeable(pair))
  const rows = needRows ? await deps.handList().catch(() => null) : []
  const rowOf = (n: string) => rows?.find(row => row.orderName === n) ?? null
  const inRowOf = (n: string) => rows?.find(row => [...row.travelsWith, ...row.waiting, ...row.held, ...row.cancelled].includes(n)) ?? null

  const person = new Set<string>(), booked = new Set<number>(), already = new Set<number>(), would: string[] = []
  const done = new Map<string, string>() // order name -> the number this run fulfilled it with (or would have)
  let fulfilled = 0
  // An audit row that fails to write must never turn a known outcome into an error.
  const note = (ids: readonly string[], detail: Record<string, unknown>) => deps.record(ids, { mode, ...detail }).catch(cause => console.error('find: a photo decision was not recorded:', cause instanceof Error ? cause.message : cause))
  const decide = async ({ pair, ids }: { pair: Pair; ids: string[] }) => {
    const n = name(pair.order), number = pair.number
    let plan: Plan
    try {
      if (done.get(n) === number) return // it travelled in a parcel this run already fulfilled
      if (hand(pair) && !rows) plan = { act: 'person', say: `Loupe could not read the hand list, so ${n} was not fulfilled. Type ${number} for it on the hand list.` }
      else {
        const use = hand(pair) ? await numberUse(deps.typed, number) : NO_USE
        plan = planPair(pair, { slip: slipOf.get(pair.order) ?? null, live: liveOf.get(pair.order) ?? null, row: rowOf(n), inRow: inRowOf(n), use }, shots)
      }
      if (plan.act === 'fulfil' && deps.now() - start > BUDGET_MS) plan = { act: 'person', say: `Not fulfilled in time: type ${number} for ${n} on the hand list.` }
      // A held order of the parcel stays behind, as the hand list says; the report names it.
      const stays = (held: readonly string[]) => { for (const other of held) person.add(`${other} is on hold. It does not go with ${number} (${n}'s parcel).`) }
      if (plan.act === 'fulfil' && mode === 'shadow') {
        stays(plan.held)
        would.push(`${[n, ...plan.travelsWith].join(' + ')} ${number}`)
        for (const other of [n, ...plan.travelsWith]) done.set(other, number)
        await note(ids, { order: pair.order, kind: pair.kind, number, outcome: 'would_fulfil', travelsWith: plan.travelsWith })
        return
      }
      if (plan.act === 'fulfil') {
        const outcome = await fulfilTyped({ orderId: plan.orderId, number, travelsWith: plan.travelsWith }, PHOTO_ACTOR, deps.typed)
        fulfilled += outcome.fulfilled
        if (outcome.fulfilled) stays(plan.held)
        if (outcome.ok) for (const other of [n, ...plan.travelsWith]) done.set(other, number)
        if (outcome.ok && !outcome.fulfilled) already.add(pair.order)
        const left = outcome.lines.filter(line => !line.sent).map(line => line.say)
        if (!outcome.ok) person.add(`${n}, ${number}: ${outcome.fulfilled ? `${outcome.say} ${left.join(' ')}` : outcome.say}`)
        await note(ids, { order: pair.order, kind: pair.kind, number, outcome: outcome.ok ? 'fulfilled' : 'refused', fulfilled: outcome.fulfilled, say: outcome.say })
        return
      }
    } catch (cause) {
      plan = { act: 'person', say: `Loupe could not check ${n} (${cause instanceof Error ? cause.message : 'no answer'}), so nothing was sent. Type ${number} for it on the hand list.` }
    }
    if (plan.act === 'booked') booked.add(pair.order)
    if (plan.act === 'already') already.add(pair.order)
    if (plan.act === 'person') person.add(plan.say)
    await note(ids, { order: pair.order, kind: pair.kind, number, outcome: plan.act, ...(plan.act === 'person' ? { say: plan.say } : {}) })
  }
  // Rows first, two at a time (each order is in one row only, and a number seen in two rows stops both); then the rest,
  // which may be an order a row's parcel just took.
  const all = [...pairs.values()], first = all.filter(({ pair }) => rowOf(name(pair.order))), then = all.filter(item => !first.includes(item))
  for (let at = 0; at < first.length; at += 2) await Promise.all(first.slice(at, at + 2).map(decide))
  for (const item of then) await decide(item)

  // Photographs that are not a pair.
  const decided = new Set(all.map(({ pair }) => pair.order)), guesses: string[] = []
  let unmatched = 0
  for (const shot of shots) {
    const codes = shot.codes
    if (codes && pairOf(codes)) continue
    // No order barcode: Claude's reading (checked against Shopify's PIN code) is shown as a guess, beside the sticker decoded.
    if (!codes?.orders.length) { if (shot.status === 'matched' && shot.orders.length) guesses.push(`${name(shot.orders[0])}${codes?.stickers.length ? ` with ${list(codes.stickers.map(item => item.number))}` : ''}`); else unmatched++; continue }
    if (codes.orders.length > 1) { person.add(`One photo shows ${list(codes.orders.map(name))}${codes.stickers.length ? ` with ${list(codes.stickers.map(item => item.number))}` : ''}. Check it at ${parcelsUrl}.`); continue }
    const order = codes.orders[0], n = name(order), live = liveOf.get(order), slip = slipOf.get(order)
    if (decided.has(order) || done.has(n)) continue
    if (live?.cancelled) person.add(`${n} is cancelled, but its parcel was photographed. Ask the owner.`)
    else if (live?.shippedAt) already.add(order)
    else if (codes.stickers.length > 1) person.add(`${n}'s photo shows two numbers, ${list(codes.stickers.map(item => item.number))}. Ask the owner which one it left on.`)
    else if (slip && scannable(slip.strip)) booked.add(order)
    else person.add(`${n}: no courier barcode was read from its photo. Read the number on it in Find, then type it on the hand list.`)
  }
  if (guesses.length) person.add(`${count(guesses.length, 'photo')} without an order barcode; Claude's guess: ${[...new Set(guesses)].join(', ')}. Check ${guesses.length === 1 ? 'it' : 'them'} in Find.`)
  if (unmatched) person.add(`${count(unmatched, 'photo')} could not be matched to an order. Check ${unmatched === 1 ? 'it' : 'them'} at ${parcelsUrl}.`)
  return { photos: shots.length, fulfilled, would, booked: booked.size, already: already.size, person: [...person] }
}

async function numberUse(typed: TypedDeps, number: string): Promise<PairFacts['use']> {
  const [orders, slips, cancelled] = await Promise.all([typed.ordersWith(number), typed.liveSlips(number), typed.cancelledSlips(number)])
  return { orders: orders.map(row => row.order_name), slips: slips.map(row => row.order_name), cancelled: cancelled.map(row => row.order_name) }
}

const REPORT_MAX = 3900 // one WhatsApp text holds 4,096 characters
const WOULD_SHOWN = 30

/** The one message after END: counts first, then only what needs a person, each saying what to do. */
export function photoReport(result: PhotoResult, mode: 'shadow' | 'on'): string {
  if (!result.photos) return '📦 *Tracking window*: no parcel photo reached Loupe in this window.'
  const lines = [`📦 *Tracking window*${mode === 'shadow' ? ' (trial: nothing was sent to Shopify)' : ''}: ${count(result.photos, 'photo')}.`]
  // The list is capped so the lines for a person always fit; every decision is also a `parcel.photo` event.
  const shown = result.would.slice(0, WOULD_SHOWN).join(', ') + (result.would.length > WOULD_SHOWN ? ` and ${result.would.length - WOULD_SHOWN} more` : '')
  lines.push(mode === 'on' ? `✅ Fulfilled from the photos: ${count(result.fulfilled, 'order')}` : `🧪 Would fulfil from the photos: ${result.would.length}${result.would.length ? ` (${shown})` : ''}`)
  lines.push(`☑️ X and Delhivery parcels: ${result.booked} (their scan fulfils them)`)
  if (result.already) lines.push(`✔️ Already fulfilled: ${count(result.already, 'order')}`)
  lines.push(result.person.length ? `👀 *For a person* (${result.person.length}):` : 'Nothing needs a person.')
  for (const say of result.person) lines.push(`• ${say}`)
  const text = lines.join('\n')
  return text.length > REPORT_MAX ? `${text.slice(0, REPORT_MAX)}…` : text
}
