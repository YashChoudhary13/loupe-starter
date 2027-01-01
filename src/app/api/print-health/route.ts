import { isCronAuthorized } from '@/lib/cron/auth'
import { serverEnv } from '@/lib/env'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

// D246: read by the print alarm on the Canada server every minute. It changes nothing; its own token opens this page only.
export async function GET(request: Request): Promise<Response> {
  if (!isCronAuthorized(request, serverEnv.printHealthToken)) return Response.json({ error: 'Unauthorized' }, { status: 401 })
  try {
    const { readPrintHealth } = await import('@/lib/slips/print-health')
    return Response.json(await readPrintHealth(), { headers: { 'cache-control': 'no-store' } })
  } catch (error) {
    console.error('print health failed:', error instanceof Error ? error.message : error)
    return Response.json({ error: 'The print state could not be read.' }, { status: 500 })
  }
}
