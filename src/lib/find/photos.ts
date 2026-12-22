import { checkNumber, HAND_RULES } from '@/lib/dispatch/hand-number'
import { fulfilTyped, type TypedDeps } from '@/lib/dispatch/typed'
import { assignedNumber, liveNumbers } from '@/lib/flow/numbers'
import { handCourier, numberCancelled, type HandRow } from '@/lib/flow/summary'
import type { SlipPrintRow, SlipStrip } from '@/lib/slips/types'
import { codesOf, pairOf, type Codes, type Pair, type StickerKind } from './decode'
import type { OrderLive, ParcelStatus } from './query'

/**
 * D218 (P5): what a TRACKING window's photographs do once the window is read. A photograph with exactly one order barcode
 * and exactly one sticker barcode (an exact pair, `pairOf`) of a D or Tirupati parcel is the number typed on the hand
 * list for that row: it goes through the hand list's own engine (`fulfilTyped`, actor "partner photo"), which checks the
 * orders again on fresh reads and refuses what it must. An X or Delhivery sticker equal to the booked number is
 * confirmed and nothing is sent from here. Everything else is a line of the one report, for a person, saying what to do.
 * D229 (the owner, 22 Dec: "keep images as final say, since if there's a image then that parcel has been taken
 * definitely"): a confirmed X or Delhivery parcel is taken, and the courier-scan job fulfils it at its next run with its own
 * checks, without waiting for the scan (`auto-before.ts`). A photograph on which one of the two barcodes did not read is
 * completed (`complete`) from Loupe's booking, or from the order Claude read and Shopify's PIN code confirmed. A D or
 * Tirupati number only Claude read is still a person's: no booking says it is right.
 * `PHOTO_FULFIL`: off (today's report), shadow (decides and reports, sends nothing), on.
 */
export type PhotoMode = 'off' | 'shadow' | 'on'
export const photoMode = (value: string | undefined = process.env.PHOTO_FULFIL): PhotoMode => (value === 'on' || value === 'shadow' ? value : 'off')
export const PHOTO_ACTOR = 'partner photo'
/** ponytail: the fulfilments run inside the runner's `done` request (about 2.5 s an order, two at a time); no new one starts
 * this long after `finishWindow` began, so the report goes before Cloudflare's 100 s; the rest go to the hand list as
 * lines. Move them to a timed job if windows grow past ~40 D and Tirupati parcels. */
export const BUDGET_MS = 60_000

/** One photograph of the window: its row (`orders` as filed, by barcode or Claude), and what its barcodes said (null: not
 * decoded). */
export interface Shot { id: string; status: ParcelStatus; orders: readonly number[]; codes: Codes | null; problem: string | null
  /** The barcode reader did not read it in time (or could not): nothing is fulfilled from it, and it is named. */
  unread?: boolean
  /** The courier number as Claude read it. */
  sticker?: string | null
  /** The one barcode that was read, where `complete` added the other. */
  read?: 'number' | 'order' | 'none' }
export interface PairFacts {
  slip: SlipPrintRow | null
  /** Shopify now; null when it did not answer (the engine reads again before it sends). */
  live: OrderLive | null
  /** The hand list: the order's own row, and the row whose parcel names it. */
  row: HandRow | null; inRow: HandRow | null
  /** Order names that already hold the number: Dispatch parcels, live slips, slips it was cancelled on. */
  use: { orders: string[]; slips: string[]; cancelled: string[] }
  /** Other photographed orders whose slips travel on this number (an X carrier's riders). */
  sharing?: readonly string[]
}
/** `held`: orders the parcel names that are on hold now; they stay behind, as on the hand list. `waiting`: its orders not
 * In progress yet, not held; they get the same number later, on their own rows. */
export type Plan = { act: 'fulfil'; orderId: string; travelsWith: string[]; held: string[]; waiting: string[] } | { act: 'booked' } | { act: 'already' } | { act: 'person'; say: string }
/** `taken`: X and Delhivery parcels photographed on their booked number, not fulfilled yet: the job's next run fulfils them
 * (D229). `waiting`: ones whose photograph does not show the number: the courier's scan fulfils them. `notFulfilled`, `noTracking`, `cancelled`, `unknown`, `twice` and `check` are today's report's own checks,
 * kept. `readerOff`: no photograph of the window was decoded, so nothing was fulfilled from them. */
