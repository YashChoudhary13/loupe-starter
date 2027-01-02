import 'server-only'
import { agentPrintOn, relayAutoPrint, relayPrinter, type PcWord } from '@/lib/print-relay/client'
import { ShopifyClient } from '@/lib/shopify/client'
import { supabaseServer } from '@/lib/supabase/server'
import { openSlips } from './agent-live'
import type { Hand } from './types'
import { WATCH_ALIVE_S } from './paper-watch'
import { paperBatches } from './store'

/**
 * D246: whether new slips can come out of the office printer right now, and if not, what stopped and what to do. Read-only:
 * it books nothing, prints nothing and marks nothing. The alarm on the Canada server (`alarm/` in the office print relay's repository) asks every
 * minute, keeps the time a stop has lasted and tells the owner; it also notices when Loupe itself does not answer.
 */
export type StopCode = 'relay' | 'pc' | 'off' | 'paused' | 'printer' | 'watch' | 'shopify' | 'paper' | 'series' | 'wallet' | 'courier'
export interface PrintHealth { via: 'agent' | 'chrome'; stop: { code: StopCode; what: string; todo: string; /** Since when, where Loupe knows it; otherwise the alarm counts. */ since?: string } | null; ready: number[] | null; pc: boolean }
export interface HealthRead {
  via: 'agent' | 'chrome'; now: Date
  /** undefined: the relay did not answer; null: the PC never spoke. */
  word: PcWord | null | undefined
  watchSeen: number
  ready: number[] | null
  /** Batches not on paper yet. */
  open: { made: string; slips: number; hands: Pick<Hand, 'at' | 'office'>[] }[]
  /** When the newest batch that the office printer did put on paper was made. */
  lastPrinted: string | null
  /** The code of every slip that waits because a courier's account books nothing. */
  refused: string[]
}
/** The PC posts its word every 5 seconds; a release or a restart of the relay takes well under a minute. */
const PC_SILENT_S = 60
/** Of 248 batches from 16 Dec to 1 Jan half were on paper within seconds and 95% within 2 minutes; each one over 8 minutes was a real stop. */
const PAPER_LATE_MIN = 8
const IST_MS = 5.5 * 3_600_000, istDay = (at: number) => Math.floor((at + IST_MS) / 86_400_000)
/** Given-up pages are no news: Loupe itself stops asking the courier after two days. */
const REFUSED_DAYS = 2

