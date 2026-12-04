import 'server-only'

/**
 * Demand (D188): what customers asked for on sold-out products with "Want this?", read from the account service's
 * `GET /loupe/wants` (server to server, bearer `ACCOUNT_WANTS_SECRET`). The answer is never trusted: a row without a
 * product id, a title or a whole positive quantity is dropped and counted, an image that is not https is left out.
 * Never throws: the page shows an error state instead.
 */
export interface WantedProduct { productId: string; title: string; imageUrl: string | null; quantity: number }
export type WantsError = 'not_configured' | 'unreachable' | 'bad_response'
export type WantsResult =
  | { ok: true; products: WantedProduct[]; dropped: number }
  | { ok: false; error: WantsError; detail: string }

const TIMEOUT_MS = 8_000
/** What the account service's two refusals mean (its claude/wants build). */
const HINT: Record<number, string> = {
  401: ' ACCOUNT_WANTS_SECRET here does not match LOUPE_WANTS_SECRET there.',
  404: ' Wants is off on the account service (WANTS) or its LOUPE_WANTS_SECRET is unset.',
}
/** The bearer secret travels only over https; plain http is allowed for a service on this machine. */
const BASE = /^(https:\/\/|http:\/\/(localhost|127\.0\.0\.1)(:\d+)?(\/|$))/i

export async function readWants(deps: { env?: Record<string, string | undefined>; fetchImpl?: typeof fetch; timeoutMs?: number } = {}): Promise<WantsResult> {
  const env = deps.env ?? process.env
  const base = (env.ACCOUNT_WANTS_URL ?? '').trim().replace(/\/+$/, '')
  const secret = (env.ACCOUNT_WANTS_SECRET ?? '').trim()
  if (!BASE.test(base) || !secret) return { ok: false, error: 'not_configured', detail: 'ACCOUNT_WANTS_URL (https) or ACCOUNT_WANTS_SECRET is not set on this server.' }

  const timeoutMs = deps.timeoutMs ?? TIMEOUT_MS
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  const late = (): WantsResult => ({ ok: false, error: 'unreachable', detail: `No answer within ${timeoutMs / 1000} s.` })
  try {
    let response: Response
    try {
      response = await (deps.fetchImpl ?? fetch)(`${base}/loupe/wants`, {
        headers: { authorization: `Bearer ${secret}`, accept: 'application/json' },
        cache: 'no-store',
        redirect: 'error', // the bearer never follows a redirect to another host
        signal: controller.signal,
      })
    } catch (error) {
      return controller.signal.aborted ? late() : { ok: false, error: 'unreachable', detail: error instanceof Error ? error.message : 'The request failed.' }
    }
    if (!response.ok) return { ok: false, error: 'bad_response', detail: `The account service answered HTTP ${response.status}.${HINT[response.status] ?? ''}` }
    let body: unknown
    try {
      body = await response.json()
    } catch {
      return controller.signal.aborted ? late() : { ok: false, error: 'bad_response', detail: 'The answer was not JSON.' }
    }
    return parseWants(body)
  } finally {
    clearTimeout(timer)
  }
}

export function parseWants(body: unknown): WantsResult {
  const rows = body && typeof body === 'object' ? (body as { products?: unknown }).products : undefined
  if (!Array.isArray(rows)) return { ok: false, error: 'bad_response', detail: 'The answer has no products list.' }
  const seen = new Set<string>()
  const products: WantedProduct[] = []
  for (const row of rows) {
    const product = parseRow(row)
    if (product && !seen.has(product.productId)) { seen.add(product.productId); products.push(product) }
  }
  // Every row unreadable is a changed shape, not "no requests": say so instead of showing an empty gallery.
  if (rows.length > 0 && products.length === 0) return { ok: false, error: 'bad_response', detail: `None of the ${rows.length} products in the answer could be read.` }
  return { ok: true, products, dropped: rows.length - products.length }
}

function parseRow(row: unknown): WantedProduct | null {
  if (!row || typeof row !== 'object') return null
  const { product_id: id, title, quantity, image_url: image } = row as Record<string, unknown>
  if (typeof id !== 'string' || !id.trim() || typeof title !== 'string' || !title.trim()) return null
  if (typeof quantity !== 'number' || !Number.isSafeInteger(quantity) || quantity < 1) return null
  return { productId: id.trim(), title: title.trim(), imageUrl: sizedImage(image), quantity }
}

/** Shopify's CDN resizes on `width`; 400 px is about twice a card's width. Anything but an https URL is no picture. */
function sizedImage(raw: unknown): string | null {
  if (typeof raw !== 'string') return null
  try {
    const url = new URL(raw)
    if (url.protocol !== 'https:') return null
    url.searchParams.set('width', '400')
    return url.toString()
  } catch {
    return null
  }
}
