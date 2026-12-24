import { actorFor, NotAuthorisedError, requireOperatorForAction } from '@/lib/auth/authorize'
import { serverEnv } from '@/lib/env'
import { isOwnOrigin } from '@/lib/faces/server'
import { HoldListRefused } from '@/lib/flow/hold-list'
import { renderCourierCheck } from '@/lib/flow/hold-list-render'
import { agentPrintOn } from '@/lib/print-relay/client'
import { AGENT_PRINTS } from '@/lib/slips/auto'
import { SLIP_DOCUMENT_HEADERS } from '@/lib/slips/render'

export const dynamic = 'force-dynamic'
export const runtime = 'nodejs'

const text = (message: string, status: number) => new Response(message, { status, headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' } })

/** D215 (lead, ruling 2): a courier's last check before its pickup as a document, printed from a hidden frame (D152) like
 * the hold list. A POST from Loupe's own pages only. The office PC's page posts `auto=1` and gets the check due now, its one
 * copy of the day; `courier=DTDC|Delhivery` prints that courier's check of today again. Nothing with AUTO_FULFIL not on. */
export async function POST(request: Request) {
  try {
    const by = actorFor(await requireOperatorForAction())
    if (!isOwnOrigin(request.headers.get('origin'))) return text('Open Loupe before printing.', 403)
    if (serverEnv.autoFulfil !== 'on') return text('The check before the pickup is off.', 409)
    const form = new URLSearchParams(await request.text()), courier = form.get('courier')
    if (form.get('auto') === '1' && agentPrintOn()) return text(AGENT_PRINTS, 409) // D239
    const { printCourierCheck } = await import('@/lib/flow/last-check')
    const { printCheckDeps } = await import('@/lib/flow/last-check-store')
    const paper = await printCourierCheck(new Date(), by, printCheckDeps, { auto: form.get('auto') === '1', ...(courier === 'DTDC' || courier === 'Delhivery' ? { courier } : {}) })
    return new Response(renderCourierCheck(paper.list, paper.courier), { headers: SLIP_DOCUMENT_HEADERS })
  } catch (error) {
    if (error instanceof NotAuthorisedError) return text(error.message, 401)
    if (error instanceof HoldListRefused) return text(error.message, 409)
    console.error('last check: not printed', error instanceof Error ? error.message : String(error))
    return text('The check could not be printed. Reload and try again.', 400)
  }
}
