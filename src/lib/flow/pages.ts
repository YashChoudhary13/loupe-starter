import 'server-only'
import { ShopifyClient } from '@/lib/shopify/client'
import { supabaseServer } from '@/lib/supabase/server'
import type { PageDetail, PageKind } from './types'

/**
 * The print queue's pages (D192, design §2.3): everything that must reach paper. Other packages queue and drop pages;
 * only a print request claims, books and prints them (`slips/print.ts`). Every change writes an `events` row.
 */
export type PageState = 'queued' | 'working' | 'printed' | 'red' | 'question' | 'dropped'
/** account: the courier's account or system (R2.1) · check: no courier answer (R1.9) · answer_lost: a booking may exist
 * (never tried by itself) · wait: rides in a parcel whose carrying order is red. */
export type RedKind = 'account' | 'check' | 'answer_lost' | 'wait'
export interface SlipPage {
  id: string; order_id: string; order_number: number; kind: PageKind; detail: PageDetail; state: PageState
  red_kind: RedKind | null; red_reason: string | null; red_code: string | null; tries: number; next_try_at: string | null; red_since: string | null
  /** Claims taken back from a request that died (at most 20), counted apart from red retries (review-b N1). */
  takeovers?: number
  booking_ref: string | null; booked_number: string | null; printed_mark?: string | null; claim_token: string | null; claimed_at: string | null; batch_id: string | null
  created_by: string; created_at: string; printed_by: string | null; printed_at: string | null; dropped_reason: string | null
}
export const PAGE_FIELDS = 'id,order_id,order_number,kind,detail,state,red_kind,red_reason,red_code,tries,takeovers,next_try_at,red_since,booking_ref,booked_number,printed_mark,claim_token,claimed_at,batch_id,created_by,created_at,printed_by,printed_at,dropped_reason'
const WAITING = ['queued', 'working', 'red', 'question'] as const
const shop = () => new ShopifyClient().config.storeDomain
const db = () => supabaseServer()

export async function recordPage(pageId: string | null, event: string, detail: Record<string, unknown>, by: string): Promise<void> {
  const { error } = await db().from('events').insert({ entity_type: 'slip_page', entity_id: pageId, event, detail, actor: by })
  if (error) console.error('slip page event not written', event, error.message)
}

export interface QueuePageInput { stoppedNumber?: string; orderId: string; orderNumber: number; kind: Exclude<PageKind, 'slip'>; detail?: PageDetail; by: string }
/** Queues one page for an order that has a slip row. One waiting page per order and kind: a second request is 'already'
 * (the waiting page keeps its own detail). Throws when the order has no slip row (it never printed from Loupe). */
export async function queuePage(input: QueuePageInput): Promise<'queued' | 'already'> {
  // The watcher still sees the old address or hold. One instruction per kind and stop is enough.
  if (input.stoppedNumber) {
    const receipt = await db().from('slip_pages').select('id').eq('shop_domain', shop()).eq('order_id', input.orderId)
      .eq('kind', input.kind).eq('state', 'printed').eq('detail->>frozen', input.stoppedNumber).limit(1)
    if (receipt.error) throw new Error('The stopped pages could not be checked.')
    if (receipt.data?.length) return 'already'
  }
  const { data, error } = await db().from('slip_pages')
    .insert({ shop_domain: shop(), order_id: input.orderId, order_number: input.orderNumber, kind: input.kind, detail: input.detail ?? {}, created_by: input.by }).select('id').single()
  if (error?.code === '23505') return 'already'
  if (error?.code === '23503') throw new Error(`Qimati${input.orderNumber} has no slip from Loupe, so no page can be queued for it.`)
  if (error || !data) throw new Error('The page could not be queued. Try again.')
  await recordPage(data.id as string, 'page.queued', { order: input.orderNumber, kind: input.kind, detail: input.detail ?? {} }, input.by)
  return 'queued'
}

/** A `courier` page that follows its parcel's courier change (`detail.follows`), made already claimed by the print request that
 * works the change, so it prints in that request. null: the order has a courier page waiting already. */
export async function followPage(input: QueuePageInput, token: string): Promise<SlipPage | null> {
  const { data, error } = await db().from('slip_pages')
    .insert({ shop_domain: shop(), order_id: input.orderId, order_number: input.orderNumber, kind: input.kind, detail: input.detail ?? {}, created_by: input.by, state: 'working', claim_token: token, claimed_at: new Date().toISOString(), tries: 1 })
    .select(PAGE_FIELDS).single()
  if (error?.code === '23505' || error?.code === '23503') return null
  if (error || !data) throw new Error('The page could not be queued. Try again.')
  await recordPage((data as unknown as SlipPage).id, 'page.queued', { order: input.orderNumber, kind: input.kind, detail: input.detail ?? {} }, input.by)
  return data as unknown as SlipPage
}

/** Drops every page of the order that has not printed yet: the order was cancelled, fulfilled or held again (R5.2, R4.1).
 * A page a print request is working on is dropped too; that request then does not print it. Returns how many. */
export async function dropPages(orderId: string, reason: string, by: string): Promise<number> {
  const { data, error } = await db().from('slip_pages').update({ state: 'dropped', dropped_reason: reason.slice(0, 300), claim_token: null, next_try_at: null })
    .eq('shop_domain', shop()).eq('order_id', orderId).in('state', [...WAITING]).select('id,order_number,kind')
  if (error) throw new Error('The waiting pages could not be dropped. Try again.')
  for (const page of data ?? []) await recordPage(page.id as string, 'page.dropped', { order: page.order_number, kind: page.kind, reason }, by)
  return (data ?? []).length
}

