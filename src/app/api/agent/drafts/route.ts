import { findAgentDraft, parseDraftKey } from '@/lib/agent-intake/drafts'
import { JOB_HEADERS as headers, authorized, bad, failure } from '@/lib/agent-jobs/http'

/**
 * D209: one draft by SKU or handle, with every picture's intake id, colour and position, so
 * Claude can replace any picture through POST /api/agent/images `replaces=<intake_id>`, also one
 * an operator added by hand. D210: each picture also carries `raw_url`, a 20-minute link to the phone
 * photograph it was made from (null when Loupe holds none), so a redo is checked against the raw. Bearer AGENT_SECRET only. Read only; never touches Shopify.
 */
export const dynamic = 'force-dynamic'
export const runtime = 'nodejs'

export async function GET(request: Request) {
  if (!authorized(request)) return new Response(null, { status: 401, headers })
  try {
    const params = new URL(request.url).searchParams
    const draft = await findAgentDraft(parseDraftKey(params.get('sku'), params.get('handle')))
    if (!draft) return bad('No draft has that SKU or handle.', 404)
    return Response.json({
      ok: true,
      draft: {
        id: draft.id, sku: draft.sku, handle: draft.handle, status: draft.status, shopify_product_id: draft.shopifyProductId,
        published_at: draft.publishedAt, price_paise: draft.pricePaise, stock: draft.stock,
        images: draft.images.map((i) => ({ intake_id: i.intakeId, filename: i.filename, position: i.position, colour: i.colour, version_no: i.versionNo, shopify_media_id: i.shopifyMediaId, agent_batch: i.agentBatch, raw_filename: i.rawFilename, raw_url: i.rawUrl })),
        variants: draft.variants,
      },
    }, { headers })
  } catch (error) {
    return failure(error)
  }
}
