import { AgentInputError, parseBatch, parseSourceFilename } from '@/lib/agent-intake/suggest'
import { JOB_HEADERS as headers, authorized, bad, failure, readBody } from '@/lib/agent-jobs/http'
import { parseRunner } from '@/lib/agent-jobs/label'
import { nextRulerCheck, pairRulers, unpairRuler } from '@/lib/sizes/server'

/**
 * D241: which photographs show the same piece twice, plain and beside the ruler. Bearer AGENT_SECRET only.
 * POST {action:'next', runner} hands out one queued batch, once ever, before it is claimed;
 * {action:'pairs', runner, job_id, pairs:[{ruler, photo}]} records its pairs;
 * {action:'unpair', runner, batch, filename} undoes one that turned out to be two pieces.
 */
export const dynamic = 'force-dynamic'
export const runtime = 'nodejs'
export const maxDuration = 60

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const isUuid = (v: unknown): v is string => typeof v === 'string' && UUID.test(v)

export async function POST(request: Request) {
  if (!authorized(request)) return new Response(null, { status: 401, headers })
  try {
    const body = await readBody(request, 65_536)
    const runner = parseRunner(body.runner)
    if (body.action === 'next') return Response.json({ ok: true, job: await nextRulerCheck(runner) }, { headers })
    if (body.action === 'pairs') {
      if (!isUuid(body.job_id)) throw new AgentInputError('job_id must be a UUID.')
      if (!Array.isArray(body.pairs) || body.pairs.length === 0 || body.pairs.length > 500) throw new AgentInputError('pairs must be a list of 1 to 500.')
      const pairs = body.pairs.map((pair: unknown) => {
        const p = (pair ?? {}) as Record<string, unknown>
        if (!isUuid(p.ruler) || !isUuid(p.photo)) throw new AgentInputError('Every pair needs ruler and photo, both UUIDs.')
        return { ruler: p.ruler, photo: p.photo }
      })
      return Response.json({ ok: true, paired: await pairRulers(body.job_id, pairs, runner) }, { headers })
    }
    if (body.action === 'unpair') {
      const batch = parseBatch(body.batch)
      const filename = parseSourceFilename(body.filename)
      if (!batch || !filename) throw new AgentInputError('batch and filename are required.')
      return Response.json({ ok: true, unpaired: await unpairRuler(batch, filename, runner) }, { headers })
    }
    return bad('Unknown action. Use next, pairs or unpair.')
  } catch (error) {
    return failure(error)
  }
}
