import { actorFor, NotAuthorisedError, requireOperatorForAction } from '@/lib/auth/authorize'
import { isOwnOrigin } from '@/lib/faces/server'
import { paperWatchOn, relayPrinter } from '@/lib/print-relay/client'
import { confirmLive, watcherAlive } from '@/lib/slips/paper-watch'
import { ackBatch, handBatch, record } from '@/lib/slips/store'

export const dynamic = 'force-dynamic'
export const runtime = 'nodejs'
type Context = { params: Promise<{ batch: string }> }
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const done = (status: number) => new Response(null, { status, headers: { 'Cache-Control': 'no-store' } })

/** Design 2.4 point 37: the Print slips page handed this batch's document to the browser's print. D212, paper watch on: a
 * hand-off, not paper. 202 = recorded, the page waits for the printer's word; 204 = nothing to wait for (the watch off and
 * the batch acknowledged as before, or on paper already). A page from before D212 (no `X-Loupe-Named`: its print job does
 * not carry the batch id, so the watcher can never confirm it) keeps the old meaning: on paper now, its orders marked now.
 * The hand-off records whether the office PC's own page made it (`X-Loupe-Office`: only that page is in front of the
 * watched printer) and whether the watcher was alive at that moment (read now): if not, it is never called missing. */
export async function POST(request: Request, context: Context) {
  try {
    const by = actorFor(await requireOperatorForAction())
    if (!isOwnOrigin(request.headers.get('origin'))) return new Response('Open Print slips in Loupe first.', { status: 403 })
    const { batch } = await context.params
    if (!UUID.test(batch)) return new Response('No such batch.', { status: 404 })
    if (!paperWatchOn()) { await ackBatch(batch, by); return done(204) }
    if (request.headers.get('x-loupe-named') !== '1') { await confirmLive(batch, by, 'slips.paper_unwatched'); return done(204) }
    const office = request.headers.get('x-loupe-office') === '1'
    const blind = !(await relayPrinter(Math.floor(Date.now() / 1000)).then(read => watcherAlive(read, new Date()), () => false))
    const count = await handBatch(batch, { office, blind })
    if (count === null) return done(204)
    await record(batch, 'slips.handed', { count, office, blind }, by)
    return done(202)
  } catch (error) {
    if (error instanceof NotAuthorisedError) return new Response(error.message, { status: 401 })
    return new Response(error instanceof Error ? error.message : 'Not acknowledged.', { status: 400 })
  }
}