export interface PhotoResult {
  photos: number; filed: number; fulfilled: number; would: string[]; taken: number[]; waiting: number[]; already: number; readerOff: boolean
  notFulfilled: number[]; noTracking: number[]; cancelled: number[]; unknown: number[]; twice: number[]; person: string[]
  check: { photos: number; problems: [string, number][] }
  /** Photo id and its line: every photograph a line for a person is about, unless it was a fulfilled pair. It goes back to
   * Find's "To check" with that line, so nothing a person must do lives only in the WhatsApp report. */
  toCheck: [string, string][]
  /** Photo id and its order: a photograph Claude could not read, whose booked number names its parcel. Filed in Find under it. */
  toFile: [string, number][]
}

const name = (n: number) => `Qimati${n}`
const list = (items: readonly string[]) => items.join(' and ')
const count = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`
const NO_USE: PairFacts['use'] = { orders: [], slips: [], cancelled: [] }

/**
 * Every photograph of the window that shows an order of the parcel, or its number, must show exactly that parcel: its
 * orders only, and that one number. Null when they all do, else the line for a person. A photograph without an order
 * barcode counts when it shows the number, or when Claude filed it under an order of the parcel (another box of it, or a
 * traveller that left on its own sticker) and `complete` could not make it whole: that stops a fulfilment.
 */
export function stray(n: string, number: string, box: readonly string[], shots: readonly Shot[], how: { allowed?: ReadonlySet<string>; strict?: boolean } = {}): string | null {
  // `allowed`: the numbers this parcel may show (an X parcel's boxes and re-sends too). Not `strict` (an X or Delhivery
  // number, which nothing here fulfils): only another number, or the number on another parcel, is a line.
  const allowed = how.allowed ?? new Set([number]), strict = how.strict ?? true
  const inBox = (order: number) => box.includes(name(order)), numbers = (codes: Codes) => codes.stickers.map(item => item.number)
  const ours = (codes: Codes) => numbers(codes).some(other => allowed.has(other))
  for (const { codes, status, orders } of shots) {
    if (!codes?.orders.length) {
      if (!strict) continue
      if (codes && numbers(codes).includes(number)) return `${number} is also on a photo without an order barcode. Check it, then type ${number} for ${n} on the hand list.`
      const guessed = status === 'matched' ? orders.filter(inBox).map(name) : []
      if (guessed.length) return `A photo without an order barcode looks like ${list(guessed)} (Claude's guess). Check it, then type ${number} for ${n} on the hand list.`
      continue
    }
    if (!codes.orders.some(inBox) && !ours(codes)) continue
    const strangers = codes.orders.filter(order => !inBox(order)).map(name)
    if (strangers.length && ours(codes)) return `${number} is on the photos of ${n} and ${list(strangers)}. ${strict ? 'Check them, then type the number on the hand list.' : 'Ask the owner.'}`
    if (strangers.length) { if (strict) return `One photo shows ${list(codes.orders.map(name))} together. Check it, then type ${number} for ${n} on the hand list.`; continue }
    const others = numbers(codes).filter(other => !allowed.has(other))
    if (others.length) return `The photos of ${n}'s parcel show ${list([number, ...others])}. ${strict ? 'Check them, then type the right number on the hand list.' : 'Ask the owner which one it left on.'}`
    if (!codes.stickers.length && strict) return `A photo of ${list(codes.orders.map(name))} shows no courier barcode, so it may be another parcel. Check it, then type ${number} for ${n} on the hand list.`
  }
  return null
}

/** Every number the slip's parcel may travel on: its own, its boxes', the re-sends', or its carrier's. */
export const bookedOn = (strip: SlipStrip) => new Set([assignedNumber(strip)?.number, ...liveNumbers(strip).map(held => held.number), ...(strip.tracking?.resent ?? []).map(sent => sent.number)].filter((n): n is string => !!n))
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
  if ((pair.kind === 'X' || pair.kind === 'Delhivery') && bookedOn(strip).has(number)) {
    // Nothing is sent for it, but another photograph of the parcel showing another number is a line (a V sticker on it).
    const odd = stray(n, number, [n, ...(f.sharing ?? [])], shots, { allowed: bookedOn(strip), strict: false })
    return odd ? person(odd) : { act: 'booked' }
  }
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
  return { act: 'fulfil', orderId: f.row.orderId, travelsWith: [...f.row.travelsWith], held: [...f.row.held], waiting: [...f.row.waiting] }
}

