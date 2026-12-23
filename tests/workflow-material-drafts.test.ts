import type { SupabaseClient } from '@supabase/supabase-js'
import { describe, expect, it } from 'vitest'

import { correctDraftMaterials } from '@/lib/workflows/material-drafts'
import { planMaterialFixes, type Material } from '@/lib/workflows/material-plan'

const MATERIALS = [{ id: 'm316', name: '316L' }, { id: 'm304', name: '304' }, { id: 'mb', name: 'Brass' }]
type Row = Record<string, unknown> & { id: string }
const draft = (id: string, extra: Record<string, unknown> = {}): Row => ({
  id, reserved_sku: id.toUpperCase(), shopify_product_id: `gid://${id}`, material_id: 'm316', custom_material: null, status: 'published', updated_at: 't1', ...extra,
})

/** Just enough of the query builder: filters collect, awaiting runs them over `rows`. */
function database(rows: Row[], options: { eventError?: string; touch?: string } = {}) {
  const events: Record<string, unknown>[] = []
  const from = (table: string) => {
    if (table === 'materials') return { select: async () => ({ data: MATERIALS, error: null }) }
    if (table === 'events') return { insert: async (row: Record<string, unknown>) => {
      if (options.eventError) return { error: { message: options.eventError } }
      events.push(row); return { error: null }
    } }
    const filters: ((row: Row) => boolean)[] = []
    let patch: Record<string, unknown> | null = null, window: [number, number] = [0, Infinity]
    const query = {
      select: () => query, order: () => query,
      update: (value: Record<string, unknown>) => { patch = value; return query },
      eq: (column: string, value: unknown) => { filters.push((row) => row[column] === value); return query },
      is: (column: string, value: unknown) => { filters.push((row) => row[column] === value); return query },
      not: (column: string, _op: string, value: unknown) => { filters.push((row) => row[column] !== value); return query },
      range: (a: number, b: number) => { window = [a, b]; return query },
      then: (done: (result: unknown) => unknown) => {
        const hit = rows.filter((row) => filters.every((test) => test(row))).slice(window[0], window[1] + 1)
        const data = hit.map((row) => ({ ...row }))
        if (patch) for (const row of hit) Object.assign(row, patch)
        else for (const row of rows) if (row.id === options.touch) row.updated_at = 't2' // somebody saves right after the read
        return Promise.resolve({ data, error: null }).then(done)
      },
    }
    return query
  }
  return { db: { from } as unknown as SupabaseClient, events }
}
const stated = (...pairs: [string, Material][]) => new Map(pairs.map(([id, material]) => [`gid://${id}`, material]))

describe("Loupe's record follows the live description (D233)", () => {
  it('corrects a published draft and records from and to', async () => {
    const rows = [draft('er1'), draft('er2', { material_id: 'm304' }), draft('er3', { material_id: null }), draft('er4')]
    const { db, events } = database(rows)
    const result = await correctDraftMaterials(db, stated(['er1', 'Brass'], ['er2', '304'], ['er3', '316L']), 'owner@example.test')
    expect(result).toEqual({ corrected: ['ER1: 316L → Brass', 'ER3: none → 316L'], problems: [] })
    expect(rows.map((row) => row.material_id)).toEqual(['mb', 'm304', 'm316', 'm316'])
    expect(events).toEqual([
      { entity_type: 'product_draft', entity_id: 'er1', event: 'draft.material_changed', detail: { sku: 'ER1', from: '316L', to: 'Brass', workflow: 'material' }, actor: 'owner@example.test' },
      expect.objectContaining({ entity_id: 'er3', detail: { sku: 'ER3', from: null, to: '316L', workflow: 'material' } }),
    ])
  })

  it('leaves unpublished drafts and custom materials alone, and reads past the first thousand', async () => {
    const rows = [draft('a', { status: 'assembling' }), draft('b', { custom_material: 'Pearl', material_id: null }), ...Array.from({ length: 1000 }, (_, i) => draft(`x${i}`)), draft('last')]
    const { db } = database(rows)
    const result = await correctDraftMaterials(db, stated(['a', '304'], ['b', '304'], ['last', '304']), 'x')
    expect(result.corrected).toEqual(['LAST: 316L → 304'])
  })

  it('does not overwrite a draft that changed after it was read, and says when an event is missing', async () => {
    const touched = [draft('er1')]
    const first = await correctDraftMaterials(database(touched, { touch: 'er1' }).db, stated(['er1', '304']), 'x')
    expect(first).toEqual({ corrected: [], problems: ['ER1: 316L → 304 not saved — it changed in the meantime'] })
    expect(touched[0].material_id).toBe('m316')
    const second = await correctDraftMaterials(database([draft('er1')], { eventError: 'down' }).db, stated(['er1', '304']), 'x')
    expect(second.corrected).toHaveLength(1)
    expect(second.problems).toEqual(['ER1: 316L → 304 saved, but its event was not — down'])
  })

  it('takes the metal from every active product that states one, also when nothing in the shop is wrong', () => {
    const base = { title: 'Rings 1', tags: ['304', 'Rings'], createdAt: '2026-01-01T00:00:00Z', seoTitle: 'x', seoDescription: 'x', material: '304' }
    const plan = planMaterialFixes([
      { ...base, id: '1', handle: 'one', status: 'ACTIVE', descriptionHtml: 'Premium 304 Stainless Steel' },
      { ...base, id: '2', handle: 'two', status: 'ACTIVE', descriptionHtml: 'Premium 304 and 316L' },
      { ...base, id: '3', handle: 'three', status: 'DRAFT', descriptionHtml: 'Premium 304 Stainless Steel' },
    ], new Map())
    expect(plan.changes).toEqual([])
    expect([...plan.stated]).toEqual([['1', '304']])
  })
})
