import { afterEach, expect, it, vi } from 'vitest'
import type { Picked } from '@/lib/couriers/proof'
import { trackedState } from '@/lib/couriers/dtdc'
import { custodyReader, protectedLabels } from '@/lib/flow/custody'
import { deskBlock } from '@/lib/flow/desk-check'
import { supabaseServer } from '@/lib/supabase/server'
import { slip } from './helpers/scan-world'

vi.mock('server-only', () => ({}))
afterEach(() => { vi.unstubAllGlobals(); vi.unstubAllEnvs() })
const first = 'X1011887500', second = 'X1011887599'
const box = slip(10567, {number:first, boxes:[{number:second}]})
const clear: Picked = {state:'unproven'}
const picked: Picked = {state:'proven',at:Date.parse('2026-12-19T12:09:11Z'),by:'pickup_completed'}
it.each(['box','reprint'] as const)('%s requires clearance on every box', async action => {
  const alert = vi.fn(async () => 'raised' as const)
  const read = vi.fn(async () => new Map<string, Picked>([[first,clear],[second,picked]]))
  expect(await deskBlock([box],action,read,alert)).toContain(second)
  expect(alert).toHaveBeenCalledWith(expect.objectContaining({orders:[10567],kind:'picked_up_while_cancelling'}))
  read.mockResolvedValueOnce(new Map([[first, clear]]))
  expect(await deskBlock([box],action,read,alert)).toContain('cannot be ruled out')
  read.mockRejectedValueOnce(new Error('timeout'))
  expect(await deskBlock([box],action,read,alert)).toContain('cannot be ruled out')
  read.mockResolvedValueOnce(new Map([[first,clear],[second,clear]]))
  expect(await deskBlock([box],action,read,alert)).toBeNull()
  expect(alert).toHaveBeenCalledTimes(3)
})
it('identifies hub intake and out-for-delivery as movement, never as label creation or delivery', () => {
  expect(['booked_at_hub','outfordelivery','intransittohub','accept','pickup_completed'].map(trackedState)).toEqual(Array(5).fill('picked_up'))
  expect(trackedState('pickup_accepted')).toBe('booked')
  expect(trackedState('return_to_branch')).toBe('returned')
})

// Explicitly opt in on a throwaway twin only. No courier traffic, even on the positive path.
it.skipIf(process.env.DISPATCH_TEST_TWIN !== 'local' || !process.env.NEXT_PUBLIC_SUPABASE_URL?.startsWith('http://127.0.0.1:'))('keeps real PostgREST movement observations after tracking goes backwards', async () => {
  vi.stubEnv('DTDC_API_KEY','fixture')
  const domain = 'fixture-only.myshopify.com', number = 'X9999912345'
  const db = supabaseServer()
  const response = (type:string) => Response.json({reference_number:number,status:type,events:[{type,event_time:picked.at}]})
  let status = 'pickup_completed'
  vi.stubGlobal('fetch', new Proxy(fetch,{apply(target,ctx,args) {
    if (String(args[0]).includes('reference_number=')) return Promise.resolve(response(status))
    if (!String(args[0]).startsWith('http://127.0.0.1:')) throw new Error('Unexpected external request')
    return Reflect.apply(target,ctx,args)
  }}))
  const read = custodyReader()
  expect((await read('DTDC',[number],new Map())).get(number)).toEqual(picked)
  expect(await protectedLabels(domain,'DTDC',[number])).toEqual(new Set([number]))
  status = 'softdata_upload'
  expect((await read('DTDC',[number],new Map())).get(number)?.state).toBe('unknown')
  const {error} = await db.from('order_flow_state').upsert({shop_domain:domain,key:'tracked:picked',value:{parcels:['10567:'+first]}})
  expect(error).toBeNull()
  expect(await protectedLabels(domain,'DTDC',[first])).toEqual(new Set([first]))
})