export const HAND: Partial<Record<StickerKind, string>> = { D: 'D tracking', Tirupati: 'Tirupati' }
/** The newest slip of each order. */
const newestSlips = (slips: readonly SlipPrintRow[]) => new Map([...slips].sort((a, b) => a.printed_at.localeCompare(b.printed_at)).map(slip => [slip.order_number, slip]))

/**
 * D229: a photograph on which only one of the two barcodes read (or neither), completed where the other is certain; the rest
 * are left as they are. On the 51 of 18 to 22 Dec with only an X barcode, 50 were the booking of one order and the last a
 * misread that no order carries; Claude's readings agreed with the barcodes on all 102 stickers and 47 orders.
 * - An X or Delhivery number Loupe booked: for the order on the photograph (its barcode, or Claude's confirmed reading), or,
 *   when Claude read no order at all, for the one slip that carries it. A number only Claude read counts too when it is the
 *   very number booked for that order.
 * - A D or Tirupati barcode: for the order Claude read and the PIN code confirmed, when that is its slip's courier.
 */
async function complete(shots: readonly Shot[], deps: PhotoDeps): Promise<{ shots: Shot[]; toFile: [string, number][] }> {
  const orderOn = (shot: Shot) => shot.codes?.orders[0] ?? (shot.status === 'matched' ? shot.orders[0] : undefined)
  const short = shots.filter(({ codes, unread }) => codes && !unread && codes.orders.length < 2 && codes.stickers.length < 2 && !pairOf(codes))
  if (!short.length) return { shots: [...shots], toFile: [] }
  const slipOf = newestSlips(await deps.slips([...new Set(short.flatMap(shot => orderOn(shot) ?? []))])), known = new Map<string, Shot>(), toFile: [string, number][] = []
  await Promise.all(short.map(async shot => {
    const { orders, stickers } = shot.codes!, sticker = stickers[0] ?? codesOf([shot.sticker ?? '']).stickers[0], named = orderOn(shot), slip = named === undefined ? undefined : slipOf.get(named)
    if (!sticker) return
    let order: number | undefined
    if (sticker.kind === 'X' || sticker.kind === 'Delhivery') {
      if (slip && bookedOn(slip.strip).has(sticker.number)) order = named
      else if (stickers.length && !orders.length && !shot.orders.length) {
        const booked = await deps.typed.liveSlips(sticker.number).catch(() => [])
        if (booked.length === 1) order = booked[0].order_number
      }
    } else if (stickers.length && slip && HAND[sticker.kind] && handCourier(slip.strip) === HAND[sticker.kind]) order = named
    if (order === undefined) return
    if (shot.status !== 'matched' && !orders.length) toFile.push([shot.id, order])
    known.set(shot.id, { ...shot, status: 'matched', orders: shot.orders.length ? shot.orders : [order], codes: { orders: [order], stickers: [sticker] }, read: stickers.length ? 'number' : orders.length ? 'order' : 'none' })
  }))
  return { shots: shots.map(shot => known.get(shot.id) ?? shot), toFile }
}

export interface PhotoDeps {
  /** The hand list's engine and its reads (`typedDeps`), the same the Fulfil button uses. */
  typed: TypedDeps
  slips(numbers: readonly number[]): Promise<SlipPrintRow[]>
  handList(): Promise<HandRow[]>
  /** Null when Shopify did not answer. */
  live(number: number): Promise<OrderLive | null>
  record(photoIds: readonly string[], detail: Record<string, unknown>): Promise<void>
  /** `AUTO_FULFIL` is exactly `on` (D217): the job fulfils an X or Delhivery parcel, so one not fulfilled yet is taken (D229) or
   * waiting for its scan. Otherwise the desk's scan should have fulfilled it before it left: today's "Not fulfilled in Shopify". */
  courierScan: boolean
  now(): number
}

/** The window's photographs, decided. `on` fulfils through `fulfilTyped`; `shadow` sends nothing and lists what it would.
 * `started`: when `finishWindow` began, for the time budget. */
