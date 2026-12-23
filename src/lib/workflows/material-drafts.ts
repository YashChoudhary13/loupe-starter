import type { SupabaseClient } from '@supabase/supabase-js'

import { MATERIALS, type Material } from './material-plan'

/**
 * D233 — Loupe's own record follows the description too. A published draft keeps the material picked at intake; when the
 * metal is corrected in Shopify, that record stays behind and anything that sends the product again brings the old metal back.
 *
 * Only `published` drafts: the console no longer saves those, so a difference is never an operator's unsent choice.
 * A custom material is the operator's own words and is left alone.
 */

interface PublishedDraft {
  readonly id: string
  readonly reserved_sku: string | null
  readonly shopify_product_id: string
  readonly material_id: string | null
  readonly updated_at: string
}

export interface DraftCorrections {
  readonly corrected: readonly string[]
  /** Not written, or written without its event. Running the workflow again retries the first kind. */
  readonly problems: readonly string[]
}

const PAGE = 1000

export async function correctDraftMaterials(
  db: SupabaseClient,
  /** Shopify product id → the metal its live description states. */
  stated: ReadonlyMap<string, Material>,
  actor: string,
): Promise<DraftCorrections> {
  const { data: materials, error: materialsError } = await db.from('materials').select('id, name')
  if (materialsError) throw new Error(`Could not read materials: ${materialsError.message}`)
  const known = (materials ?? []) as { id: string; name: string }[]
  const idOf = new Map(known.map((row) => [row.name, row.id]))
  const nameOf = new Map(known.map((row) => [row.id, row.name]))
  const missing = MATERIALS.filter((name) => !idOf.has(name))
  if (missing.length > 0) throw new Error(`Loupe's materials list has no ${missing.join(', ')}`)

  const drafts: PublishedDraft[] = []
  for (let from = 0; ; from += PAGE) {
    const { data, error } = await db
      .from('product_drafts')
      .select('id, reserved_sku, shopify_product_id, material_id, updated_at')
      .eq('status', 'published')
      .is('custom_material', null)
      .not('shopify_product_id', 'is', null)
      .order('id')
      .range(from, from + PAGE - 1)
    if (error) throw new Error(`Could not read published drafts: ${error.message}`)
    drafts.push(...((data ?? []) as PublishedDraft[]))
    if ((data ?? []).length < PAGE) break
  }

  const corrected: string[] = []
  const problems: string[] = []
  for (const draft of drafts) {
    const to = stated.get(draft.shopify_product_id)
    if (!to || draft.material_id === idOf.get(to)) continue
    const from = draft.material_id ? (nameOf.get(draft.material_id) ?? 'unknown') : null
    const line = `${draft.reserved_sku ?? draft.id}: ${from ?? 'none'} → ${to}`

    // `updated_at` is the guard: a draft that changed since it was read is left for the next run.
    const { data: saved, error } = await db
      .from('product_drafts')
      .update({ material_id: idOf.get(to) })
      .eq('id', draft.id)
      .eq('status', 'published')
      .eq('updated_at', draft.updated_at)
      .select('id')
    if (error || (saved ?? []).length !== 1) {
      problems.push(`${line} not saved — ${error?.message ?? 'it changed in the meantime'}`)
      continue
    }
    corrected.push(line)

    const { error: eventError } = await db.from('events').insert({
      entity_type: 'product_draft',
      entity_id: draft.id,
      event: 'draft.material_changed',
      detail: { sku: draft.reserved_sku, from, to, workflow: 'material' },
      actor,
    })
    if (eventError) problems.push(`${line} saved, but its event was not — ${eventError.message}`)
  }
  return { corrected, problems }
}
