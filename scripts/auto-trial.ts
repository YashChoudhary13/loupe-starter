/**
 * The courier-scan trial (D217, AUTO_FULFIL=shadow), read only: what the job would have done beside what staff did, for one
 * IST day, number by number. Order numbers, tracking numbers, courier events and times only; no customer data.
 *
 *   npx tsx --conditions=react-server --env-file=<env> scripts/auto-trial.ts [YYYY-MM-DD]
 *
 * On server 3: cd ~/loupe/current && npx tsx --conditions=react-server --env-file=../shared/.env scripts/auto-trial.ts 2026-12-17
 * It reads the day's events and the job's state (`auto:last`, as it stands now) and writes nothing.
 */
import { DAY_EVENTS, trialOf, type DayEvent } from '../src/lib/dispatch/auto-report'
import { STATE_KEY, type AutoState } from '../src/lib/dispatch/auto'
import { istDay } from '../src/lib/flow/day'
import { ShopifyClient } from '../src/lib/shopify/client'
import { supabaseServer } from '../src/lib/supabase/server'

const day = process.argv[2] ?? istDay(new Date())
if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) throw new Error('Usage: scripts/auto-trial.ts [YYYY-MM-DD]')
const from = new Date(`${day}T00:00:00+05:30`), to = new Date(from.getTime() + 86_400_000)
const db = supabaseServer()

async function main() {
  const events: (DayEvent & { created_at: string })[] = []
  for (let at = 0; ; at += 1000) {
    const { data, error } = await db.from('events').select('event,actor,detail,created_at').in('event', [...DAY_EVENTS]).gte('created_at', from.toISOString()).lt('created_at', to.toISOString()).order('created_at').range(at, at + 999)
    if (error) throw new Error(`events: ${error.message}`)
    events.push(...(data ?? []) as (DayEvent & { created_at: string })[])
    if ((data ?? []).length < 1000) break
  }
  const { data: row, error } = await db.from('order_flow_state').select('value').eq('shop_domain', new ShopifyClient().config.storeDomain).eq('key', STATE_KEY).maybeSingle()
  if (error) throw new Error(`state: ${error.message}`)
  const state = (row?.value ?? null) as Partial<AutoState> | null
  const t = trialOf(events, state)
  // What the job knew of each number: its last decision of the day, with the courier's proof.
  const last = new Map<string, string>()
  for (const e of events.filter(item => item.event.startsWith('auto.'))) {
    const proof = e.detail.proof as { at?: string; by?: string } | null | undefined
    const what = e.event === 'auto.would_fulfil' ? `would send ${(e.detail.orders as unknown[] ?? []).join(' ')}` : e.event === 'auto.after_staff' ? `after staff: ${String(e.detail.verdict)}` : `skipped: ${String(e.detail.reason)}`
    last.set(String(e.detail.number), `${what}${proof?.by ? `; ${proof.by} at ${new Date(proof.at ?? '').toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' })}` : ''}${e.detail.say ? `; ${String(e.detail.say)}` : ''}`)
  }
  const show = (title: string, numbers: readonly string[]) => {
    console.log(`\n${title}: ${numbers.length}`)
    for (const number of numbers) console.log(`  ${number}${last.has(number.split(' ')[0]) ? `  [${last.get(number.split(' ')[0])}]` : ''}`)
  }
  console.log(`Courier-scan trial for ${day}: ${events.length} events read; state of ${state?.at ?? 'never'} (${state?.mode ?? 'no mode'}).`)
  show('1. Would send, staff (or Shopify admin) sent the same number', t.agree)
  show('   of them with other orders than the job\'s', t.differ)
  show('2. Would send, staff did not fulfil', t.jobOnly)
  for (const [reason, numbers] of Object.entries(t.refused).sort(([a], [b]) => a.localeCompare(b))) show(`3. Staff fulfilled, the job would refuse: ${reason}`, numbers)
  if (!Object.keys(t.refused).length) show('3. Staff fulfilled, the job would refuse', [])
  show('4. Proven by the courier, fulfilled by nobody', t.nobody)
  show('5. Staff fulfilled, no courier scan read by the job', t.unseen)
}
main().catch(cause => { console.error(cause instanceof Error ? cause.message : cause); process.exit(1) })
