import { expect, it } from 'vitest'
import { autoFulfil } from '@/lib/dispatch/auto'
import { planPush } from '@/lib/dispatch/plan'
import { handPlan } from '@/lib/dispatch/push'
import { scanParcel } from '@/lib/dispatch/scan'
import { slipLines } from '@/lib/flow/numbers'
import { readDispatchOrder, readDispatchOrders } from '@/lib/shopify/dispatch-orders'
import { NOW, PICKED, setup } from './helpers/auto-world'
import { by, X } from './helpers/scan-case'
import { gid, slip, world } from './helpers/scan-world'
import { wholesale } from './helpers/wholesale'

const fulfil = { kind: 'fulfil', fulfillmentOrderIds: ['fo1'] }

it('reads 130 lines with 110 remaining, plans fulfil and checks edits beyond line 100 on the Hand list', async () => {
  const { client, lines, graphql } = wholesale()
  const order = await readDispatchOrder(client, '1')
  expect(order.linesComplete).toBe(true)
  expect(order.lines).toEqual(lines.map(line => ({ ...line, imageUrl: null })))
  expect(order.fulfillmentOrdersComplete).toBe(true)
  expect(order.fulfillmentOrders).toMatchObject([{ complete: true, remaining: 110 }])
  expect(graphql).toHaveBeenCalledTimes(3)
  expect(planPush(order, 'DTDC', X)).toEqual(fulfil)
  const printed = slipLines({ lines: order.lines! })
  expect(handPlan(order, 'DTDC', X, { takenOut: null, edited: false, lines: printed })).toEqual(fulfil)
  expect(handPlan(order, 'DTDC', X, { takenOut: null, edited: false, lines: printed.slice(0, -1) })).toMatchObject({ kind: 'refuse', reason: expect.stringContaining('edited') })
})

it('fulfils the wholesale order on a scan', async () => {
  const order = await readDispatchOrder(wholesale().client, '1')
  const w = world([order], [slip(1, { number: X })])
  expect(await scanParcel(X, by, w.deps)).toMatchObject({ title: 'Fulfilled', fulfilled: 1 })
  expect(w.fulfil).toHaveBeenCalledWith({ fulfillmentOrderIds: ['fo1'], company: 'DTDC', number: X })
})

it('fulfils the same size order through the courier job', async () => {
  const order = await readDispatchOrder(wholesale().client, '1')
  const s = setup({ orders: [order], slips: [slip(1, { number: X })], trails: { [X]: PICKED } })
  expect(await autoFulfil(NOW, s.deps)).toMatchObject({ fulfilled: 1 })
  expect(s.w.fulfil).toHaveBeenCalledTimes(1)
})

it('completes the cut connections for the last check too', async () => {
  const orders = await readDispatchOrders(wholesale().client, ['1'])
  expect(orders.get(gid(1))).toMatchObject({ linesComplete: true, fulfillmentOrders: [{ complete: true, remaining: 110 }] })
})

it('follows each cursor independently past 250, without counting the original 100 twice', async () => {
  const { client, graphql } = wholesale(510)
  const order = await readDispatchOrder(client, '1')
  expect(order.lines).toHaveLength(510)
  expect(order.fulfillmentOrders[0].remaining).toBe(490)
  for (const id of [gid(1), 'fo1']) {
    const pages = graphql.mock.calls.slice(1).filter(([, vars]) => vars.id === id)
    expect(pages.map(([, vars]) => vars.after)).toEqual([null, '250', '500'])
    for (const [query] of pages) expect(query).toContain('lineItems(first: 250, after: $after)')
  }
})

it('rejects the read when the second request times out', async () => {
  const { client, graphql, raw } = wholesale()
  graphql.mockResolvedValueOnce({ order: raw }).mockRejectedValueOnce(new Error('timeout'))
  await expect(readDispatchOrder(client, '1')).rejects.toThrow('timeout')
})

it('sends nothing if a later fulfilment page fails after the order lines succeeded', async () => {
  const { client, graphql } = wholesale(260)
  const answer = graphql.getMockImplementation()!
  graphql.mockImplementation(async (query, vars) => {
    if (vars.id === 'fo1' && vars.after === '250') throw new Error('timeout')
    return answer(query, vars)
  })
  const w = world([], [slip(1, { number: X })])
  w.deps.readOrder = id => readDispatchOrder(client, id)
  await expect(scanParcel(X, by, w.deps)).rejects.toThrow('timeout')
  expect(w.fulfil).not.toHaveBeenCalled()
  expect(w.parcels).toHaveLength(0)
})

it.each(['order', 'fulfilment order'])('stops after 20 extra pages on the %s and refuses', async which => {
  const { client, graphql, raw } = wholesale(5001)
  if (which === 'order') raw.fulfillmentOrders.nodes[0].lineItems.pageInfo.hasNextPage = false
  else raw.lineItems.pageInfo.hasNextPage = false
  const order = await readDispatchOrder(client, '1')
  expect(graphql).toHaveBeenCalledTimes(21)
  expect(planPush(order, 'DTDC', X)).toMatchObject({ kind: 'refuse', reason: expect.stringContaining('too large') })
})

it('keeps the original one request for 60 lines', async () => {
  const { client, graphql } = wholesale(60)
  const order = await readDispatchOrder(client, '1')
  expect(order.lines).toHaveLength(60)
  expect(graphql).toHaveBeenCalledTimes(1)
  expect(graphql.mock.calls[0][1]).toEqual({ id: gid(1) })
  expect(graphql.mock.calls[0][0]).not.toContain('endCursor')
})
