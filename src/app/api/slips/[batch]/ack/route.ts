import { randomUUID } from 'node:crypto'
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
/** A page keeps trying an acknowledgement it could not record at every later read; a day is far past any of them. */
const HAND_AGE_MAX_MS = 24 * 3600_000

/** Design 2.4 point 37: the Print slips page handed this batch's document to the browser's print. D212, paper watch on: a
 * hand-off, not paper. 202 = recorded, the page waits for the printer's word; 204 = nothing to wait for (the watch off and
 * the batch acknowledged as before, or on paper already). A page from before D212 (no `X-Loupe-Named`: its print job does
 * not carry the batch id, so the watcher can never confirm it) keeps the old meaning: on paper now, its orders marked now.
 * The hand-off records whether the office PC's own page made it (`X-Loupe-Office`: only that page is in front of the
 * watched printer) and whether the watcher was alive at that moment (read now): if not, it is never called missing. */
export async function POST(request: Request, context: Context) {
  const landed = Date.now() // D212: the hand-off's moment counts from here, before the sign-in check and the relay read
  try {
    const by = actorFor(await requireOperatorForAction())
    if (!isOwnOrigin(request.headers.get('origin'))) return new Response('Open Print slips in Loupe first.', { status: 403 })
    const { batch } = await context.params
    if (!UUID.test(batch)) return new Response('No such batch.', { status: 404 })
    if (!paperWatchOn()) { await ackBatch(batch, by); return done(204) }
    if (request.headers.get('x-loupe-named') !== '1') { await confirmLive(batch, by, 'slips.paper_unwatched'); return done(204) }
    // One hand-off however often its acknowledgement lands (the page's id), dated at its own moment (the age the page
    // reports, at most a day); a relay read of 2 s at most says whether the watcher was alive, and a read that fails is
    // "not known yet", never blind (lead's rulings 2, 3).
    const office = request.headers.get('x-loupe-office') === '1', given = request.headers.get('x-loupe-hand') ?? ''
    const id = /^[A-Za-z0-9-]{8,64}$/.test(given) ? given : randomUUID()
    const age = Math.min(Math.max(Number(request.headers.get('x-loupe-hand-age')) || 0, 0), HAND_AGE_MAX_MS)
    const blind = await relayPrinter(Math.floor(Date.now() / 1000), 2_000).then(read => !watcherAlive(read, new Date()), () => false)
    const count = await handBatch(batch, { id, at: new Date(landed - age), office, blind })
    if (count === null) return done(204)
    await record(batch, 'slips.handed', { count, hand: id, age, office, blind }, by)
    return done(202)
  } catch (error) {
    if (error instanceof NotAuthorisedError) return new Response(error.message, { status: 401 })
    return new Response(error instanceof Error ? error.message : 'Not acknowledged.', { status: 400 })
  }
}
