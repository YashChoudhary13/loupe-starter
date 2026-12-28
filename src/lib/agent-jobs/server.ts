import 'server-only'

import { randomUUID } from 'node:crypto'

import type { Operator } from '@/lib/auth/authorize'
import { consoleObjectStore } from '@/lib/console/images'
import { ConsoleError } from '@/lib/console/mutations'
import { rulersFor } from '@/lib/sizes/server'
import { supabaseServer } from '@/lib/supabase/server'

import { parseJobKind, parseJobLabel, redoJobLabel, type JobKind, type JobStatus } from './label'
import { NO_COUNTS, type PhotoCounts } from './tracking'
import { photoCountsFor } from './tracking-server'

/**
 * D143: Enhance jobs. Operator side: a job collects phone photographs under
 * `intake/<job>/<photo>.<ext>` and is queued. Enhancer side (bearer AGENT_SECRET):
 * claim, heartbeat, finish. The finals come back through /api/agent/images with the
 * job label as `batch` (D142).
 */

const EXTENSIONS = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'image/heic': 'heic' } as const
type PhotoMime = keyof typeof EXTENSIONS
export const JOB_PHOTO_MAX_BYTES = 50_000_000
const PUT_TTL_SECONDS = 15 * 60
const GET_TTL_SECONDS = 20 * 60

export interface JobSummary {
  readonly id: string
  readonly label: string
  readonly status: JobStatus
  readonly createdAt: string
  readonly queuedAt: string | null
  readonly startedAt: string | null
  readonly finishedAt: string | null
  readonly runner: string | null
  readonly note: string | null
  readonly error: string | null
  readonly photoCount: number
  readonly resultCount: number
  /** D145: a redo carries the operator's note and the image it replaces. */
  readonly kind: JobKind
  readonly instructions: string | null
  readonly redoOf: string | null
  /** D170: every photograph's state, a wait the job is under, and how many passes it has had. */
  readonly counts: PhotoCounts
  readonly notBefore: string | null
  readonly holdReason: 'limit' | 'login' | null
  readonly passes: number
}

interface JobRow {
  id: string; label: string; status: JobStatus; created_at: string; queued_at: string | null; started_at: string | null
  finished_at: string | null; runner: string | null; note: string | null; error: string | null; photo_count: number; result_count: number
  kind?: JobKind | null; instructions?: string | null; redo_of_intake_id?: string | null
  not_before?: string | null; hold_reason?: string | null; passes?: number | null
}
const JOB_COLUMNS = 'id, label, status, created_at, queued_at, started_at, finished_at, runner, note, error, photo_count, result_count, kind, instructions, redo_of_intake_id, not_before, hold_reason, passes'

function summary(r: JobRow, counts: PhotoCounts = NO_COUNTS): JobSummary {
  return {
    counts, notBefore: r.not_before ?? null, holdReason: r.hold_reason === 'limit' || r.hold_reason === 'login' ? r.hold_reason : null, passes: r.passes ?? 0,
    id: r.id, label: r.label, status: r.status, createdAt: r.created_at, queuedAt: r.queued_at, startedAt: r.started_at,
    finishedAt: r.finished_at, runner: r.runner, note: r.note, error: r.error, photoCount: r.photo_count, resultCount: r.result_count,
    kind: parseJobKind(r.kind), instructions: r.instructions ?? null, redoOf: r.redo_of_intake_id ?? null,
  }
}

function rpcError(message: string, error: { code?: string; message: string; hint?: string | null }): ConsoleError {
  const hint = error.hint?.trim()
  return new ConsoleError(hint || message, [error.code, error.message].filter(Boolean).join(' · '), error.code !== '55000' && error.code !== '22023')
}

export async function createJob(operator: Operator, rawLabel: unknown): Promise<JobSummary> {
  const label = parseJobLabel(rawLabel)
  const { data, error } = await supabaseServer()
    .from('agent_jobs').insert({ label, created_by: operator.email }).select(JOB_COLUMNS).single<JobRow>()
  if (error) {
    if (error.code === '23505') throw new ConsoleError(`A batch called "${label}" already exists. Pick another label.`, null, false)
    throw new ConsoleError('The batch could not be created.', error.message, true)
  }
  return summary(data)
}