/** Pages a person must see: red, questions, and claims older than 5 minutes (a print request died on them). */
export async function openPages(): Promise<SlipPage[]> {
  const { data, error } = await db().from('slip_pages').select(PAGE_FIELDS).eq('shop_domain', shop()).in('state', ['red', 'question', 'working']).order('order_number').limit(300)
  if (error) throw new Error('The waiting pages could not be read. Reload and try again.')
  return ((data ?? []) as unknown as SlipPage[]).filter(page => page.state !== 'working' || Date.parse(page.claimed_at ?? '') < Date.now() - 5 * 60_000)
}
/** Red for 2 days: no longer tried by itself, it waits for Retry (hard rule 4). */
export const givenUp = (page: Pick<SlipPage, 'state' | 'red_since'>, now = Date.now()): boolean => page.state === 'red' && !!page.red_since && Date.parse(page.red_since) < now - 2 * 86_400_000
/** How many pages a print request would take now: the office PC's page prints when this is above zero (R4.5, R5.1). */
export async function duePageCount(now = new Date()): Promise<number> {
  const twoDaysAgo = new Date(now.getTime() - 2 * 86_400_000).toISOString(), stale = new Date(now.getTime() - 5 * 60_000).toISOString()
  const { count, error } = await db().from('slip_pages').select('id', { count: 'exact', head: true }).eq('shop_domain', shop())
    .or(`state.eq.queued,and(state.eq.red,next_try_at.lte.${now.toISOString()},red_since.gt.${twoDaysAgo}),and(state.eq.working,claimed_at.lt.${stale},takeovers.lt.20)`)
  if (error) throw new Error('The waiting pages could not be counted.')
  return count ?? 0
}

async function onePage(pageId: string): Promise<SlipPage | null> {
  const { data, error } = await db().from('slip_pages').select(PAGE_FIELDS).eq('shop_domain', shop()).eq('id', pageId).maybeSingle()
  if (error) throw new Error('The page could not be read. Reload and try again.')
  return (data as unknown as SlipPage | null) ?? null
}
/** Retry (R2.3, hard rule 4): a red page or one stuck in a dead request goes back to the queue now. Only an "answer lost"
 * page forgets its booking reference: the person has checked the courier, and the next booking takes a new reference. Any
 * other page keeps it, so a booking its dead request may have made is settled before anything is booked again. */
export async function retryPage(pageId: string, by: string): Promise<SlipPage> {
  const page = await onePage(pageId)
  if (!page || !['red', 'working'].includes(page.state)) throw new Error('This page is not waiting any more. Reload Print slips.')
  const lost = page.state === 'red' && page.red_kind === 'answer_lost'
  await putBack(page, { state: 'queued', red_kind: null, red_reason: null, red_code: null, next_try_at: null, red_since: null, claim_token: null, ...(lost ? { booking_ref: null } : {}) })
  await recordPage(pageId, 'page.retry', { order: page.order_number, kind: page.kind, was: page.state, red: page.red_kind, reason: page.red_reason, lostRef: page.booking_ref }, by)
  return page
}
/** A red page, or one whose request died (its claim older than 5 minutes: review-b B3, never a page a live request is
 * booking this second), goes back to the queue with these fields. */
async function putBack(page: SlipPage, fields: Record<string, unknown>): Promise<void> {
  let update = db().from('slip_pages').update(fields).eq('id', page.id).eq('state', page.state)
  if (page.state === 'working') update = update.lt('claimed_at', new Date(Date.now() - 5 * 60_000).toISOString())
  const { data, error } = await update.select('id')
  if (error) throw new Error('The page could not be put back. Try again.')
  if (!(data ?? []).length) throw new Error('This page is being printed right now. Reload Print slips in a minute.')
}
/** R3.6: the answer to "Is Qimati<older> still in the office?"; the page is decided again with it. */
export async function answerPage(pageId: string, answer: 'here' | 'left', by: string): Promise<SlipPage> {
  const page = await onePage(pageId)
  if (!page || page.state !== 'question') throw new Error('This question was answered already. Reload Print slips.')
  const older = page.detail.older
  const { error } = await db().from('slip_pages').update({ state: 'queued', detail: { ...page.detail, ...(older ? { answers: { ...page.detail.answers, [older]: answer } } : {}) } }).eq('id', pageId).eq('state', 'question')
  if (error) throw new Error('The answer could not be saved. Try again.')
  await recordPage(pageId, 'page.answered', { order: page.order_number, older: page.detail.older ?? null, answer }, by)
  return page
}
/** R2.4, the owner only (the caller checks): the page prints on the next print without a number; the desk uses a sticker
 * from the roll. A booking whose answer was lost is forgotten, as with Retry. */
export async function rollPage(pageId: string, by: string): Promise<SlipPage> {
  const page = await onePage(pageId)
  if (!page || !['red', 'working'].includes(page.state)) throw new Error('This page is not waiting any more. Reload Print slips.')
  // The booking reference stays (review-b B3): the print keeps it on the row, so no later booking reuses it.
  await putBack(page, { state: 'queued', detail: { ...page.detail, roll: true }, red_kind: null, red_reason: null, red_code: null, next_try_at: null, red_since: null, claim_token: null })
  await recordPage(pageId, 'page.roll_sticker', { order: page.order_number, kind: page.kind, was: page.state, red: page.red_kind, reason: page.red_reason, lostRef: page.booking_ref }, by)
  return page
}
