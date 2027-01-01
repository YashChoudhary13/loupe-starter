import 'server-only'
import { agentPrintOn, relayAutoPrint, relayPrinter, type PcWord } from '@/lib/print-relay/client'
import { ShopifyClient } from '@/lib/shopify/client'
import { supabaseServer } from '@/lib/supabase/server'
import { openSlips } from './agent-live'
import { WATCH_ALIVE_S } from './paper-watch'
import { paperBatches } from './store'

/**
 * D246: whether new slips can come out of the office printer right now, and if not, what stopped and what to do. Read-only:
 * it books nothing, prints nothing and marks nothing. The alarm on the Canada server (`pending-orders/print_alarm.py`) asks every
 * minute, keeps the time a stop has lasted and tells the owner; it also notices when Loupe itself does not answer.
 */
export type StopCode = 'relay' | 'pc' | 'off' | 'paused' | 'printer' | 'watch' | 'shopify' | 'paper' | 'series' | 'wallet'
export interface PrintHealth { via: 'agent' | 'chrome'; stop: { code: StopCode; what: string; todo: string } | null; ready: number[] | null; pc: boolean }
export interface HealthRead {
  via: 'agent' | 'chrome'; now: Date
  /** undefined: the relay did not answer; null: the PC never spoke. */
  word: PcWord | null | undefined
  watchSeen: number
  ready: number[] | null
  /** Batches handed to the printer and not on paper yet. */
  handed: { at: string; slips: number }[]
  /** Slips a courier's account refuses, by its code. */
  refused: { series: number; wallet: number }
}
/** The PC posts its word every 5 seconds; a release or a restart of the relay takes well under a minute. */
const PC_SILENT_S = 60
const PAPER_LATE_MIN = 8
/** A batch that never came out waits for a person's word on the Print slips page; after this it is no longer "printing stopped". */
const PAPER_OLD_MIN = 180

export function printHealth(read: HealthRead): PrintHealth {
  const { via, word, now } = read, agent = via === 'agent'
  const ages = read.handed.map(batch => ({ ...batch, minutes: Math.floor((now.getTime() - Date.parse(batch.at)) / 60_000) })).filter(batch => batch.minutes >= PAPER_LATE_MIN && batch.minutes < PAPER_OLD_MIN)
  const pc = !!word && word.age <= PC_SILENT_S
  const stop = (): PrintHealth['stop'] => {
    if (word === undefined) return { code: 'relay', what: 'The print relay on server 1 does not answer.', todo: 'Ask Claude to check the office print relay on server 1. Nothing is lost: the orders print when it is back.' }
    if (!pc) return { code: 'pc', what: 'The office PC is off, asleep or has no internet.', todo: `Ask somebody at the office to turn the PC on and check its internet. ${agent ? 'The waiting orders then print by themselves.' : 'Then sign in to Loupe in the print window.'}` }
    if (agent && !word.on) return { code: 'off', what: `Auto print is switched off on the office PC${word.by === 'person' ? ' (somebody clicked it)' : ''}.`, todo: 'Click the auto print button on the office PC to switch it on.' }
    if (agent && word.paused) return { code: 'paused', what: 'The print queue on the office PC is paused.', todo: 'Open Qimati Print on the office PC and press Resume.' }
    if (!word.ready) return { code: 'printer', what: 'The office printer is not ready.', todo: 'Check that the Brother printer is on, has paper, its cover is closed and its cable is in.' }
    if (now.getTime() / 1000 - read.watchSeen > WATCH_ALIVE_S) return { code: 'watch', what: 'The printer watch on the office PC has stopped, so Loupe cannot see what comes out.', todo: 'Restart the office PC.' }
    if (!read.ready) return { code: 'shopify', what: 'Loupe cannot read the open orders from Shopify.', todo: 'If this lasts, ask Claude to check Loupe and Shopify.' }
    if (ages.length) return { code: 'paper', what: `${ages.reduce((sum, batch) => sum + batch.slips, 0)} slips went to the printer ${Math.max(...ages.map(batch => batch.minutes))} minutes ago and have not come out.`, todo: 'Check the printer for paper, an open cover or a jam. Do not print them a second time: they are still in its queue.' }
    if (read.refused.series) return { code: 'series', what: `DTDC has no numbers left, so ${read.refused.series} slips cannot print.`, todo: 'Ask DTDC for a new number series. The slips then print by themselves.' }
    if (read.refused.wallet) return { code: 'wallet', what: `The Delhivery wallet is empty, so ${read.refused.wallet} slips cannot print.`, todo: 'Recharge the Delhivery wallet. The slips then print by themselves.' }
    return null
  }
  return { via, stop: stop(), ready: read.ready, pc }
}

async function refusedSlips(): Promise<HealthRead['refused']> {
  const { data, error } = await supabaseServer().from('slip_pages').select('red_kind').eq('shop_domain', new ShopifyClient().config.storeDomain).eq('state', 'red').in('red_kind', ['NO_SERIES_AVAILABLE', 'WALLET'])
  if (error) throw new Error('The waiting slips could not be read.')
  const count = (kind: string) => (data ?? []).filter(row => row.red_kind === kind).length
  return { series: count('NO_SERIES_AVAILABLE'), wallet: count('WALLET') }
}

export async function readPrintHealth(now = new Date()): Promise<PrintHealth> {
  const [word, watchSeen, slips, batches, refused] = await Promise.all([
    relayAutoPrint(null).catch(() => undefined),
    relayPrinter(now.getTime() / 1000).then(read => read.watch_seen, () => 0),
    openSlips().catch(cause => { console.error('print health: orders not read', cause instanceof Error ? cause.message : cause); return null }),
    paperBatches(), refusedSlips(),
  ])
  return printHealth({ via: agentPrintOn() ? 'agent' : 'chrome', now, word, watchSeen, ready: slips && slips.ready, handed: batches.flatMap(batch => (batch.handed_at ? [{ at: batch.handed_at, slips: batch.order_count }] : [])), refused })
}
