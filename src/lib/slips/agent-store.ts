import 'server-only'
import { relayCancel, RelayError, relayJob } from '@/lib/print-relay/client'
import { ShopifyClient } from '@/lib/shopify/client'
import { supabaseServer } from '@/lib/supabase/server'
import { AT_PRINTER, type AgentJob, type SlipBatchRow } from './types'
import { agentHand, takeBack, type AgentWord } from './paper-watch'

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

/** Each batch whose last hand-off went to the print agent, with its jobs and what the relay says of them. A batch only ever
 * handed to a browser is returned as it is, with no read. */
export async function withAgentJobs<T extends { id: string; hands?: SlipBatchRow['hands'] }>(batches: T[]): Promise<(T & { agent?: AgentWord[] })[]> {
  const ids = batches.filter(agentHand).map(batch => batch.id)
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

/** Best effort: whatever of these jobs the desktop has not started is stopped. Never throws. */
export async function stopJobs(batchId: string): Promise<void> {
  const stored = await readState<{ jobs: AgentJob[] }>(`${JOBS}${batchId}`).catch(() => null)
  await Promise.all((stored?.jobs ?? []).map(job => relayCancel(job.id).catch(() => undefined)))
}

/** Longer than the desktop's own round to the relay (about 5 s). */
const DESKTOP_SYNC_MS = 7_000
/** Everybody who prints by hand takes the run under one name, so two of them never wait for each other. */
const BY_HAND = '0d239000-0000-4000-8000-000000000239'
/** A person (or, after the way back, the office PC's Chrome window) is about to print this batch: whatever of it still waits
 * for the print agent is stopped first. Null: go ahead; else why not. */
export async function clearForPrint(batch: Pick<SlipBatchRow, 'id' | 'hands' | 'paper'>, running: boolean): Promise<string | null> {
  // The timed job must not send this batch between here and the page's acknowledgement: it leaves out its next minute.
  if (running && !(await lockRun(BY_HAND, 60))) return 'Loupe is sending slips to the office printer right now. Try again in a minute.'
  if (!agentHand(batch)) return null
  const [held] = await withAgentJobs([batch]), jobs = held?.agent ?? [], atPrinter = AT_PRINTER.has(batch.paper?.state ?? '')
  const why = await takeBack(jobs, batch.paper?.done ?? [], atPrinter, relayCancel, next => saveJobs(batch.id, next))
  // The desktop may have picked a queued job up a moment before the relay cancelled it: its next word says so.
  const queued = why || !atPrinter ? [] : jobs.filter(job => job.relay?.status === 'Queued')
  if (!queued.length) return why
  await new Promise(resolve => setTimeout(resolve, DESKTOP_SYNC_MS))
  const words = await Promise.all(queued.map(job => askRelay(job.id)))
  return words.every(word => word?.status === 'Cancelled') ? null : 'Not printed again: the office PC had already started on it. Look at the printer first.'
}
