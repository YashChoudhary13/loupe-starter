import type { CourierId } from '@/lib/couriers/types'
import { istDay } from '@/lib/flow/day'
import { liveNumbers } from '@/lib/flow/numbers'
import type { RedKind, SlipPage } from '@/lib/flow/pages'
import { lateCancel, lateHold, WAITS } from '@/lib/flow/react'
import type { CancelReason, PageKind } from '@/lib/flow/types'
import type { Ctx, Ready } from './book'
import { personKey } from './club'
import { addressKey } from './dtdc'
import { missingLabel, putLabel, readLabel } from './label'
import { clubMember, customerParcel, frozen, parcelOf, passClub, readsAtPrint } from './paper'
import { heldNow, num } from './plan'
import type { PageOutcome, StoredRow } from './print'
import type { SlipOrder, SlipStrip } from './types'

export const RED_RETRY_MS = 5 * 60_000 // R2.3: red pages are tried again by the print requests of office time
/** First pages of a parcel, in the order one is kept when several wait (point 16); each goes through the club rules (point 8). */
export const FIRST: readonly PageKind[] = ['slip', 'released', 'address', 'club']
export const why = (cause: unknown): string => (cause instanceof Error ? cause.message : 'No answer.').slice(0, 300)

/** D215 round 4, 4(c): a rider's own page (address, release, club) takes it out of the parcel it rides in. In every mode it
 * waits as a change of that parcel's number would (`lateCancel`): in the departure window PROOF_MORNING (a release keeps its hold
 * mark meanwhile, so P3 leaves the parcel to a person); by day after one, the courier first: proven, the page stops for a person;
 * not read, it waits; unproven, as before. A dead number holds nothing; a club page, which follows a cancel that went, waits
 * only while the number it rides on is still live here. */