export async function beginJobPhotoUpload(
  _operator: Operator,
  input: { jobId: string; filename: string; mimeType: string; bytes: number },
): Promise<{ photoId: string; uploadUrl: string; contentType: PhotoMime; thumbUploadUrl: string }> {
  const filename = input.filename.trim()
  if (!filename || filename.length > 255 || /[/\\\u0000-\u001f\u007f]/u.test(filename)) throw new ConsoleError('That filename cannot be used.', null, false)
  if (!(input.mimeType in EXTENSIONS)) throw new ConsoleError('Photos must be JPEG, PNG, WebP or HEIC.', `Received ${input.mimeType || '(missing)'}`, false)
  const mime = input.mimeType as PhotoMime
  if (!Number.isSafeInteger(input.bytes) || input.bytes <= 0 || input.bytes > JOB_PHOTO_MAX_BYTES) throw new ConsoleError('That photo is empty or larger than 50 MB.', null, false)
  const db = supabaseServer()
  const { data: job, error: jobError } = await db.from('agent_jobs').select('status').eq('id', input.jobId).maybeSingle<{ status: JobStatus }>()
  if (jobError || !job) throw new ConsoleError('That batch no longer exists.', jobError?.message ?? null, false)
  if (job.status !== 'collecting') throw new ConsoleError(`That batch is already ${job.status}; start a new one.`, null, false)
  const photoId = randomUUID()
  const key = `intake/${input.jobId}/${photoId}.${EXTENSIONS[mime]}`
  const { error } = await db.from('agent_job_photos').insert({ id: photoId, job_id: input.jobId, storage_key: key, filename, bytes: input.bytes })
  if (error) throw new ConsoleError('The photo upload could not be started.', error.message, true)
  const store = consoleObjectStore()
  const [uploadUrl, thumbUploadUrl] = await Promise.all([store.presignPut(key, mime, PUT_TTL_SECONDS, { maxBytes: JOB_PHOTO_MAX_BYTES, expectedBytes: input.bytes }), store.presignPut(thumbKeyFor(key), 'image/jpeg', PUT_TTL_SECONDS, { maxBytes: JOB_PHOTO_MAX_BYTES })])
  return { photoId, uploadUrl, contentType: mime, thumbUploadUrl }
}

/** `intake/<job>/<photo>.jpg` → `intake/<job>/<photo>.thumb.jpg` (D170). */
export const thumbKeyFor = (storageKey: string): string => `${storageKey.replace(/\.[^./]+$/u, '')}.thumb.jpg`

export async function finishJobPhotoUpload(_operator: Operator, photoId: string): Promise<{ photoCount: number }> {
  const db = supabaseServer()
  const { data: photo, error } = await db.from('agent_job_photos').select('storage_key, status').eq('id', photoId).maybeSingle<{ storage_key: string; status: string }>()
  if (error || !photo) throw new ConsoleError('That photo upload was not found.', error?.message ?? null, false)
  const head = await consoleObjectStore().head(photo.storage_key)
  if (!head) throw new ConsoleError('The photo never reached storage. Try it again.', photo.storage_key, true)
  // ponytail: no decode here; the enhancer reads the file itself. Width/height stay null.
  // D170: the browser sends a small thumbnail beside the photo; when it arrived, the batch grid shows it.
  const thumbKey = thumbKeyFor(photo.storage_key)
  if (await consoleObjectStore().head(thumbKey).catch(() => null)) await db.from('agent_job_photos').update({ thumb_key: thumbKey }).eq('id', photoId)
  const { data, error: rpcErr } = await db.rpc('agent_job_photo_uploaded', { p_photo_id: photoId, p_bytes: head.bytes })
  if (rpcErr) throw rpcError('The photo could not be recorded.', rpcErr)
  return { photoCount: typeof data === 'number' ? data : 0 }
}

export async function queueJob(operator: Operator, jobId: string): Promise<void> {
  const { error } = await supabaseServer().rpc('agent_job_queue', { p_job_id: jobId, p_actor: operator.email })
  if (error) throw rpcError('The batch could not be sent.', error)
}

