import 'server-only'
import { relayCancel, RelayError, relayJob } from '@/lib/print-relay/client'
import { ShopifyClient } from '@/lib/shopify/client'
import { supabaseServer } from '@/lib/supabase/server'
import { AT_PRINTER, type AgentJob, type SlipBatchRow } from './types'
import { agentHand, everAgent, takeBack, type AgentWord } from './paper-watch'

/** D239: what Loupe keeps for the office PC's print agent, in `order_flow_state` (no migration): `agent_print:<batch id>`,
 * the relay jobs of a batch, stored before any is sent; and `agent_print`, the timed job's own notes. */
const db = () => supabaseServer()
const shop = () => new ShopifyClient().config.storeDomain
const JOBS = 'agent_print:'
const RUN_LOCK = 'agent_print:run'

export async function readState<T>(key: string): Promise<T | null> {
  const { data, error } = await db().from('order_flow_state').select('value').eq('shop_domain', shop()).eq('key', key).maybeSingle()
  if (error) throw new Error('The print jobs could not be read. Try again.')
  return (data?.value as T | undefined) ?? null
}
export async function saveState(key: string, value: unknown): Promise<void> {
  const { error } = await db().from('order_flow_state').upsert({ shop_domain: shop(), key, value, updated_at: new Date().toISOString() }, { onConflict: 'shop_domain,key' })
  if (error) throw new Error('The print jobs could not be stored, so nothing was sent.')
}
export const saveJobs = (batchId: string, jobs: readonly AgentJob[]): Promise<void> => saveState(`${JOBS}${batchId}`, { jobs })

/** What the relay says of one job: null when it does not know it, undefined when it did not answer. */
export const askRelay = (id: string): Promise<AgentWord['relay']> => relayJob(id).catch(cause => (cause instanceof RelayError && cause.status === 404 ? null : undefined))

/** Each batch the print agent ever had, with its jobs and what the relay says of them. A batch only ever handed to a browser
 * is returned as it is, with no read. */
export async function withAgentJobs<T extends { id: string; hands?: SlipBatchRow['hands'] }>(batches: T[]): Promise<(T & { agent?: AgentWord[] })[]> {
  const ids = batches.filter(everAgent).map(batch => batch.id)
  if (!ids.length) return batches
  const { data, error } = await db().from('order_flow_state').select('key,value').eq('shop_domain', shop()).in('key', ids.map(id => `${JOBS}${id}`))
  if (error) throw new Error('The print jobs could not be read. Try again.')
  const stored = new Map((data ?? []).map(row => [row.key as string, (row.value as { jobs: AgentJob[] }).jobs]))
  return Promise.all(batches.map(async batch => (ids.includes(batch.id) ? { ...batch, agent: await Promise.all((stored.get(`${JOBS}${batch.id}`) ?? []).map(async job => ({ ...job, relay: await askRelay(job.id) }))) } : batch)))
}

/** The timed job runs once at a time; the same token renews. A run that died leaves it for 5 minutes at most. */
export async function lockRun(token: string, seconds = 300): Promise<boolean> {
  const { data, error } = await db().rpc('flow_lock', { p_shop: shop(), p_key: RUN_LOCK, p_token: token, p_seconds: seconds })
  if (error) throw new Error('The office print run could not be claimed. Try again.')
  return data === true
}
export async function unlockRun(token: string): Promise<void> {
  const { error } = await db().rpc('flow_unlock', { p_shop: shop(), p_key: RUN_LOCK, p_token: token })
  if (error) console.error('office print run not released', error.message) // it runs out by itself
}

/** The jobs of a batch the printer said came out: their orders are on paper and are never printed with the rest again. */
export async function paperJobs(batch: Pick<SlipBatchRow, 'id' | 'paper'>): Promise<AgentJob[]> {
  const done = batch.paper?.done ?? []
  return done.length ? ((await readState<{ jobs: AgentJob[] }>(`${JOBS}${batch.id}`))?.jobs ?? []).filter(job => done.includes(job.id)) : []
}

/** Whatever of this batch the desktop has not started is stopped. False: the relay did not answer, so a copy waiting for the
 * office PC may still print. Never throws. */
export async function stopJobs(batchId: string): Promise<boolean> {
  const answers = await readState<{ jobs: AgentJob[] }>(`${JOBS}${batchId}`)
    .then(stored => Promise.all((stored?.jobs ?? []).map(job => relayCancel(job.id).then(() => true, cause => cause instanceof RelayError && (cause.status === 404 || cause.status === 409)))), () => [false])
  return answers.every(Boolean)
}

/** The desktop hears of a cancel at its next round to the relay and answers it at the one after, each about 5 s apart. */
const DESKTOP_ANSWERS_MS = 24_000
const ASK_EVERY_MS = 2_000
/** Everybody who prints by hand takes the run under one name, so two of them never wait for each other. */
const BY_HAND = '0d239000-0000-4000-8000-000000000239'
/** A person (`auto`: after the way back, the office PC's Chrome window) is about to print this batch: whatever of it still
 * waits for the print agent is stopped first, and the office PC itself must say it had not started. Null: go ahead; else why
 * not. A PC that does not answer refuses once, with the reason: a person who presses again has decided, the window never has. */
export async function clearForPrint(batch: Pick<SlipBatchRow, 'id' | 'hands' | 'paper'>, running: boolean, auto = false): Promise<string | null> {
  // The timed job must not send this batch between here and the page's acknowledgement: it leaves out its next minutes.
  if (running && !(await lockRun(BY_HAND, 120))) return 'Loupe is sending slips to the office printer right now. Try again in a minute.'
  if (!agentHand(batch)) return null
  const [held] = await withAgentJobs([batch]), jobs = held?.agent ?? [], done = batch.paper?.done ?? [], atPrinter = AT_PRINTER.has(batch.paper?.state ?? '')
  // Only the desktop knows whether it had these already; a job it never opened, or that failed for good, it cannot start.
  let asked = jobs.filter(job => !done.includes(job.id) && (job.relay?.status === 'Queued' || job.relay?.retrying || (auto && job.relay?.cancelling)))
  const refuse = async (words: string) => { if (running) await unlockRun(BY_HAND); return words } // nothing prints: the timed job may go on
  const why = await takeBack(jobs, done, atPrinter, relayCancel, next => saveJobs(batch.id, next))
  if (why) return refuse(why)
  for (const until = Date.now() + DESKTOP_ANSWERS_MS; asked.length;) {
    const words = await Promise.all(asked.map(async job => ({ job, word: await askRelay(job.id) })))
    if (words.some(({ word }) => word && !word.cancelling && (word.ambiguous || (word.status !== 'Cancelled' && word.status !== 'Failed')))) return refuse('Not printed again: the office PC had already started on it. Look at the printer first.')
    asked = words.filter(({ word }) => word === undefined || word?.cancelling).map(({ job }) => job)
    if (asked.length && Date.now() >= until) return refuse('Not printed yet: the office PC has not answered, so it may print these when it is back. Press Print now again to print them all the same, and throw away a second copy if one comes out there.')
    if (asked.length) await new Promise(resolve => setTimeout(resolve, ASK_EVERY_MS))
  }
  return null
}