export async function rideWaits(ctx: Ctx, page: SlipPage, order: SlipOrder): Promise<null | undefined> {
  const on = (ctx.strips.get(order.id) ?? ctx.rows.get(order.id)?.strip)?.ridesOn
  if (!on || !ctx.deps.pickedUp || !['address', 'released', 'club', 'box', 'added'].includes(page.kind) || Object.values(ctx.out.booked).includes(on.number)) return undefined // a parcel this request booked is not on paper yet
  // Round 5, item a: the whole parcel, from its carrier's row (read here when the rider is another person now, after an address
  // change): every live box, its booking times, its kept numbers.
  const row = [...ctx.rows.values()].find(r => r.order_number === on.order) ?? (await ctx.deps.store.rowsByNumbers([on.order]))[0]
  const strip = row ? ctx.strips.get(row.order_id) ?? row.strip : undefined, live = strip ? liveNumbers(strip).map(n => n.number) : []
  if (!live.includes(on.number) && await ctx.deps.store.cancellationPending?.([on.number])) throw new Waits('unread')
  if (page.kind === 'club' ? !live.includes(on.number) : strip?.tracking?.cancelled?.includes(on.number)) return undefined
  const numbers = live.includes(on.number) ? live : [on.number], parcel = numbers.join(', '), what = page.kind === 'address' ? 'its address changed' : page.kind === 'released' ? 'its hold was lifted' : 'its parcel changed'
  const keptWords = `Qimati${on.order}'s parcel is already with ${on.courier} (${parcel}), with ${order.name}'s pieces in it. Loupe changed nothing. Ask the owner.`
  // Re-check 7, item 4: a parcel with the courier stops the rider's page for a person and tells the owner and the team once.
  const kept = (): Promise<null> => {
    void ctx.deps.alert({ kind: 'picked_up_while_cancelling', key: `picked_up_while_cancelling:${on.courier}:${num(order.name)}:rider`, headline: `Qimati${on.order}'s parcel is already with ${on.courier} (${parcel}), with ${order.name}'s pieces in it.`, lines: [`${order.name}: ${what}. Its new page waits for a person.`, 'Ask the owner.'], orders: [num(order.name), on.order] })
      .catch(cause => console.error('rider kept alert not raised', order.name, why(cause)))
    return red(ctx, page, 'check', keptWords, 'KEPT', false)
  }
  if (numbers.some(n => row?.kept?.includes(n))) return kept() // a kept parcel: never booked out of by a rider
  const lates = numbers.map(n => lateCancel(on.courier, row?.booked?.[n], ctx.now)), late = lates.find((l): l is Date => l instanceof Date) ?? (lates.includes('ask') ? 'ask' : null)
  if (late instanceof Date) { // every change alerts and waits (round 4): once a night per page kind, never awaited in a print request
    void ctx.deps.alert({ kind: 'hold_after_cutoff', key: `hold_after_cutoff:${num(order.name)}:${istDay(late)}:${page.kind}`, headline: `${order.name} changed after the pickup time: ${what}.`, lines: [`It rides in Qimati${on.order}'s parcel (${on.number}), which may have left.`, 'Its new page waits for the courier\'s morning status (from 9:00 am).'], orders: [num(order.name), on.order] })
      .catch(cause => console.error('rider wait alert not raised', order.name, why(cause)))
    return red(ctx, page, 'check', WAITS.morning, 'PROOF_MORNING')
  }
  const due = numbers.filter(n => !ctx.proofs.has(n))
  if (due.length) {
    const answers = await ctx.deps.pickedUp(on.courier, due, new Map(due.flatMap(n => (row?.booked?.[n] ? [[n, Date.parse(row.booked[n]!)] as [string, number]] : []))), ctx.deadline)
    for (const n of due) ctx.proofs.set(n, answers.get(n)?.state ?? 'unknown')
  }
  const states = numbers.map(n => ctx.proofs.get(n))
  if (states.every(state => state === 'unproven')) return undefined
  if (states.includes('proven')) return kept()
  // Round 5, item e: a page that waits with the courier unread is told too (its window alert may never have come: no print that night).
  void ctx.deps.alert({ kind: 'hold_after_cutoff', key: `hold_after_cutoff:${num(order.name)}:${istDay(ctx.now)}:${page.kind}`, headline: `${order.name} changed after the pickup time: ${what}.`, lines: [`It rides in Qimati${on.order}'s parcel (${parcel}); ${on.courier} could not be read.`, 'Its new page waits; Loupe asks again by itself.'], orders: [num(order.name), on.order] })
    .catch(cause => console.error('rider wait alert not raised', order.name, why(cause)))
  return red(ctx, page, 'check', WAITS.unread, 'PROOF_UNREAD')
}
/** D215 re-check 5: a parcel this order's person may join that was exposed to last night's window (`lateCancel` 'ask'), or that is
 * inside the window before 4:30 pm (the owner, 16 Dec: `readsAtPrint`), stays frozen until a read says unproven. The read is this
 * request's own, at its deadline like the release's, once per number; until it answers (not read, or proven) the parcel stays
 * closed, so a new order books its own number, as inside the window from 4:30 pm. */
export async function morningReads(ctx: Ctx, order: SlipOrder): Promise<void> {
  if (!ctx.deps.pickedUp) return
  const key = personKey(order), due = new Map<string, { courier: CourierId; booked?: string }>()
  for (const o of ctx.open.values()) {
    const p = o.id !== order.id && personKey(o) === key ? parcelOf(ctx, o) : null
    if (!p || Object.values(ctx.out.booked).includes(p.number) || !p.numbers.some(n => readsAtPrint(lateCancel(p.courier, p.row?.booked?.[n], ctx.now), ctx.now))) continue
    for (const n of p.numbers) if (!ctx.proofs.has(n)) due.set(n, { courier: p.courier, booked: p.row?.booked?.[n] }) // round 5, item a: every box
  }
  for (const courier of new Set([...due.values()].map(d => d.courier))) {
    const numbers = [...due.keys()].filter(n => due.get(n)!.courier === courier)
    const answers = await ctx.deps.pickedUp(courier, numbers, new Map(numbers.flatMap(n => { const at = due.get(n)!.booked; return at ? [[n, Date.parse(at)] as [string, number]] : [] })), ctx.deadline)
    for (const n of numbers) ctx.proofs.set(n, answers.get(n)?.state ?? 'unknown')
  }
}

/** A replacement cannot race the cancel worker. A rider cannot join a parcel
 * after its label moved off the slip while a cancellation is still pending. */