export async function listJobs(limit = 30): Promise<readonly JobSummary[]> {
  const { data, error } = await supabaseServer().from('agent_jobs').select(JOB_COLUMNS).order('created_at', { ascending: false }).limit(limit)
  if (error) throw new ConsoleError('The batches could not be listed.', error.message, true)
  const rows = (data ?? []) as JobRow[]
  const counts = await photoCountsFor(rows.map((r) => r.id))
  return rows.map((r) => summary(r, counts.get(r.id)))
}

export async function listJobsByStatus(status: JobStatus, limit: number): Promise<readonly JobSummary[]> {
  const { data, error } = await supabaseServer().from('agent_jobs').select(JOB_COLUMNS).eq('status', status).order('created_at', { ascending: false }).limit(limit)
  if (error) throw new ConsoleError('The batches could not be listed.', error.message, true)
  return ((data ?? []) as JobRow[]).map((r) => summary(r))
}

export interface ClaimedJob {
  readonly id: string
  readonly label: string
  readonly photo_count: number
  /** D145: `redo` jobs carry the operator's note; every photo then names the intake it replaces. */
  readonly kind: JobKind
  readonly instructions: string | null
  readonly redo_of: string | null
  /** D148: a `render` job of an approved restock names the old product; null when it is a new piece. */
  readonly restock: unknown
  /** D241: `ruler` is the photograph of the same piece with the ruler; `sized` says its size is known already, `size` which. */
  readonly photos: readonly { id: string; filename: string; url: string; replaces: string | null; ruler: { filename: string; url: string } | null; sized: boolean; size: unknown }[]
  /** D242: a redo's wrong picture, as the operator saw it, and whether `photos` holds the real phone photograph or only that same picture. */
  readonly current: { readonly filename: string; readonly url: string; readonly raw_known: boolean } | null
  /** D170: which pass over the job this is; only the photographs still waiting come with it. */
  readonly pass: number
  /** D241: false when nobody has looked through this batch for ruler pairs yet. */
  readonly rulers_checked: boolean
}

/** The photographs of the running pass, as the runner needs them. Read again once ruler photographs have left it (D241). */
export async function workingPhotos(jobId: string, redoOf: string | null): Promise<ClaimedJob['photos']> {
  const { data: photos, error: photosError } = await supabaseServer().from('agent_job_photos')
    .select('id, filename, storage_key').eq('job_id', jobId).eq('status', 'uploaded').eq('work_state', 'working').order('created_at', { ascending: true })
  if (photosError) throw new ConsoleError('The job photos could not be listed.', photosError.message, true)
  const store = consoleObjectStore()
  const taken = (photos ?? []) as { id: string; filename: string; storage_key: string }[]
  const { twins, sizes } = await rulersFor(taken)
  return Promise.all(taken.map(async (p) => ({
    id: p.id, filename: p.filename, url: await store.presignGet(p.storage_key, GET_TTL_SECONDS), replaces: redoOf,
    ruler: twins.get(p.id) ?? null, sized: sizes.has(p.storage_key), size: sizes.get(p.storage_key) ?? null,
  })))
}

export async function claimJob(runner: string, leaseSeconds: number, maxPhotos: number | null = null): Promise<ClaimedJob | null> {
  const db = supabaseServer()
  const { data, error } = await db.rpc('agent_job_claim', { p_runner: runner, p_lease_seconds: leaseSeconds, p_max_photos: maxPhotos })
  if (error) throw rpcError('No job could be claimed.', error)
  const job = data as { id: string; label: string; photo_count: number; kind?: string | null; instructions?: string | null; redo_of?: string | null; pass?: number | null } | null
  if (!job) return null
  const kind = parseJobKind(job.kind)
  const redoOf = kind === 'redo' ? job.redo_of ?? null : null
  // ponytail: one extra read instead of another version of agent_job_claim.
  const { data: extra, error: extraError } = await db.from('agent_jobs').select('restock, rulers_checked_at').eq('id', job.id).maybeSingle<{ restock: unknown; rulers_checked_at: string | null }>()
  // Without it an approved restock would be rendered as a new piece. The job comes back when its lease ends.
  if (extraError && kind === 'render') throw new ConsoleError('The job could not be read.', extraError.message, true)
  const photos = await workingPhotos(job.id, redoOf)
  const current = redoOf ? await redoPicture(db, consoleObjectStore(), job.id, redoOf) : null
  return {
    id: job.id, label: job.label, photo_count: job.photo_count, kind, instructions: job.instructions ?? null, redo_of: redoOf,
    restock: kind === 'render' ? extra?.restock ?? null : null, photos, current, pass: job.pass ?? 1,
    rulers_checked: kind !== 'batch' || extra?.rulers_checked_at != null,
  }
}

