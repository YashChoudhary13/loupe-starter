import { bad, failure, JOB_HEADERS as headers, readBody } from '@/lib/agent-jobs/http'
import { isCronAuthorized } from '@/lib/cron/auth'
import { serverEnv } from '@/lib/env'
import { parcelReader } from '@/lib/saathi/parcel'
import { PRODUCT_CODE, rawPhoto } from '@/lib/saathi/raw-photo'

/**
 * D244: the one door Qimati Saathi (the WhatsApp inbox, same server) has into Loupe. It reads messages of strangers, so it gets
 * no courier key, no storage key and not AGENT_SECRET: a secret of its own that opens two reads and nothing else.
 *   {action:'parcel', number, courier}   -> {parcel: {state, lastAt, deliveredAt, place, expected, ...} | null, why?}
 *   {action:'raw_photo', code, index?}   -> image/jpeg under 5 MB, `X-Photos` = how many there are; 404 when there is none
 */
export const dynamic = 'force-dynamic'
export const runtime = 'nodejs'
export const maxDuration = 60

let reader: ReturnType<typeof parcelReader> | undefined

function allowed(request: Request): boolean {
  try { return isCronAuthorized(request, serverEnv.saathiSecret) } catch { return false }
}

export async function POST(request: Request) {
  if (!allowed(request)) return new Response(null, { status: 401, headers })
  try {
    const body = await readBody(request, 512)
    if (body.action === 'parcel') {
      if (typeof body.number !== 'string' || !/^[A-Za-z0-9 ]{6,24}$/.test(body.number)) return bad('Send a tracking number.')
      reader ??= parcelReader({ dtdcKey: serverEnv.dtdc.apiKey, delhiveryKey: serverEnv.delhiveryApiKey })
      return Response.json({ ok: true, ...(await reader(body.number, typeof body.courier === 'string' ? body.courier.slice(0, 60) : '')) }, { headers })
    }
    if (body.action === 'raw_photo') {
      const index = body.index ?? 0
      if (typeof body.code !== 'string' || !PRODUCT_CODE.test(body.code)) return bad('Send one full product code, for example RS284.')
      if (typeof index !== 'number' || !Number.isInteger(index) || index < 0 || index > 9) return bad('index is 0 to 9.')
      const photo = await rawPhoto(body.code, index)
      if (!photo) return bad('No raw photograph.', 404)
      return new Response(new Uint8Array(photo.bytes), { headers: { ...headers, 'Content-Type': 'image/jpeg', 'Content-Length': String(photo.bytes.length), 'X-Photos': String(photo.count) } })
    }
    return bad('Unknown action. Use parcel or raw_photo.')
  } catch (error) {
    return failure(error)
  }
}
