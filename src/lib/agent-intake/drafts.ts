import 'server-only'
import { ConsoleError } from '@/lib/console/mutations'
import { supabaseServer } from '@/lib/supabase/server'
import { AgentInputError } from './suggest'

/**
 * D209: what Claude needs to find any picture of a draft, whoever added it. Until now the agent
 * could list pictures only by its own batch label, so a picture an operator added in Loupe had no
 * id the agent could name, and POST /api/agent/images `replaces=` could not reach it.
 */
export interface AgentDraftImage { intakeId: string; filename: string | null; position: number; colour: string | null; versionNo: number; shopifyMediaId: string | null; agentBatch: string | null }
export interface AgentDraftVariant { position: number; option: string | null; size: string | null; stock: number }
export interface AgentDraft {
  id: string; sku: string | null; handle: string | null; status: string; shopifyProductId: string | null; publishedAt: string | null
  pricePaise: number | null; stock: number; images: AgentDraftImage[]; variants: AgentDraftVariant[]
}

const BASE_SKU = /^[A-Z]{2,4}[0-9]{3,}$/
const HANDLE = /^[a-z0-9][a-z0-9-]{0,200}$/

/** `BK820-C-BLACK` names the draft BK820: variants share the draft's SKU. */
export function parseDraftKey(sku: unknown, handle: unknown): { column: 'reserved_sku' | 'reserved_handle'; value: string } {
  const s = typeof sku === 'string' ? sku.trim().toUpperCase().split('-')[0] : ''
  const h = typeof handle === 'string' ? handle.trim().toLowerCase() : ''
  if (s) {
    if (!BASE_SKU.test(s)) throw new AgentInputError('sku must look like BK820 or BK820-C-BLACK.')
    return { column: 'reserved_sku', value: s }
  }
  if (h) {
    if (!HANDLE.test(h)) throw new AgentInputError('handle must be a Shopify handle.')
    return { column: 'reserved_handle', value: h }
  }
  throw new AgentInputError('Pass ?sku=<SKU> or ?handle=<handle>.')
}

const one = <T,>(value: unknown): T | null => (Array.isArray(value) ? (value[0] as T | undefined) : (value as T | undefined)) ?? null

export async function findAgentDraft(key: { column: 'reserved_sku' | 'reserved_handle'; value: string }): Promise<AgentDraft | null> {
  const db = supabaseServer()
  const { data: draft, error } = await db.from('product_drafts')
    .select('id, reserved_sku, reserved_handle, status, shopify_product_id, published_at, price_paise, stock')
    .eq(key.column, key.value).maybeSingle<{ id: string; reserved_sku: string | null; reserved_handle: string | null; status: string; shopify_product_id: string | null; published_at: string | null; price_paise: number | null; stock: number }>()
  if (error) throw new ConsoleError('The draft could not be read.', error.message, true)
  if (!draft) return null
  const [images, variants] = await Promise.all([
    db.from('product_draft_images')
      .select('position, shopify_media_id, colours ( name ), image_versions ( version_no, intake_file_id, intake_files ( id, filename, agent_batch ) )')
      .eq('product_draft_id', draft.id).order('position', { ascending: true }),
    db.from('product_draft_variants').select('position, option_value, size_value, stock').eq('product_draft_id', draft.id).order('position', { ascending: true }),
  ])
  if (images.error) throw new ConsoleError('The draft images could not be read.', images.error.message, true)
  if (variants.error) throw new ConsoleError('The draft variants could not be read.', variants.error.message, true)
  return {
    id: draft.id, sku: draft.reserved_sku, handle: draft.reserved_handle, status: draft.status, shopifyProductId: draft.shopify_product_id,
    publishedAt: draft.published_at, pricePaise: draft.price_paise, stock: draft.stock,
    images: (images.data ?? []).flatMap((row) => {
      const record = row as { position: number; shopify_media_id: string | null; colours?: unknown; image_versions?: unknown }
      const version = one<{ version_no: number; intake_file_id: string; intake_files?: unknown }>(record.image_versions)
      if (!version) return []
      const file = one<{ id: string; filename: string | null; agent_batch: string | null }>(version.intake_files)
      return [{ intakeId: version.intake_file_id, filename: file?.filename ?? null, position: record.position, colour: one<{ name: string }>(record.colours)?.name ?? null,
        versionNo: version.version_no, shopifyMediaId: record.shopify_media_id, agentBatch: file?.agent_batch ?? null }]
    }),
    variants: ((variants.data ?? []) as { position: number; option_value: string | null; size_value: string | null; stock: number }[])
      .map((v) => ({ position: v.position, option: v.option_value, size: v.size_value, stock: v.stock })),
  }
}
