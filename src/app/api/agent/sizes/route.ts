import { AgentInputError, parseBatch, parseSourceFilename } from '@/lib/agent-intake/suggest'
import { JOB_HEADERS as headers, authorized, bad, failure } from '@/lib/agent-jobs/http'
import { storeSize } from '@/lib/sizes/server'
import { parseSize } from '@/lib/sizes/text'

/**
 * D241: the size of one photographed piece, or why it could not be read. Bearer AGENT_SECRET only.
 * POST multipart/form-data: batch, source_filename (the plain photograph's), then either size (JSON, see
 * sizes/text.ts) with file (the size picture, JPEG), or problem (a sentence for the person who takes the photographs).
 */
export const dynamic = 'force-dynamic'
export const runtime = 'nodejs'
export const maxDuration = 60
const PICTURE_MAX_BYTES = 4_000_000

export async function POST(request: Request) {
  if (!authorized(request)) return new Response(null, { status: 401, headers })
  if (Number(request.headers.get('content-length') ?? '0') > PICTURE_MAX_BYTES + 65_536) return bad('The size picture is larger than 4 MB.', 413)
  let form: FormData
  try { form = await request.formData() } catch { return bad('Send multipart/form-data.') }
  try {
    const batch = parseBatch(form.get('batch'))
    const sourceFilename = parseSourceFilename(form.get('source_filename'))
    if (!batch || !sourceFilename) throw new AgentInputError('batch and source_filename are required.')
    const rawSize = form.get('size')
    const rawProblem = form.get('problem')
    const problem = typeof rawProblem === 'string' ? rawProblem.replace(/\s+/g, ' ').trim().slice(0, 300) || null : null
    const file = form.get('file')
    let picture: Buffer | null = null
    if (file instanceof File) {
      if (file.type !== 'image/jpeg' || file.size === 0 || file.size > PICTURE_MAX_BYTES) throw new AgentInputError('file must be a JPEG of at most 4 MB.')
      picture = Buffer.from(await file.arrayBuffer())
    }
    const size = typeof rawSize === 'string' && rawSize ? parseSize(JSON.parse(rawSize)) : null
    return Response.json({ ok: true, ...(await storeSize({ batch, sourceFilename, size, problem, picture })) }, { headers })
  } catch (error) {
    return failure(error)
  }
}
