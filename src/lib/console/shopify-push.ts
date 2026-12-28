import 'server-only'

import type { Operator } from '@/lib/auth/authorize'
import { labelDraftDesign } from '@/lib/design-tags/server'
import { supabaseServer } from '@/lib/supabase/server'

import { publishDraftForOperator, PublishInProgressError } from './publish'

const RETRY_MS = 5_000

/** A push takes about 9 s and carries what it read at its start, so whoever comes second waits for it and then sends its own. */
export async function whenFree<T>(work: () => Promise<T>): Promise<T> {
  for (let tries = 6; ; tries -= 1) {
    try { return await work() } catch (cause) {
      if (!(cause instanceof PublishInProgressError) || tries <= 1) throw cause
      await new Promise((resolve) => setTimeout(resolve, RETRY_MS))
    }
  }
}

/**
 * The Shopify half of "Save draft", run after the response has been sent.
 *
 * D60 made Save draft also create the Shopify DRAFT product, which put a full
 * `productSet` round trip inside the operator's click and froze the console
 * for its duration. The local save is authoritative (the typing is in
 * Postgres before this runs); Shopify is the part that may fail, so it is the
 * part that moved off the click.
 *
 * Outcome visibility replaces the old inline error: success clears any stale
 * draft error and emits `draft.shopify_synced`; failure records the message on
 * the draft row and emits `draft.shopify_push_failed`. Both events are in the
 * live-heartbeat refresh lists, so the console updates the reserved SKU or
 * shows the amber notice without holding the operator's hands still.
 *
 * Idempotency and races lean on the existing machinery: `begin_draft_publish`
 * serialises concurrent pushes (a second push waits for the one in flight:
 * D241, it used to yield and its save was lost without a word), and a retry
 * publishes by the same reserved handle (hard rule 2).
 */
export async function pushDraftToShopifyInBackground(
  draftId: string,
  operator: Operator,
  allowZeroStock: boolean,
  /** D158: true after an agent replaced the pictures; see PublishOptions.freshMedia. */
  freshMedia = false,
): Promise<void> {
  const db = supabaseServer()
  try {
    await whenFree(() => publishDraftForOperator(draftId, operator, { allowZeroStock, shopifyStatus: 'DRAFT', freshMedia }))
    await db
      .from('product_drafts')
      .update({ error: null })
      .eq('id', draftId)
      .eq('status', 'assembling')
    await db.from('events').insert({
      entity_type: 'product_draft',
      entity_id: draftId,
      event: 'draft.shopify_synced',
      detail: {},
      actor: operator.email,
    })
    // D177: design labels for the store's search. Not awaited: a push (and the agent's redo request that runs it)
    // never waits for Claude, and labelDraftDesign never rejects.
    void labelDraftDesign(draftId)
  } catch (cause) {
    await recordPushFailure(
      draftId,
      operator,
      cause instanceof PublishInProgressError
        ? 'An earlier send of this product to Shopify has not finished, so this one was not sent. Press Draft again in a few minutes.'
        : cause instanceof Error ? cause.message : 'The draft could not be sent to Shopify.',
    )
  }
}

/**
 * Best-effort, never throwing: this runs post-response with nobody to report to
 * except the tables themselves.
 */
export async function recordPushFailure(draftId: string, operator: Operator, message: string): Promise<void> {
  const db = supabaseServer()
  await db
    .from('product_drafts')
    .update({ error: message.slice(0, 2_000) })
    .eq('id', draftId)
    .eq('status', 'assembling')
    .then(() => undefined, () => undefined)
  await db
    .from('events')
    .insert({
      entity_type: 'product_draft',
      entity_id: draftId,
      event: 'draft.shopify_push_failed',
      detail: { message: message.slice(0, 500) },
      actor: operator.email,
    })
    .then(() => undefined, () => undefined)
}