export function printHealth(read: HealthRead): PrintHealth {
  const { via, word, now } = read, agent = via === 'agent'
  // Printing stands still when nothing made after these has come out. One lost batch among printed ones is the paper watch's own alert (D212), and
  // a batch printed from another computer waits for a person. Counted from the first hand-off: each new try is a new hand-off.
  const late = read.open.filter(batch => batch.hands.at(-1)?.office !== false && !(read.lastPrinted && Date.parse(read.lastPrinted) > Date.parse(batch.made)))
    .map(batch => ({ slips: batch.slips, sent: batch.hands.length > 0, at: Date.parse(batch.hands[0]?.at ?? batch.made) }))
    .filter(batch => now.getTime() - batch.at >= PAPER_LATE_MIN * 60_000 && istDay(batch.at) === istDay(now.getTime()))
  const pc = !!word && word.age <= PC_SILENT_S
  const stop = (): PrintHealth['stop'] => {
    if (word === undefined) return { code: 'relay', what: 'The print relay on server 1 does not answer.', todo: 'Ask Claude to check the office print relay on server 1. Nothing is lost: the orders print when it is back.' }
    if (!pc) return { code: 'pc', what: 'The office PC is off, not signed in to Windows, or has no internet.', todo: `Ask somebody at the office to turn the PC on, sign in to Windows and check that it is on the office Wi-Fi. ${agent ? 'The waiting orders then print by themselves.' : 'Then sign in to Loupe in the print window.'}` }
    if (agent && !word.on) return { code: 'off', what: `Auto print is switched off on the office PC${word.by === 'person' ? ' (somebody clicked it)' : ''}.`, todo: 'Click the auto print button on the office PC to switch it on.' }
    if (agent && word.paused) return { code: 'paused', what: 'The print queue on the office PC is paused.', todo: 'Open Qimati Print on the office PC and press Resume.' }
    if (!word.ready) return { code: 'printer', what: 'The office printer is not ready.', todo: 'Check that the Brother printer is on, has paper, its cover is closed and its cable is in.' }
    if (now.getTime() / 1000 - read.watchSeen > WATCH_ALIVE_S) return { code: 'watch', what: 'The printer watch on the office PC has stopped, so Loupe cannot see what comes out.', todo: 'Restart the office PC and sign in to Windows.' }
    if (!read.ready) return { code: 'shopify', what: 'Loupe cannot read the open orders from Shopify.', todo: 'If this lasts, ask Claude to check Loupe and Shopify.' }
    if (late.length) {
      const slips = late.reduce((sum, batch) => sum + batch.slips, 0), since = new Date(Math.min(...late.map(batch => batch.at))).toISOString(), many = slips === 1 ? '1 slip' : `${slips} slips`
      return late.some(batch => batch.sent)
        ? { code: 'paper', since, what: `${many} went to the printer and did not come out.`, todo: 'Check the printer for paper, an open cover or a jam. Do not print them a second time: they are still in its queue.' }
        : { code: 'paper', since, what: `${many} are made but did not reach the office PC.`, todo: agent ? 'Ask Claude why Loupe cannot send them. Loupe keeps trying by itself.' : 'Click once on the print window on the office PC.' }
    }
    const refused = (code: string) => read.refused.filter(item => item === code).length, { length } = read.refused
    if (refused('NO_SERIES_AVAILABLE')) return { code: 'series', what: `DTDC has no numbers left. Slips that cannot print: ${refused('NO_SERIES_AVAILABLE')}.`, todo: 'Ask DTDC for a new number series. The slips then print by themselves.' }
    if (refused('WALLET')) return { code: 'wallet', what: `The Delhivery wallet is empty. Slips that cannot print: ${refused('WALLET')}.`, todo: 'Recharge the Delhivery wallet. The slips then print by themselves.' }
    if (length) return { code: 'courier', what: `A courier does not book. Slips that cannot print: ${length}.`, todo: 'Open Print slips in Loupe: each red order says what the courier answered. Loupe asks again every few minutes.' }
    return null
  }
  return { via, stop: stop(), ready: read.ready, pc }
}

const rows = async <T>(query: PromiseLike<{ data: unknown; error: unknown }>): Promise<T[]> => {
  const { data, error } = await query
  if (error) throw new Error('The waiting slips could not be read.')
  return (data ?? []) as T[]
}

export async function readPrintHealth(now = new Date()): Promise<PrintHealth> {
  const db = supabaseServer(), shop = new ShopifyClient().config.storeDomain, ago = (minutes: number) => new Date(now.getTime() - minutes * 60_000).toISOString()
  const [word, watchSeen, slips, batches, printed, pages, refused] = await Promise.all([
    relayAutoPrint(null).catch(() => undefined),
    relayPrinter(now.getTime() / 1000).then(read => read.watch_seen, () => 0),
    openSlips().catch(cause => { console.error('print health: orders not read', cause instanceof Error ? cause.message : cause); return null }),
    paperBatches(),
    rows<{ printed_at: string; hands: Hand[] | null }>(db.from('slip_batches').select('printed_at,hands').eq('shop_domain', shop).not('acked_at', 'is', null).order('printed_at', { ascending: false }).limit(20)),
    // Pages that wait beside the first slips (a new address, a club, a released order), and those a dead request still holds.
    rows<{ order_number: number }>(db.from('slip_pages').select('order_number').eq('shop_domain', shop).or(`state.eq.queued,and(state.eq.working,claimed_at.lt.${ago(5)})`)),
    rows<{ red_code: string | null }>(db.from('slip_pages').select('red_code').eq('shop_domain', shop).eq('state', 'red').eq('red_kind', 'account').gt('red_since', ago(REFUSED_DAYS * 1_440))),
  ])
  return printHealth({
    via: agentPrintOn() ? 'agent' : 'chrome', now, word, watchSeen, ready: slips && [...new Set([...slips.ready, ...pages.map(page => page.order_number)])],
    open: batches.map(batch => ({ made: batch.printed_at, slips: batch.order_count, hands: batch.hands ?? [] })),
    lastPrinted: printed.find(batch => batch.hands?.at(-1)?.office === true)?.printed_at ?? null, refused: refused.map(page => page.red_code ?? ''),
  })
}
