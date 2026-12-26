import { serverEnv } from '@/lib/env'
import { createCronPostHandler } from '@/lib/cron/handler'
import { relayConfigured } from '@/lib/print-relay/client'

export const runtime = 'nodejs'
export const maxDuration = 300

// D239, every minute: AUTO_PRINT_VIA=agent, new slips go to the office PC's print agent as PDFs; `chrome`, the relay only
// hears that the Chrome window prints, and what the agent still holds is taken back.
const handlePost = createCronPostHandler({
  expectedSecret: () => serverEnv.cronSecret,
  run: async () => {
    if (!relayConfigured()) return { skipped: 'no print relay set' }
    const [{ runAgentPrint }, { liveAgentDeps }] = await Promise.all([import('@/lib/slips/agent-print'), import('@/lib/slips/agent-live')])
    return runAgentPrint(liveAgentDeps())
  },
})

export async function POST(request: Request): Promise<Response> {
  return handlePost(request)
}
