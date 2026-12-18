import { readFileSync } from 'node:fs'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { react } from '@/lib/flow/react'
import { decideParcel } from '@/lib/slips/club'
import { printSlips } from '@/lib/slips/print'
import { slip } from '@/lib/slips/render'
import { order, printWorld, sameAs, seedRow, T0 } from './helpers/print-world'

const stop = { number: 'X1000010377', note: 'own pickup' }
const stopped = { carrier: 'DTDC' as const, tracking: { number: '', ref: 'Qimati10377', addressKey: 'old', cancelled: [stop.number] }, ownerCancel: stop }
const n = 10377, own = order(n)
const words = 'DTDC booking cancelled (own pickup). Do not book.'
beforeEach(() => { vi.stubEnv('OWNER_CANCEL', 'on') })
afterEach(() => { vi.unstubAllEnvs() })

describe('D222 print queue', () => {
  it.each(['address', 'released'] as const)('prints the watcher’s %s page separately, including on the office PC', async kind => {
    const w = printWorld({ open: [own], decide: decideParcel, delhivery: {} })
    seedRow(w, own, stopped, T0.toISOString(), kind === 'released' ? 'HOLD' : 'PACK', { address_key: 'old' })
    const actions = react(w.row(n), { ...own, closed: false, cancelledAt: null, fulfillments: [] }, T0,
      { compareFrom: T0.toISOString(), officeClosed: false, autoFulfil: true })
    expect(actions).toContainEqual({ do: 'queue', kind })
    for (const action of actions) if (action.do === 'queue') await w.store.queuePage({ orderId: own.id, orderNumber: n, kind: action.kind, by: 'watch' })
    vi.stubEnv('RELEASE_STRIP', 'on')
    const out = await printSlips('pc', null, { ...w.deps, autoBufferMin: 1 })
    expect(out.rows).toHaveLength(1)
    expect(slip(out.rows[0], own)).toContain(words)
    expect(w.row(n).held_at).toBeNull()
    expect(w.dtdc!.calls.book).toEqual([])
    expect(w.delhivery!.calls.book).toEqual([])
  })
  it('replaces an accepted X with the instruction if the owner stops it while the batch finishes', async () => {
    const w = printWorld({ open: [own] })
    const settle = w.store.settle
    w.store.settle = async (...args) => {
      const result = await settle(...args)
      const strip = w.row(n).strip, number = strip.tracking!.number
      strip.ownerCancel = { ...stop, number }
      strip.tracking = { ...strip.tracking!, number: '', cancelled: [number] }
      return result
    }
    const out = await printSlips('pc', null, w.deps)
    expect(out.booked).toEqual({})
    expect(out.rows[0].page?.number).toBeNull()
    expect(slip(out.rows[0], own)).toContain(words)
  })
  it('intercepts an interrupted booking before redo and ignores an automatic courier page', async () => {
    const w = printWorld({ open: [own], decide: decideParcel })
    w.state.crashOnPrint = true
    await expect(printSlips('pc', null, w.deps)).rejects.toThrow('server stopped')
    const booked = w.row(n).strip.tracking!.number
    expect(w.pagesOf(n)[0].booked_number).toBe(booked)
    w.state.crashOnPrint = false
    w.row(n).strip = { ...w.row(n).strip, ownerCancel: { ...stop, number: booked }, tracking: { ...stopped.tracking, cancelled: [booked] } }
    w.advance(6 * 60_000)
    await w.store.queuePage({ orderId: own.id, orderNumber: n, kind: 'courier', detail: { courier: 'DTDC' }, by: 'watch' })
    const out = await printSlips('pc', null, w.deps)
    expect(out.rows.length).toBeGreaterThan(0)
    for (const row of out.rows) expect(slip(row, own)).toContain(words)
    expect(out.booked).toEqual({})
    expect(w.dtdc!.calls.book).toHaveLength(1)
    expect(w.dtdc!.calls.find).toEqual([])
  })
  it.each([1, -1])('keeps the stopped slip out of either side of a later club (%i)', async offset => {
    const next = sameAs(n, n + offset)
    const w = printWorld({ open: [own, next], decide: decideParcel })
    seedRow(w, own, stopped)
    const out = await printSlips('pc', null, w.deps)
    expect(out.rows).toMatchObject([{ order_id: next.id, mark: 'PACK', strip: { with: [], heldWith: [] } }])
    expect(w.dtdc!.calls.book[0].packed?.map(o => o.id)).toEqual([next.id])
    expect(w.row(n).strip.ridesOn).toBeUndefined()
    expect(w.row(n).strip.tracking?.number).toBe('')
    expect(w.row(n + offset).strip.ridesOn).toBeUndefined()
  })
  it('prints no tracking label even if the row has another number, and ignores the instruction when off', async () => {
    const w = printWorld({ open: [own] })
    seedRow(w, own, { ...stopped, tracking: { ...stopped.tracking, number: 'X1000010378' } })
    expect(slip(w.row(n), own)).toContain(words)
    expect(slip(w.row(n), own)).not.toContain('X1000010378')
    vi.stubEnv('OWNER_CANCEL', undefined)
    expect(slip(w.row(n), own)).not.toContain(words)
    expect(slip(w.row(n), own)).toContain('X1000010378')
  })
})

it('leaves the transaction to db-push and constrains the same note alphabet and length', () => {
  const sql = readFileSync('supabase/migrations/20261218090000_owner_cancel.sql', 'utf8')
  expect(sql).not.toMatch(/^\s*(begin|commit)\s*;/im)
  expect(sql).toContain("set local lock_timeout = '2s'")
  expect(sql).toContain("~ '^[A-Za-z ''.,-]{1,40}$'")
})
