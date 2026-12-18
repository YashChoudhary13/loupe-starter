import { readFileSync } from 'node:fs'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { addressKey } from '@/lib/slips/dtdc'
import { holdList } from '@/lib/flow/hold-list'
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
  it.each(['reversed', 'changed', 'cancelled'])('suppresses stale X after the last batch write (%s)', async state => {
    const w = printWorld({ open: [own] })
    const record = w.store.record
    let old = ''
    w.store.record = async (...args) => {
      await record(...args)
      if (args[1] !== 'slips.printed') return
      const t = w.row(n).strip.tracking!
      old = t.number
      if (state !== 'changed') t.cancelled = [old]
      if (state !== 'cancelled') t.number = state === 'reversed' ? '' : 'X1999999999'
    }
    const out = await printSlips('pc', null, w.deps)
    expect(old).toMatch(/^X/)
    expect(out.booked).toEqual({})
    expect(out.rows[0].page?.number).toBeNull()
    const html = slip(out.rows[0], own)
    expect(html).not.toContain(old)
    expect(html).not.toContain('X1999999999')
    expect(html).toContain('Do not send with this slip.')
  })
  it.each(['box', 'resend'] as const)('persists actual %s contents without a historical held partner', async kind => {
    const o = order(n, { fulfillmentStatus: kind === 'box' ? 'IN_PROGRESS' : 'FULFILLED' })
    const w = printWorld(kind === 'box' ? { open: [o] } : { open: [], other: [o] })
    seedRow(w, o, { carrier: 'DTDC', tracking: { number: stop.number, addressKey: addressKey(o), ref: o.name }, with: [{ number: n + 1, status: 'HOLD' }] })
    const saved = vi.spyOn(w.store, 'book')
    await w.store.queuePage({ orderId: o.id, orderNumber: n, kind, detail: { courier: 'DTDC' }, by: 'desk' })
    await printSlips('pc', null, w.deps)
    expect(saved).toHaveBeenCalledWith(expect.objectContaining({ packed: [n] }))
    expect(w.dtdc!.calls.book[0].packed?.map(o => o.id)).toEqual([own.id])
  })
  it('settles an outside fulfilment and drops the stop from later open-order lists', () => {
    const w = printWorld({ open: [] })
    seedRow(w, own, stopped)
    const fresh = { ...own, closed: true, cancelledAt: null, fulfillmentStatus: 'FULFILLED', fulfillments: [
      { id: 'f', status: 'SUCCESS', createdAt: T0.toISOString(), tracking: [{ company: 'Other', number: 'A1234567' }] },
    ] }
    expect(react(w.row(n), fresh, T0, { compareFrom: T0.toISOString(), officeClosed: false })).toEqual([{ do: 'settle', at: T0.toISOString() }])
    const slips = [{ orderId: own.id, orderNumber: n, mark: w.row(n).mark, strip: w.row(n).strip, heldAt: null }]
    expect(holdList('2026-12-07', [], slips, [{ order_id: own.id, ...stop }])).toHaveLength(1)
    expect(holdList('2026-12-08', [], slips, [])).toEqual([])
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

// Offline contract checks only. Exercise row locks and visibility in independent sessions on the copy.
const sql = readFileSync('supabase/migrations/20261218090000_owner_cancel.sql', 'utf8')
it('leaves the transaction to db-push and constrains the same note alphabet and length', () => {
  expect(sql).not.toMatch(/^\s*(begin|commit)\s*;/im)
  expect(sql).toContain("set local lock_timeout = '2s'")
  expect(sql).toContain("~ '^[A-Za-z ''.,-]{1,40}$'")
})
it('checks working claims and unresolved references before clearing a live booking', () => {
  const cancel = sql.slice(sql.indexOf('create function public.flow_request_cancel'), sql.indexOf('insert into public.number_cancels'))
  expect(cancel).toContain('order by id for update')
  expect(cancel).toContain("v_page.state = 'working' or (v_page.booking_ref is not null and v_page.booked_number is null)")
  expect(cancel).toContain("return 'printing'")
})
it('protects attempted failures and the whole claimed parcel after edits', () => {
  expect(sql).toContain("d.status = 'failed' and d.push_started_at is not null")
  expect(sql).toContain('d.order_id = p_order_id or p_order_id = any(d.claimed_members) or coalesce(d.claimed_number, p.tracking_number) = p_number')
  expect(sql).toContain('claimed_number = p_number, claimed_members = p_members')
  expect(sql).toMatch(/order_id = any\(p_members\)[^;]*order by order_id for update[^;]*ownerCancel/)
})
it('looks for missing alerts on the original IST day independently of courier state', () => {
  const recover = sql.split('create function public.flow_missing_owner_alerts')[1].split('$$;')[0]
  expect(recover).toContain("h.day = (c.created_at at time zone 'Asia/Kolkata')::date")
  expect(recover).toContain("::time >= time '16:31'")
  expect(recover).toContain('h.made_at <= c.created_at')
  expect(recover).toContain("a.key = 'owner_cancel_late:' || c.number")
  expect(recover).not.toContain('c.state')
})