export async function checkPending(ctx: Ctx, order: SlipOrder): Promise<void> {
  if (!ctx.deps.store.cancellationPending) return
  const ids = [...ctx.open.values()].filter(o => o.id === order.id || personKey(o) === personKey(order))
  const old = ids.flatMap(o => (ctx.strips.get(o.id) ?? ctx.rows.get(o.id)?.strip)?.tracking?.cancelled ?? [])
  if (old.length && await ctx.deps.store.cancellationPending(old)) throw new Waits('unread')
}

/** Check a change before writing even a carrier flag or a new page.
 * A box or an items-only edit would otherwise never pass through cancellation. */
export async function ownWaits(ctx: Ctx, page: SlipPage, order: SlipOrder): Promise<null | undefined> {
  const p = parcelOf(ctx, order)
  if (!ctx.deps.pickedUp || !p || p.of !== num(order.name) || page.kind === 'resend' || Object.values(ctx.out.booked).includes(p.number)) return
  const booked = new Map(p.numbers.flatMap(n => p.row?.booked?.[n] ? [[n, Date.parse(p.row.booked[n]!)] as [string, number]] : []))
  const proof = await ctx.deps.pickedUp(p.courier, p.numbers, booked, ctx.deadline)
  const picked = p.numbers.some(n => p.row?.kept?.includes(n) || proof.get(n)?.state === 'proven')
  const late = p.numbers.some(n => lateCancel(p.courier, p.row?.booked?.[n], ctx.now) instanceof Date)
  if (!picked && !late && p.numbers.every(n => proof.get(n)?.state === 'unproven')) return
  const reason = picked ? 'Pickup recorded' : 'Pickup cannot be ruled out'
  await ctx.deps.alert({ kind: picked ? 'picked_up_while_cancelling' : 'cancel_failed', key: `edit:${page.kind}:${p.number}:${istDay(ctx.now)}`,
    headline: `${order.name} (${p.number}): ${reason}. Loupe stopped the ${page.kind} page.`, orders: [p.of],
    lines: ['Check the original parcel with the courier. Do not cancel or resend.'] })
  return red(ctx, page, 'check', `${reason} for ${p.number}. Check the original parcel before changing it.`, picked ? 'KEPT' : 'PROOF_UNREAD', !picked)
}

/** Manual labels bypass the booking decision. Remove closed partners from
 * the plan itself, so afterPage cannot put them back on the printed slip. */
export async function separateFrozen(ctx: Ctx, order: SlipOrder): Promise<void> {
  const plan = ctx.planned.get(order.id)
  if (!plan || !ctx.deps.pickedUp) return
  const others = [...ctx.open.values()].filter(o => o.id !== order.id && personKey(o) === personKey(order) && frozen(ctx, o))
  if (!others.length) return
  const closed = new Set(others.map(o => num(o.name)))
  const partners = plan.strip.with.filter(o => !closed.has(o.number))
  const heldWith = plan.strip.heldWith.filter(n => !closed.has(n))
  const apart = [...new Set(others.map(o => parcelOf(ctx, o)!.of))].sort((a,b) => a-b)
  const alone = !partners.length && !heldWith.length && !heldNow(order)
  ctx.planned.set(order.id, { ...plan, mark: alone ? 'PACK' : plan.mark, strip: { ...plan.strip, with: partners, heldWith } })
  await patch(ctx, order, { apart })
  for (const ofOrder of apart) {
    const p = parcelOf(ctx, others.find(o => parcelOf(ctx, o)?.of === ofOrder)!)!
    const picked = p.numbers.some(n => ctx.proofs.get(n) === 'proven')
    if (!picked && !p.numbers.some(n => ctx.proofs.get(n) === 'unknown')) continue
    await ctx.deps.alert({ kind: picked ? 'left_without_scan' : 'cancel_failed', key: `separate:${p.number}:${num(order.name)}`,
      headline: `Keep ${order.name} separate from Qimati${ofOrder}. ${p.courier} ${p.number} ${picked ? 'has a pickup scan' : 'could not be verified'}.`,
      lines: ['Verify the original parcel and Shopify tracking. Do not cancel, combine or resend.'], orders: [ofOrder, num(order.name)] })
  }
}