/** D242: the picture a redo is about. A job of before this column, or a version deleted since, falls back to the one in use. */
async function redoPicture(db: ReturnType<typeof supabaseServer>, store: ReturnType<typeof consoleObjectStore>, jobId: string, intakeFileId: string): Promise<ClaimedJob['current']> {
  const [job, file, versions] = await Promise.all([
    db.from('agent_jobs').select('redo_version_id').eq('id', jobId).maybeSingle<{ redo_version_id: string | null }>(),
    db.from('intake_files').select('agent_source_photo_id').eq('id', intakeFileId).maybeSingle<{ agent_source_photo_id: string | null }>(),
    db.from('image_versions').select('id, storage_key, is_selected').eq('intake_file_id', intakeFileId).order('version_no', { ascending: false }),
  ])
  const failed = job.error ?? file.error ?? versions.error
  if (failed) throw new ConsoleError('The picture to correct could not be read.', failed.message, true)
  const rows = (versions.data ?? []) as { id: string; storage_key: string; is_selected: boolean }[]
  const seen = rows.find((v) => v.id === job.data?.redo_version_id) ?? rows.find((v) => v.is_selected) ?? rows[0]
  if (!seen) return null
  return {
    filename: `current.${seen.storage_key.split('.').pop() ?? 'png'}`,
    url: await store.presignGet(seen.storage_key, GET_TTL_SECONDS),
    raw_known: Boolean(file.data?.agent_source_photo_id),
  }
}

/** D145, D242: "Redo" — one redo job, queued at once, with the phone photograph, the version that was on screen and the operator's words. */
export async function requestReenhance(operator: Operator, intakeFileId: string, versionId: string, note: string, filename: string): Promise<{ jobId: string; label: string }> {
  const trimmed = note.trim()
  if (!trimmed || trimmed.length > 500) throw new ConsoleError('Say what is wrong with the picture, in up to 500 characters.', null, false)
  const { data, error } = await supabaseServer().rpc('request_reenhance', {
    p_intake_file_id: intakeFileId, p_note: trimmed, p_actor: operator.email, p_label: redoJobLabel(filename, new Date()), p_version_id: versionId,
  })
  if (error) throw rpcError('The picture could not be sent to Claude.', error)
  const row = data as { job_id?: unknown; label?: unknown } | null
  if (!row || typeof row.job_id !== 'string') throw new ConsoleError('The database returned no job id.', null, true)
  return { jobId: row.job_id, label: typeof row.label === 'string' ? row.label : '' }
}

export async function heartbeatJob(jobId: string, runner: string, leaseSeconds: number): Promise<void> {
  const { error } = await supabaseServer().rpc('agent_job_heartbeat', { p_job_id: jobId, p_runner: runner, p_lease_seconds: leaseSeconds })
  if (error) throw rpcError('The heartbeat was refused.', error)
}

export async function finishJob(input: {
  jobId: string; runner: string; status: 'done' | 'failed'; note: string | null; error: string | null; resultCount: number
}): Promise<void> {
  const { error } = await supabaseServer().rpc('agent_job_finish', {
    p_job_id: input.jobId, p_runner: input.runner, p_status: input.status, p_note: input.note, p_error: input.error, p_result_count: input.resultCount,
  })
  if (error) throw rpcError('The job could not be finished.', error)
}