export async function judgePhotos(given: readonly Shot[], mode: 'shadow' | 'on', deps: PhotoDeps, parcelsUrl: string, started = deps.now()): Promise<PhotoResult> {
  const { shots, toFile } = await complete(given, deps)
  const single = shots.filter(shot => shot.codes?.orders.length === 1), numbers = [...new Set(single.map(shot => shot.codes!.orders[0]))]
  // Orders Claude filed a photograph under that has no order barcode read: checked as today's report checked them.
  const claude = [...new Set(shots.filter(shot => !shot.codes?.orders.length && shot.status === 'matched').flatMap(shot => shot.orders))]
  const slipOf = newestSlips(await deps.slips([...new Set([...numbers, ...claude])]))
  // Shopify for every order a photograph shows or was filed under (today's report asked the same), five at a time.
  const matched = shots.filter(shot => shot.status === 'matched')
  const asked = [...new Set([...numbers, ...matched.flatMap(shot => shot.orders)])]
  const liveOf = new Map<number, OrderLive | null>()
  for (let at = 0; at < asked.length; at += 5) await Promise.all(asked.slice(at, at + 5).map(async n => liveOf.set(n, await deps.live(n).catch(() => null))))
  // One decision per parcel: the same order and sticker on two photographs is one parcel.
  const pairs = new Map<string, { pair: Pair; ids: string[]; read?: Shot['read'] }>()
  for (const shot of single) {
    const pair = pairOf(shot.codes!)
    if (!pair) continue
    const one = pairs.get(`${pair.order}|${pair.number}`)
    pairs.set(`${pair.order}|${pair.number}`, { pair, ids: [...(one?.ids ?? []), shot.id], read: one && !one.read ? undefined : shot.read })
  }
  const hand = (pair: Pair) => pair.kind === 'D' || pair.kind === 'Tirupati'
  const typeable = (pair: Pair) => { const slip = slipOf.get(pair.order); return !!slip && !!handCourier(slip.strip) }
  const needRows = [...pairs.values()].some(({ pair }) => hand(pair) || typeable(pair))
  const rows = needRows ? await deps.handList().catch(() => null) : []
  const rowOf = (n: string) => rows?.find(row => row.orderName === n) ?? null
  const inRowOf = (n: string) => rows?.find(row => [...row.travelsWith, ...row.waiting, ...row.held, ...row.cancelled].includes(n)) ?? null

  const person = new Set<string>(), taken = new Set<number>(), waiting = new Set<number>(), already = new Set<number>(), would: string[] = []
  const notFulfilled = new Set<number>(), silent = new Set<number>(), toCheck = new Map<string, string>()
  const back = (ids: readonly string[], line: string) => { for (const id of ids) if (!toCheck.has(id)) toCheck.set(id, line) }
  /** An X or Delhivery parcel on its booked number that Shopify shows unfulfilled (or did not answer for). `shown`: its
   * photograph shows the number, and that is recorded for the job. */
  const onItsNumber = (order: number, shown = false) => (deps.courierScan ? (shown ? taken : waiting) : liveOf.get(order) ? notFulfilled : silent).add(order)
  // A cancelled order is named in today's "Cancelled order, but packed" list, never also as a line.
  const say = (order: number, line: string) => { if (!liveOf.get(order)?.cancelled) person.add(line) }
  const done = new Map<string, string>() // order name -> the number this run fulfilled it with (or would have)
  let fulfilled = 0
  // An audit row that fails to write must never turn a known outcome into an error.
  const note = (ids: readonly string[], detail: Record<string, unknown>) => deps.record(ids, { mode, ...detail }).catch(cause => console.error('find: a photo decision was not recorded:', cause instanceof Error ? cause.message : cause))
  const decide = async ({ pair, ids, read }: { pair: Pair; ids: string[]; read?: Shot['read'] }) => {
    const n = name(pair.order), number = pair.number, what = { order: pair.order, kind: pair.kind, number, ...(read ? { read } : {}) }
    let plan: Plan
    try {
      // It travelled in a parcel this run already fulfilled (its photograph was checked with that parcel's).
      if (done.get(n) === number) { await note(ids, { ...what, outcome: 'carried' }); return }
      if (hand(pair) && !rows) plan = { act: 'person', say: `Loupe could not read the hand list, so ${n} was not fulfilled. Type ${number} for it on the hand list.` }
      else {
        const use = hand(pair) ? await numberUse(deps.typed, number) : NO_USE
        const sharing = numbers.filter(other => other !== pair.order && !!slipOf.get(other) && bookedOn(slipOf.get(other)!.strip).has(number)).map(name)
        plan = planPair(pair, { slip: slipOf.get(pair.order) ?? null, live: liveOf.get(pair.order) ?? null, row: rowOf(n), inRow: inRowOf(n), use, sharing }, shots)
      }
      if (plan.act === 'fulfil' && deps.now() - started > BUDGET_MS) plan = { act: 'person', say: `Not fulfilled in time: type ${number} for ${n} on the hand list.` }
      // A held order of the parcel stays behind, as the hand list says; one not In progress yet gets the number later, on its
      // own row. The report names each.
      const stays = (fulfil: { held: readonly string[]; waiting: readonly string[] }) => {
        for (const other of fulfil.held) person.add(`${other} is on hold. It does not go with ${number} (${n}'s parcel).`)
        for (const other of fulfil.waiting) person.add(`Type ${number} for ${other} on the hand list once it is In progress.`)
      }
      if (plan.act === 'fulfil' && mode === 'shadow') {
        stays(plan)
        would.push(`${[n, ...plan.travelsWith].join(' + ')} ${number}`)
        for (const other of [n, ...plan.travelsWith]) done.set(other, number)
        await note(ids, { ...what, outcome: 'would_fulfil', travelsWith: plan.travelsWith })
        return
      }
      if (plan.act === 'fulfil') {
        const outcome = await fulfilTyped({ orderId: plan.orderId, number, travelsWith: plan.travelsWith }, PHOTO_ACTOR, deps.typed)
        fulfilled += outcome.fulfilled
        if (outcome.fulfilled) stays(plan)
        if (outcome.ok) for (const other of [n, ...plan.travelsWith]) done.set(other, number)
        if (outcome.ok && !outcome.fulfilled) already.add(pair.order)
        const left = outcome.lines.filter(line => !line.sent).map(line => line.say)
        const refused = `${n}, ${number}: ${outcome.fulfilled ? `${outcome.say} ${left.join(' ')}` : outcome.say}`
        if (!outcome.ok) { say(pair.order, refused); back(ids, refused) }
        await note(ids, { ...what, outcome: outcome.ok ? 'fulfilled' : 'refused', fulfilled: outcome.fulfilled, say: outcome.say })
        return
      }
    } catch (cause) {
      plan = { act: 'person', say: `Loupe could not check ${n} (${cause instanceof Error ? cause.message : 'no answer'}), so nothing was sent. Type ${number} for it on the hand list.` }
    }
    if (plan.act === 'booked') onItsNumber(pair.order, true) // Shopify had no fulfilment with it when asked (or did not answer)
    if (plan.act === 'already') already.add(pair.order)
    if (plan.act === 'person') { say(pair.order, plan.say); back(ids, plan.say) }
    await note(ids, { ...what, outcome: plan.act, ...(plan.act === 'person' ? { say: plan.say } : {}) })
  }
  // Rows first, two at a time (each order is in one row only, and a number seen in two rows stops both); then the rest,
  // which may be an order a row's parcel just took.
  const all = [...pairs.values()], first = all.filter(({ pair }) => rowOf(name(pair.order))), then = all.filter(item => !first.includes(item))
  for (let at = 0; at < first.length; at += 2) await Promise.all(first.slice(at, at + 2).map(decide))
  for (const item of then) await decide(item)

  // Photographs that are not a pair.
  const decided = new Set(all.map(({ pair }) => pair.order)), guesses: string[] = [], guessed: [string, string][] = []
  const unread = shots.filter(shot => shot.unread)
  for (const shot of shots) {
    const codes = shot.codes
    if (shot.unread || (codes && pairOf(codes))) continue
    // No order barcode: Claude's reading (checked against Shopify's PIN code) is shown as a guess, beside the sticker decoded.
    // A photograph Claude could not file is in today's "To check by hand" below.
    const line = (text: string) => { person.add(text); back([shot.id], text) }
    if (!codes?.orders.length) {
      if (shot.status !== 'matched' || !shot.orders.length) continue
      const guess = `${name(shot.orders[0])}${codes?.stickers.length ? ` with ${list(codes.stickers.map(item => item.number))}` : ''}`
      guesses.push(guess)
      guessed.push([shot.id, `No order barcode was read. Claude's guess: ${guess}.`]) // after today's alarms, which say more
      continue
    }
    if (codes.orders.length > 1) { line(`One photo shows ${list(codes.orders.map(name))}${codes.stickers.length ? ` with ${list(codes.stickers.map(item => item.number))}` : ''}. Check it at ${parcelsUrl}.`); continue }
    const order = codes.orders[0], n = name(order), live = liveOf.get(order), slip = slipOf.get(order)
    // Two numbers on one photograph are a line even when another photograph of the order made a pair.
    if (codes.stickers.length > 1) { if (!live?.cancelled) line(`${n}'s photo shows two numbers, ${list(codes.stickers.map(item => item.number))}. Ask the owner which one it left on.`); continue }
    if (decided.has(order) || done.has(n) || live?.cancelled) continue
    if (live?.shippedAt) already.add(order)
    else if (slip && scannable(slip.strip)) onItsNumber(order)
    else line(`${n}: no courier barcode was read from its photo. ${shot.sticker ? `Claude reads ${shot.sticker}. Check it` : 'Read the number on it'} in Find, then type it on the hand list.`)
  }
  if (unread.length) {
    person.add(`${count(unread.length, 'photo')} not read by the barcode reader in time: nothing was fulfilled from ${unread.length === 1 ? 'it. It is' : 'them. They are'} in To check.`)
    back(unread.map(shot => shot.id), 'Not read by the barcode reader in time; nothing was fulfilled from it.')
  }
  if (guesses.length) person.add(`${count(guesses.length, 'photo')} without an order barcode; Claude's guess: ${[...new Set(guesses)].join(', ')}. Check ${guesses.length === 1 ? 'it' : 'them'} in Find.`)
  for (const order of claude) {
    const live = liveOf.get(order), slip = slipOf.get(order)
    if (decided.has(order) || done.has(name(order)) || !live?.found || live.cancelled) continue // the lists below name these
    if (live.shippedAt) { if (live.tracking.length) already.add(order); continue }
    if (slip && scannable(slip.strip)) onItsNumber(order)
    else notFulfilled.add(order)
  }
  // Today's report's checks, on every order a photograph shows or was filed under. A pair decided above speaks for itself.
  const sorted = (keep: (order: number) => boolean) => asked.filter(keep).sort((a, b) => a - b)
  const own = (order: number) => !decided.has(order) && !done.has(name(order))
  const problems = new Map<string, number>()
  for (const shot of shots) if (shot.status === 'review') problems.set(shot.problem ?? 'Not read.', (problems.get(shot.problem ?? 'Not read.') ?? 0) + 1)
  // Today's alarms are lines for a person too: a photograph of a cancelled order first, then Claude's guesses (the order
  // may be another), then a photograph of an order Shopify shows unfulfilled.
  const ordersOf = (shot: Shot) => new Set([...(shot.codes?.orders ?? []), ...shot.orders])
  for (const shot of shots) for (const order of ordersOf(shot)) if (liveOf.get(order)?.cancelled) back([shot.id], `${name(order)} is cancelled, but its parcel was photographed. Ask the owner.`)
  for (const [id, line] of guessed) back([id], line)
  for (const shot of shots) for (const order of ordersOf(shot)) if (notFulfilled.has(order)) back([shot.id], `${name(order)} is not fulfilled in Shopify. ${slipOf.get(order) && scannable(slipOf.get(order)!.strip) ? 'Fulfil it with its booked number on Dispatch.' : 'Read its number on the photo, then type it on the hand list.'}`)
  return {
    photos: shots.length, filed: matched.length, fulfilled, would, taken: [...taken].sort((a, b) => a - b), waiting: [...waiting].sort((a, b) => a - b), already: already.size,
    readerOff: shots.length > 0 && shots.every(shot => !shot.codes && !shot.unread), notFulfilled: [...notFulfilled].sort((a, b) => a - b),
    noTracking: sorted(order => own(order) && !!liveOf.get(order)?.shippedAt && !liveOf.get(order)?.tracking.length),
    cancelled: sorted(order => !!liveOf.get(order)?.cancelled),
    unknown: sorted(order => silent.has(order) || (own(order) && !taken.has(order) && !waiting.has(order) && (!liveOf.get(order) || !liveOf.get(order)?.found))),
    twice: sorted(order => matched.filter(shot => shot.orders[0] === order).length > 1),
    person: [...person], check: { photos: shots.filter(shot => shot.status === 'review').length, problems: [...problems] }, toCheck: [...toCheck], toFile,
  }
}