/** D215 (review, defect 1c): a release whose number the late-hold guard kept live (`lateHold` on its booking and the hold) may find
 * the parcel with the courier, so the courier is asked before the release cancels and books again. Proven, at any time: no cancel,
 * no booking, no page: it settles as a quiet release, so the order goes In progress on that number and P3's job fulfils it (every
 * box proven). Not known, or only some boxes proven: the page waits red for the next print. Unproven is trusted only from the 09:00 that ends the hold's wait (re-check 3: a
 * parcel in the van reads unproven for up to 3.43 h), so before it the page waits too. Then, or with no such number (undefined),
 * the release goes on as before. */
export async function keptLive(ctx: Ctx, page: SlipPage, order: SlipOrder, row: StoredRow): Promise<Ready | null | undefined> {
  const strip = ctx.strips.get(order.id) ?? row.strip, seen = new Date(row.held_at!), live = liveNumbers(strip)
  const kept = live.filter(held => !!lateHold(held.courier, row.booked?.[held.number], seen)) // round 4: none known is protected
  if (!kept.length) return undefined
  // Every box of the parcel is asked about (re-check 3, fix 4): it is quiet only when the courier has them all.
  const answers = await ctx.deps.pickedUp!(kept[0]!.courier, live.map(held => held.number), new Map(live.flatMap(held => (row.booked?.[held.number] ? [[held.number, Date.parse(row.booked[held.number]!)] as [string, number]] : []))), ctx.deadline)
  const states = live.map(held => answers.get(held.number)?.state ?? 'unknown'), { courier } = kept[0]!
  if (states.every(state => state === 'proven')) return { page, order, mark: ctx.planned.get(order.id)?.mark ?? (row.mark === 'BASELINE' ? 'PACK' : row.mark), strip, booked: kept[0]!.number, quiet: true }
  // Red kind `check` (re-check 3, fix 1): the Day tab and Print slips show these words and a Retry; `wait` reads as a booking
  // that failed. Not known, or only some boxes proven, waits; so does no scan before the 09:00 that ends the hold's wait.
  if (states.some(state => state !== 'unproven')) return red(ctx, page, 'check', 'Waits for the courier\'s status. Loupe asks again by itself.', 'PROOF_UNREAD')
  if (ctx.now < lateHold(courier, row.booked?.[kept[0]!.number], seen)!) return red(ctx, page, 'check', 'Waits for the courier\'s morning status (from 9:00 am).', 'PROOF_MORNING')
  return undefined
}

/** What this page prints, as `render.ts` reads it. */
const paperOf = (page: SlipPage, number: string | null) => ({ kind: page.kind, detail: page.detail, firstPrinted: null, number })
/** D225: a page that booked its number before and waits only for the label. Nothing is decided or changed again, so no pickup check
 * stands in its way: the same number prints once `labelled` has its label. */
export function waitsForLabel(ctx: Ctx, page: SlipPage, order: SlipOrder, row: StoredRow): Ready | null {
  const number = page.booked_number, strip = ctx.strips.get(order.id) ?? row.strip
  if (!number || page.detail.roll || heldNow(order) || missingLabel(strip, paperOf(page, number))?.number !== number) return null
  if (strip.tracking?.number === number && strip.tracking.addressKey !== addressKey(order)) return null // `recover` books again
  const planned = ctx.planned.get(order.id)?.mark ?? (row.mark === 'BASELINE' ? 'PACK' : row.mark)
  return { page, order, mark: strip.apart?.length && !strip.with.length ? 'PACK' : planned, strip, booked: number } // booked apart (`alone`): PACK
}
/** D225: a page ready for paper whose number has no label yet reads it now, or waits red. A roll sticker page needs none. */
export async function labelled(ctx: Ctx, ready: Ready): Promise<Ready | null> {
  const { page, order } = ready, strip = ctx.strips.get(order.id) ?? ready.strip
  const lacks = ready.quiet || page.detail.roll ? null : missingLabel(strip, paperOf(page, ready.booked)), courier = lacks && ctx.deps.couriers[lacks.courier]
  if (!lacks || !courier) return ready
  const label = await readLabel(courier, lacks.number, ctx.deps.sleep, ctx.deadline)
  if (!label) return noLabel(ctx, page, order, courier.id, lacks.number)
  // Kept on the row, read again first: a further box's list is written whole, and a cancel made meanwhile must stand.
  const { store } = ctx.deps, t = putLabel((await store.rows([order.id]))[0]?.strip ?? strip, lacks.number, label).tracking!
  const after = await store.setTracking(order.id, t.number === lacks.number ? { label } : { ...(t.boxes ? { boxes: t.boxes } : {}), ...(t.resent ? { resent: t.resent } : {}) })
  if (after) ctx.strips.set(order.id, after)
  return { ...ready, strip: ctx.strips.get(order.id) ?? strip }
}
/** D225: booked, but the courier has not given the label: the number stays, nothing prints, and the page asks again in 5 minutes. One
 * alert per number, never awaited inside a print request (point 20); the key holds the number, never a phone shape. */
