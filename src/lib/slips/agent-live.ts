import 'server-only'
import { randomUUID } from 'node:crypto'
import { serverEnv } from '@/lib/env'
import { istDay } from '@/lib/flow/day'
import { holdListLate, printHoldList } from '@/lib/flow/hold-list'
import { renderCourierCheck, renderHoldList } from '@/lib/flow/hold-list-render'
import { holdListDeps, holdListDueToday } from '@/lib/flow/hold-list-store'
import { printCourierCheck } from '@/lib/flow/last-check'
import { courierCheckDueNow, printCheckDeps } from '@/lib/flow/last-check-store'
import { duePageCount } from '@/lib/flow/pages'
import { agentPrintOn, relayAutoPrint, relayCancel, relayRetry, relaySendPdf } from '@/lib/print-relay/client'
import { ShopifyClient } from '@/lib/shopify/client'
import { listOpenOrders } from '@/lib/shopify/slip-orders'
import { AGENT_ACTOR, type AgentPrintDeps, type DuePaper, type Notes } from './agent-print'
import { askRelay, lockRun, paperJobs, readState, saveJobs, saveState, unlockRun } from './agent-store'
import { firstSlips } from './auto'
import { printLive } from './live-print'
import { AGENT_HAND, agentHand, livePaperDeps, mayReprint, reconcilePaper, takeBack } from './paper-watch'
import { htmlToPdf, MAX_BYTES, MAX_PAGES, PdfError, slipPdfs } from './pdf'
import { num } from './plan'
import { NothingToPrint, select } from './print'
import { reprintBatch } from './reprint-batch'
import { handBatch, loadBatch, paperBatches, printedOrderIds, record, unackedBatches } from './store'

/** D239: the timed job (`agent-print.ts`) against the live shop, store, couriers and relay. */
const NOTES = 'agent_print'

/** The two papers that are no batch, made by the ?auto page's own functions. They mark the office PC's one copy as they are
 * made, so each is made twice: once with those marks held back, for the PDF; once for real, when Windows has it. */
async function duePapers(): Promise<DuePaper[]> {
  const now = new Date(), day = istDay(now), yes = async () => true, quiet = async () => undefined
  if (await holdListDueToday()) return [{ label: 'hold list', finish: true, make: async () => {
    const deps = holdListDeps()
    const list = await printHoldList(now, AGENT_ACTOR, { ...deps, markPrinted: yes, markAutoPrinted: yes, markWarningPrinted: yes, record: quiet }, { auto: true })
    return { key: `${list.ownerUnread ? 'hold_warning' : 'hold_list'}:${day}`, html: renderHoldList(list, holdListLate(list.day, now)), claim: () => printHoldList(now, AGENT_ACTOR, deps, { auto: true }) }
  } }]
  if (await courierCheckDueNow(now)) return [{ label: 'check before the pickup', finish: false, make: async () => {
    const paper = await printCourierCheck(now, AGENT_ACTOR, { ...printCheckDeps, claim: yes, record: quiet }, { auto: true })
    return { key: `last_check:${paper.courier}:${day}`, html: renderCourierCheck(paper.list, paper.courier), claim: () => printCourierCheck(now, AGENT_ACTOR, printCheckDeps, { auto: true }) }
  } }]
  return []
}

/** The orders that want a first slip: how many, the numbers of those that may print now, and the pages waiting beside them. */
export async function openSlips(): Promise<{ waiting: number; ready: number[]; due: number }> {
  const [selection, due] = await Promise.all([select({ listOpenOrders: () => listOpenOrders(new ShopifyClient()), store: { printedOrderIds } }, null), duePageCount()])
  if (selection.truncated) throw new Error('Shopify has more open orders than Loupe reads in one go.')
  return { waiting: selection.rows.length, ready: firstSlips(selection.rows, serverEnv.printBufferMin, new Date()).ready.map(row => num(row.order.name)), due }
}

export function liveAgentDeps(): AgentPrintDeps {
  const active = agentPrintOn()
  return {
    active, now: () => new Date(), newId: randomUUID,
    load: async () => (await readState<Notes>(NOTES)) ?? {}, save: notes => saveState(NOTES, notes),
    lock: lockRun, unlock: unlockRun, report: relayAutoPrint,
    // On `chrome` the ?auto page settles its own batches; this looks only for one the print agent still has.
    settle: async () => (active || (await paperBatches()).some(agentHand) ? reconcilePaper(livePaperDeps()) : { alive: false, papers: new Map(), batches: [] }),
    takeBack: (batch, paper) => takeBack(batch.agent ?? [], paper.done ?? [], true, relayCancel, jobs => saveJobs(batch.id, jobs)),
    saveJobs,
    hand: async batchId => {
      const id = `${AGENT_HAND}${randomUUID()}`, count = await handBatch(batchId, { id, at: new Date(), office: true, blind: false })
      if (count !== null) await record(batchId, 'slips.handed', { count, hand: id, office: true, agent: true }, AGENT_ACTOR)
      return count
    },
    send: (job, body, filename) => relaySendPdf({ id: job.id, filename, body, pages: job.pages, uploader: AGENT_ACTOR }),
    ask: askRelay, retry: relayRetry,
    unhanded: async alive => (await unackedBatches()).filter(batch => !agentHand(batch) && mayReprint(batch, alive)).map(batch => batch.id),
    again: async batchId => {
      const batch = await loadBatch(batchId)
      if (!batch || batch.acked_at) return { refused: '' }
      const kept = await paperJobs(batch), again = await reprintBatch(batch, AGENT_ACTOR, true)
      return again.refused === undefined ? { ...again, kept } : again
    },
    waiting: async () => {
      const { waiting, ready, due } = await openSlips()
      return { waiting: waiting + due, ready: ready.length + due }
    },
    print: () => printLive(AGENT_ACTOR, null, { auto: true }).catch(cause => { if (cause instanceof NothingToPrint) return null; throw cause }),
    pdfs: document => slipPdfs(document),
    paperPdf: async html => {
      const pdf = await htmlToPdf(html)
      if (pdf.pages.length > MAX_PAGES || pdf.body.length > MAX_BYTES) throw new PdfError(`A PDF of ${pdf.pages.length} pages is more than the office PC takes.`)
      return { body: pdf.body, pages: pdf.pages.length }
    },
    duePapers,
  }
}
