import 'server-only'

import type { Operator } from '@/lib/auth/authorize'
import { labelDraftDesign } from '@/lib/design-tags/server'
import { supabaseServer } from '@/lib/supabase/server'

import { publishDraftForOperator, PublishInProgressError } from './publish'

const RETRY_MS = 5_000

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
 * serialises concurrent pushes (a second push while one is in flight simply
 * yields), and a retry publishes by the same reserved handle (hard rule 2).
 */
export async function pushDraftToShopifyInBackground(
  draftId: string,
  operator: Operator,
  allowZeroStock: boolean,
  /** D158: true after an agent replaced the pictures; see PublishOptions.freshMedia. */
  freshMedia = false,
): Promise<void> {
  const db = supabaseServer()
  const push = () => publishDraftForOperator(draftId, operator, { allowZeroStock, shopifyStatus: 'DRAFT', freshMedia })
  try {
    // D242: a push already running carries the old picture, so a corrected one waits its turn (a push takes about 9 s).
    for (let tries = freshMedia ? 6 : 1; ; tries -= 1) {
      try { await push(); break } catch (cause) {
        if (!(cause instanceof PublishInProgressError) || tries <= 1) throw cause
        await new Promise((resolve) => setTimeout(resolve, RETRY_MS))
      }
    }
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
    // Another push already owns the publish lease; it will report its own
    // outcome. Recording this as a failure would be a false alarm.
    if (cause instanceof PublishInProgressError) return

    const message =
      cause instanceof Error ? cause.message : 'The draft could not be sent to Shopify.'
    // Best-effort, never throwing: this runs post-response with nobody to
    // report to except the tables themselves.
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
}