export function noLabel(ctx: Ctx, page: SlipPage, order: SlipOrder, id: CourierId, number: string): Promise<null> {
  void ctx.deps.alert({ kind: 'courier_down', key: `label:${number}`, headline: `${id} label for ${num(order.name)} could not be read, so its slip is waiting.`,
    lines: [`It is booked (${number}). Loupe asks for the label again every 5 minutes while the office prints, or press Retry on Print slips.`], orders: [num(order.name)] })
    .catch(cause => console.error('label alert not raised', number, why(cause)))
  return red(ctx, page, 'check', `${id} has not given the label of ${number} yet, so the slip is not printed. The number stays; Loupe asks again in 5 minutes.`, 'LABEL')
}

export async function patch(ctx: Ctx, order: SlipOrder | { id: string }, fields: Record<string, unknown>): Promise<SlipStrip> {
  const after = await ctx.deps.store.patchStrip(order.id, 'words' in fields && !('waits' in fields) ? { ...fields, waits: null } : fields) // F1: new words, waits no more
  if (after) ctx.strips.set(order.id, after)
  return ctx.strips.get(order.id) ?? after!
}
/** R1.11: an order going D: its own live number is cancelled; the same customer's X parcel that has not left gets a courier page
 * to DTDC (D tracking) and this page waits for it, still to be worked (`ahead`); R3.6 asks first. True: the page is settled. */
export async function toD(ctx: Ctx, page: SlipPage, order: SlipOrder): Promise<boolean> {
  await cancelOwn(ctx, order, 'courier')
  const x = customerParcel(ctx, order).find(o => o !== order && /^X/.test(ctx.strips.get(o.id)?.tracking?.number ?? ''))
  if (!x) return false
  const k = num(x.name), answers = ctx.answers.get(personKey(order)) ?? {}, club = ctx.deps.decide(clubMember(ctx, order), [clubMember(ctx, x)], ctx.now, answers)
  if (club.kind === 'ask') return !(await ask(ctx, page, club.older, answers))
  await ctx.deps.store.queuePage({ orderId: x.id, orderNumber: k, kind: 'courier', detail: { courier: 'DTDC' }, by: ctx.by })
  if (FIRST.includes(page.kind)) ctx.ahead.add(order.id) // review-core P1: a courier page's order keeps its own box (its page re-worked by again())
  return !(await red(ctx, page, 'wait', `Goes as D tracking with Qimati${k}, whose X number is being cancelled (many bags); decided again once Qimati${k}'s new slip has printed.`, `WAIT:${k}`))
}
/** R3.6: the page waits for the desk's answer about an older slip. */
export async function ask(ctx: Ctx, page: SlipPage, older: number, answers: Readonly<Record<number, 'here' | 'left'>>): Promise<null> {
  await settleAs(ctx, page, { state: 'question', detail: { ...page.detail, older, answers } }, `asks whether Qimati${older} is still in the office`)
  ctx.out.questions.push(`Is Qimati${older} still in the office? (for Qimati${page.order_number})`)
  return null
}
/** The order's own live number must not travel any more: it moves to cancelled in the same call that queues its cancel. */
export async function cancelOwn(ctx: Ctx, order: SlipOrder, reason: CancelReason): Promise<void> {
  const strip = ctx.strips.get(order.id)
  for (const { courier, number } of strip ? liveNumbers(strip) : []) { // its further boxes too (R5.5)
    // Re-check 4: the rows riding on it, another person's after an address change, so read, not from ctx.
    const riding = ctx.deps.pickedUp ? (await ctx.deps.store.ridersOf(number, num(order.name))).filter(r => r.strip.ridesOn?.number === number).sort((a, b) => a.order_number - b.order_number) : []
    const answer = await ctx.deps.store.requestCancel({ orderId: order.id, orderNumber: num(order.name), courier, number, reason, by: ctx.by, until: ctx.deadline, ...(riding.length ? { riders: riding.map(r => r.order_number) } : {}) })
    if (answer === 'kept') throw new Error(`${order.name}'s parcel is already with ${courier} (${number}). Loupe changed nothing. Ask the owner`) // D215, re-check 3: never a second number
    if (answer !== 'requested' && answer !== 'already') throw new Waits(answer === 'morning' ? 'morning' : 'unread') // seam C: nor in the night after the pickup
    if (await ctx.deps.store.cancellationPending?.([number])) throw new Waits('unread')
    // The watcher held the riders' page back while this cancel waited; the address page that cancels now hands them on (a held
    // rider's page passes on at print, point 18).
    if (reason === 'address' && riding[0]) await ctx.deps.store.queuePage({ orderId: riding[0].order_id, orderNumber: riding[0].order_number, kind: 'club', by: ctx.by })
    const was = ctx.strips.get(order.id)!, t = was.tracking!
    ctx.strips.set(order.id, { ...was, tracking: { ...t, number: t.number === number ? '' : t.number, ...(t.boxes ? { boxes: t.boxes.filter(box => box.number !== number) } : {}), cancelled: [...new Set([...(t.cancelled ?? []), number])] } })
    ctx.out.pages.push({ order: order.name, cancelled: number, courier, reason })
  }
}