async function numberUse(typed: TypedDeps, number: string): Promise<PairFacts['use']> {
  const [orders, slips, cancelled] = await Promise.all([typed.ordersWith(number), typed.liveSlips(number), typed.cancelledSlips(number)])
  return { orders: orders.map(row => row.order_name), slips: slips.map(row => row.order_name), cancelled: cancelled.map(row => row.order_name) }
}

const REPORT_MAX = 3900 // one WhatsApp text holds 4,096 characters
const MAX_PARTS = 5
const WOULD_SHOWN = 30

const names = (orders: readonly number[]) => orders.slice(0, 40).map(name).join(', ') + (orders.length > 40 ? ` and ${orders.length - 40} more` : '')
const more = (lines: number) => `… and ${lines} more lines: open Find → To check.`

/** Lines into WhatsApp messages, each under the limit and broken only between lines; at most five, the last saying how
 * many lines are left (their photographs are in Find's "To check"). */
export function splitReport(lines: readonly string[]): string[] {
  const parts: string[] = []
  let at = 0
  while (at < lines.length && parts.length < MAX_PARTS) {
    const last = parts.length === MAX_PARTS - 1, room = REPORT_MAX - (last ? more(lines.length).length + 1 : 0)
    let text = lines[at++].slice(0, room) // ponytail: a line longer than a message is cut; the longest seen is ~1,200
    while (at < lines.length && text.length + 1 + lines[at].length <= room) text += `\n${lines[at++]}`
    parts.push(last && at < lines.length ? `${text}\n${more(lines.length - at)}` : text)
  }
  return parts
}

