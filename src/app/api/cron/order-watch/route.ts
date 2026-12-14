import { serverEnv } from '@/lib/env'
import { createCronPostHandler } from '@/lib/cron/handler'
import { paperWatchOn } from '@/lib/print-relay/client'

export const runtime = 'nodejs'
export const maxDuration = 120
/** D212: the paper settle's share of a run: never past 110 s from the run's start (the timed job waits 120 s), at most 60 s.
 * Past it the run answers without it; the settle finishes by itself (its writes are guarded) and the next run reads it. */
const PAPER_UNTIL_MS = 110_000
const PAPER_AT_MOST_MS = 60_000

/** D212, with the paper watch on: the batches handed to the printer are settled after the watch, so the not-on-paper alerts
 * and the In-progress marks of confirmed paper never wait for somebody to have Print slips open. Never throws: a relay,
 * Shopify or database failure is logged here and named in the answer as `paper.error`. Null with the watch off. */
async function settlePaper(started: number): Promise<Record<string, unknown> | null> {
  if (!paperWatchOn()) return null
  const left = Math.min(PAPER_AT_MOST_MS, PAPER_UNTIL_MS - (Date.now() - started))
  if (left <= 0) return { skipped: 'no time left in this run' }
  let stop: ReturnType<typeof setTimeout> | undefined
  try {
    const { livePaperDeps, reconcilePaper } = await import('@/lib/slips/paper-watch')
    const settled = reconcilePaper(livePaperDeps())
    settled.catch(cause => console.error('paper watch on the order-watch job: not settled', cause instanceof Error ? cause.message : String(cause)))
    const result = await Promise.race([settled, new Promise<null>(resolve => { stop = setTimeout(() => resolve(null), left) })])
    if (!result) return { late: true }
    const states: Record<string, number> = {}
    for (const paper of result.papers.values()) states[paper.state] = (states[paper.state] ?? 0) + 1
    return { alive: result.alive, states }
  } catch {
    return { error: 'not settled' } // logged above; raw detail stays server-side
  } finally { clearTimeout(stop) }
}

/** Every 3 minutes (D195, R4.1, R4.5, R4.8, R5.1 to R5.3, R6.3): orders changed after their slip printed get their numbers
 * cancelled, pages queued and alerts raised. Reads Shopify, never writes to an order. D212: then, with the paper watch on,
 * the paper settle (above), which marks In progress the orders of a batch the printer confirmed; it runs after the
 * watch, whether or not the watch threw, and only adds `paper` to the answer. */
const handlePost = createCronPostHandler({
  expectedSecret: () => serverEnv.cronSecret,
  run: async () => {
    const started = Date.now()
    const { runWatch } = await import('@/lib/flow/watch')
    let outcome: Awaited<ReturnType<typeof runWatch>>, paper: Record<string, unknown> | null = null
    try { outcome = await runWatch(new Date()) } finally { paper = await settlePaper(started) }
    return paper ? { ...outcome, paper } : { ...outcome }
  },
})

export async function POST(request: Request): Promise<Response> {
  return handlePost(request)
}