export function gone(ctx: Ctx, page: SlipPage): string {
  const order = ctx.byId.get(page.order_id)
  if (!order) return 'Shopify no longer returns the order'
  if (order.cancelledAt) return 'the order was cancelled'
  if (order.fulfillmentStatus === 'FULFILLED') return 'the order is fulfilled'
  return 'the order is no longer open'
}
async function settleAs(ctx: Ctx, page: SlipPage, outcome: PageOutcome, said: string): Promise<boolean> {
  const done = await ctx.deps.store.settle(page, ctx.token, outcome)
  ctx.out.pages.push({ page: page.id, order: page.order_number, kind: page.kind, outcome: outcome.state, said, settled: done })
  return done
}
/** A dropped `club` page passes to the next oldest rider of the same cancelled number that is not held (point 18). */
export async function drop(ctx: Ctx, page: SlipPage, reason: string): Promise<null> {
  if (await settleAs(ctx, page, { state: 'dropped', reason }, reason)) ctx.out.dropped.push({ name: `Qimati${page.order_number}`, reason })
  if (page.kind === 'club') await passClub(ctx, page)
  return null
}
/** A booking reference still on the page stays (`page.booking_ref`): the next claim settles it before anything is booked.
 * `retry` false: the page waits for a person (DTDC's lost answer); otherwise it is tried again in 5 minutes. */
/** D215 seam C: `requestCancel` held the cancel back; the page waits red (`stopped`), the number stays, nothing is booked. */
export class Waits extends Error { constructor(readonly answer: 'morning' | 'unread') { super(WAITS[answer]) } }
/** A page that threw: a held-back cancel waits for the courier (PROOF_*, as `keptLive`'s); anything else stopped it. */
export const stopped = (ctx: Ctx, page: SlipPage, cause: unknown): Promise<null> => (cause instanceof Waits ? red(ctx, page, 'check', cause.message, cause.answer === 'morning' ? 'PROOF_MORNING' : 'PROOF_UNREAD')
  : red(ctx, page, 'check', `Loupe stopped on this page: ${why(cause)}. It is tried again in 5 minutes.`, 'ERROR'))
export async function red(ctx: Ctx, page: SlipPage, kind: RedKind, reason: string, code: string | null, retry = true): Promise<null> {
  const outcome: PageOutcome = { state: 'red', kind, reason: reason.slice(0, 500), code, nextTryAt: retry ? new Date(ctx.now.getTime() + RED_RETRY_MS).toISOString() : null, redSince: page.red_since ?? ctx.now.toISOString(), bookingRef: page.booking_ref }
  if (await settleAs(ctx, page, outcome, reason)) ctx.out.red.push({ name: `Qimati${page.order_number}`, reason })
  return null
}