/** The messages after END: counts first, then the lines for a person (each saying what to do), then the rest of today's
 * checks. `lead`: a sentence for the top (the runner's last try). */
export function photoReport(result: PhotoResult, mode: 'shadow' | 'on', parcelsUrl: string, lead: string | null = null): string[] {
  const top = lead ? [lead, ''] : []
  if (!result.photos) return splitReport([...top, '📦 *Tracking window*: no parcel photo reached Loupe in this window.'])
  const counts = [
    ...top, ...(result.readerOff ? ['The barcode reader did not run. Nothing was fulfilled from photos.'] : []),
    `📦 *Tracking window*${mode === 'shadow' ? ' (trial: nothing was sent to Shopify)' : ''}: ${count(result.photos, 'parcel photo')}, ${result.filed} filed in Find.`, '',
  ]
  // The list is capped so the lines for a person come early; every decision is also a `parcel.photo` event.
  const shown = result.would.slice(0, WOULD_SHOWN).join(', ') + (result.would.length > WOULD_SHOWN ? ` and ${result.would.length - WOULD_SHOWN} more` : '')
  counts.push(mode === 'on' ? `✅ Fulfilled from the photos: ${count(result.fulfilled, 'order')}` : `🧪 Would fulfil from the photos: ${result.would.length}${result.would.length ? ` (${shown})` : ''}`)
  // What shadow cannot know: the engine's own checks on fresh reads (hold, payment, edits, the same customer's parcels).
  if (mode === 'shadow' && result.would.length) counts.push('Not checked in a trial: Loupe checks each order again on Shopify only when it sends, so a few of these may still be refused.')
  const flag = (into: string[], title: string, orders: readonly number[]) => { if (orders.length) into.push(`${title} (${orders.length}): ${names(orders)}`) }
  flag(counts, '🚚 Taken, Loupe fulfils them at its next run', result.taken)
  flag(counts, "⏳ Waiting for the courier's scan", result.waiting)
  flag(counts, '⚠️ *Not fulfilled in Shopify*', result.notFulfilled)
  if (result.already) counts.push(`✔️ Already fulfilled: ${count(result.already, 'order')}`)
  if (!result.person.length && !result.check.photos) counts.push('Nothing needs a person.')
  const people = result.person.length ? [`👀 *For a person* (${result.person.length}):`, ...result.person.map(line => `• ${line}`)] : []
  const rest: string[] = []
  flag(rest, '⚠️ Fulfilled, but no tracking number', result.noTracking)
  flag(rest, '❌ *Cancelled order, but packed*', result.cancelled)
  flag(rest, '❓ Shopify did not answer for', result.unknown)
  flag(rest, '📷 Photographed twice', result.twice)
  if (result.check.photos) rest.push(`👀 *To check by hand*: ${count(result.check.photos, 'photo')} at ${parcelsUrl}`, ...result.check.problems.map(([problem, n]) => `• ${problem}${n > 1 ? ` (${n} photos)` : ''}`))
  return splitReport([...counts, ...people, ...rest])
}
