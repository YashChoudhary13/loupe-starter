import { AgentInputError, parseBatch, parseSourceFilename } from '@/lib/agent-intake/suggest'
import { JOB_HEADERS as headers, authorized, bad, failure, readBody } from '@/lib/agent-jobs/http'
import { parseRunner } from '@/lib/agent-jobs/label'
import { workingPhotos } from '@/lib/agent-jobs/server'
import { batchPhotos, pairRulers, unpairRuler } from '@/lib/sizes/server'

/**
 * D241: which photographs show the same piece twice, plain and beside the ruler. Bearer AGENT_SECRET only.
 * POST {action:'photos', runner, job_id} lists every undone photograph of the claimed batch;
 * {action:'pairs', runner, job_id, pairs:[{ruler, photo}]} records its pairs (empty: none) and answers with the photographs left in this pass;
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
    if (body.action === 'photos' || body.action === 'pairs') {
      if (!isUuid(body.job_id)) throw new AgentInputError('job_id must be a UUID.')
      if (body.action === 'photos') return Response.json({ ok: true, photos: await batchPhotos(body.job_id) }, { headers })
      if (!Array.isArray(body.pairs) || body.pairs.length > 500) throw new AgentInputError('pairs must be a list of at most 500.')
      const pairs = body.pairs.map((pair: unknown) => {
        const p = (pair ?? {}) as Record<string, unknown>
        if (!isUuid(p.ruler) || !isUuid(p.photo)) throw new AgentInputError('Every pair needs ruler and photo, both UUIDs.')
        return { ruler: p.ruler, photo: p.photo }
      })
      const paired = await pairRulers(body.job_id, pairs, runner)
      return Response.json({ ok: true, paired, photos: await workingPhotos(body.job_id, null) }, { headers })
    }
    if (body.action === 'unpair') {
      const batch = parseBatch(body.batch)
      const filename = parseSourceFilename(body.filename)
      if (!batch || !filename) throw new AgentInputError('batch and filename are required.')
      return Response.json({ ok: true, unpaired: await unpairRuler(batch, filename, runner) }, { headers })
    }
    return bad('Unknown action. Use photos, pairs or unpair.')
  } catch (error) {
    return failure(error)
  }
}
