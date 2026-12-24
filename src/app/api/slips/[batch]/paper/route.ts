import { actorFor, NotAuthorisedError, requireOperatorForAction } from '@/lib/auth/authorize'
import { isOwnOrigin } from '@/lib/faces/server'
import { paperWatchOn } from '@/lib/print-relay/client'
import { stopJobs } from '@/lib/slips/agent-store'
import { confirmLive, livePaperDeps, paperAnswer } from '@/lib/slips/paper-watch'
import { loadBatch } from '@/lib/slips/store'

export const dynamic = 'force-dynamic'
export const runtime = 'nodejs'
export const maxDuration = 60
type Context = { params: Promise<{ batch: string }> }
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const json = (body: unknown, status = 200) => Response.json(body, { status, headers: { 'Cache-Control': 'no-store' } })
const text = (message: string, status: number) => new Response(message, { status, headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' } })

/** D212: what the printer said of this batch, settled now from the relay: `{ state, note }`; `off` without the paper watch. */
export async function GET(_request: Request, context: Context) {
  try {
    await requireOperatorForAction()
    const { batch } = await context.params
    if (!UUID.test(batch)) return text('No such batch.', 404)
    if (!paperWatchOn()) return json({ state: 'off', note: '' })
    const answer = await paperAnswer(batch, livePaperDeps(), loadBatch)
    return answer ? json(answer) : text('No such batch.', 404)
  } catch (error) {
    if (error instanceof NotAuthorisedError) return text(error.message, 401)
    return text(error instanceof Error ? error.message : 'The printer\'s word could not be read.', 400)
  }
}

/** D212, "Paper came out": a person holds the slips. On paper now and its orders marked In progress. */
export async function POST(request: Request, context: Context) {
  try {
    const by = actorFor(await requireOperatorForAction())
    if (!isOwnOrigin(request.headers.get('origin'))) return text('Open Print slips in Loupe first.', 403)
    const { batch } = await context.params
    if (!UUID.test(batch)) return text('No such batch.', 404)
    if (!(await confirmLive(batch, by, 'slips.paper_by_hand'))) return text('Already on paper.', 409)
    // D239: a copy still waiting for the office PC must not print after this, whichever way new slips print now.
    const stopped = !paperWatchOn() || (await stopJobs(batch))
    return text(`Recorded as on paper and its orders marked In progress; any order Shopify refused shows under Retry marking.${stopped ? '' : ' The office print relay did not answer: if a second copy comes out at the office PC, throw it away.'}`, 200)
  } catch (error) {
    if (error instanceof NotAuthorisedError) return text(error.message, 401)
    return text(error instanceof Error ? error.message : 'Not recorded.', 400)
  }
}
