import { readFileSync } from 'node:fs'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DTDC_PROOF } from '@/lib/couriers/proof'
import { addressKey } from '@/lib/slips/dtdc'
import { holdList } from '@/lib/flow/hold-list'
import { react } from '@/lib/flow/react'
import { decideParcel } from '@/lib/slips/club'
import { printSlips } from '@/lib/slips/print'
import { slip } from '@/lib/slips/render'
import { as, before, cancelled, onHold, print, rows, scan, X1, X2, type Lists } from './helpers/club-world'
import { gid, order, printWorld, sameAs, seedRow, T0 } from './helpers/print-world'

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
    expect(w.row(n).held_at).toBe(kind === 'released' ? T0.toISOString() : null)
    expect(w.row(n).address_key).toBe('old')
    expect(w.pagesOf(n).find(p => p.kind === kind)?.detail).toEqual({ frozen: stop.number })
    expect((await w.store.rows([own.id]))[0].firstPrinted).toBe(kind === 'released' ? null : T0.toISOString())
    expect(w.state.reported).toEqual([])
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
    const write = vi.spyOn(w.store, 'setPrinted'), progress = vi.spyOn(w.store, 'setProgress')
    const out = await printSlips('pc', null, w.deps)
    expect(write).not.toHaveBeenCalled()
    expect(progress).not.toHaveBeenCalled()
    expect(w.state.reported).toEqual([])
    expect(out.booked).toEqual({})
    expect(out.rows[0].page?.number).toBeNull()
    expect(slip(out.rows[0], own)).toContain(words)
  })
  it.each(['live', 'expired', 'blocked'])('keeps the printed claim through finalisation (%s)', async mode => {
    const w = printWorld({ open: [own] }), write = w.store.setPrinted
    const clock = vi.spyOn(Date, 'now').mockReturnValue(+T0)
    const finish = w.store.finishPrinted = vi.fn(async () => { expect(w.state.reported.length).toBe(mode === 'live' ? 1 : 0) })
    w.store.setPrinted = async (...args) => {
      expect(finish).not.toHaveBeenCalled()
      if (mode === 'expired') clock.mockReturnValue(+T0 + 300_000)
      return mode !== 'blocked' && write(...args)
    }
    try {
      await printSlips('pc', null, w.deps)
      expect(finish).toHaveBeenCalledOnce()
      expect(w.state.reported.length).toBe(mode === 'live' ? 1 : 0)
    } finally { clock.mockRestore() }
  })
  it.each(['changed', 'cancelled'])('suppresses stale X after the last batch write (%s)', async state => {
    const w = printWorld({ open: [own] })
    const record = w.store.record
    let old = ''
    w.store.record = async (...args) => {
      await record(...args)
      if (args[1] !== 'slips.printed') return
      const t = w.row(n).strip.tracking!
      old = t.number
      if (state !== 'changed') t.cancelled = [old]
      if (state !== 'cancelled') t.number = 'X1999999999'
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
  it('settles a Shopify cancellation but keeps a refund alone or partial fulfilment open', () => {
    const w = printWorld({ open: [own] })
    seedRow(w, own, stopped)
    const at = T0.toISOString()
    expect(react(w.row(n), { ...own, closed: true, cancelledAt: at, fulfillments: [] }, T0, { compareFrom: at, officeClosed: false }))
      .toEqual([{ do: 'drop', reason: 'cancelled' }, { do: 'settle', at }])
    for (const change of [{ financialStatus: 'REFUNDED' }, { fulfillmentStatus: 'PARTIALLY_FULFILLED' }]) {
      const fresh = { ...own, closed: false, cancelledAt: null, fulfillments: [], ...change }
      expect(react(w.row(n), fresh, T0, { compareFrom: T0.toISOString(), officeClosed: false }).some(a => a.do === 'settle')).toBe(false)
    }
  })
  it('settles an outside fulfilment and drops the stop from later open-order lists', () => {
    const w = printWorld({ open: [] })
    seedRow(w, own, stopped)
    const fresh = { ...own, closed: true, cancelledAt: null, fulfillmentStatus: 'FULFILLED', fulfillments: [
      { id: 'f', status: 'SUCCESS', createdAt: T0.toISOString(), tracking: [{ company: 'Other', number: 'A1234567' }] },
    ] }
    expect(react(w.row(n), fresh, T0, { compareFrom: T0.toISOString(), officeClosed: false })).toEqual([{ do: 'drop', reason: 'fulfilled' }, { do: 'settle', at: T0.toISOString() }])
    const slips = [{ orderId: own.id, orderNumber: n, mark: w.row(n).mark, strip: w.row(n).strip, heldAt: null }]
    expect(holdList('2026-12-07', [], slips, [{ order_id: own.id, order_number: n, ...stop }])).toHaveLength(1)
    expect(holdList('2026-12-08', [], slips, [])).toEqual([])
  })
  it('uses the paper decision for a held partner released apart, even on the original packing list', async () => {
    const w = printWorld({ open: [as(7319), onHold(as(7328))], decide: decideParcel }), old = new Map<number, Lists>()
    await print(w, old)
    const carrying = w.state.open.find(o => o.id === gid(7319))!
    w.state.open = [as(7328)]
    await w.store.queuePage({ orderId: gid(7328), orderNumber: 7328, kind: 'released', by: 'watcher' })
    w.advance(86_400_000)
    await print(w, old)
    expect(w.row(7328).strip.tracking?.number).toBe(X2)
    expect(old.get(7319)?.with).toEqual([{ number: 7328, status: 'HOLD' }])
    w.state.open.push(carrying)
    cancelled(w, 7328)
    w.row(7328).strip.ownerCancel = { ...stop, number: X2 }
    for (const stored of [before(w, old), rows(w)]) expect((await scan(w, X1, stored, true)).sent).toEqual([7319])
  })
  it('keeps a genuinely packed rider blocked and excludes a later separate booking or settlement', async () => {
    const w = printWorld({ open: [as(7321), as(7322)], decide: decideParcel })
    await print(w)
    const partner = w.row(7322)
    expect(partner.strip.ridesOn?.number).toBe(X1)
    partner.strip.ownerCancel = { ...stop, number: X2 }
    partner.strip.tracking = { number: '', addressKey: '', cancelled: [X2] }
    expect((await scan(w, X1, rows(w), true)).out.bookingStopped).toBe(true)
    delete partner.strip.ridesOn
    for (const tracking of [{ number: X2, addressKey: '' }, { number: '', addressKey: '', cancelled: [X2] }, undefined]) {
      partner.strip.tracking = tracking
      if (!tracking) Object.assign(partner, { settled_at: T0.toISOString() })
      expect((await scan(w, X1, rows(w), true)).sent).toEqual([7321])
    }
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
    expect(w.row(n).strip).toMatchObject({ with: [], heldWith: [], ownerCancel: stop })
    expect(w.row(n + offset).strip.parcelOf).not.toBe(n)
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
  expect(cancel).toContain("v_page.state = 'working'")
  expect(cancel).toContain("v_page.state = 'printed' and v_page.claim_token is not null")
  expect(cancel).toContain("v_page.printed_at > clock_timestamp() - interval '5 minutes'")
  expect(cancel).toContain("v_page.asked > clock_timestamp() - interval '30 minutes'")
  expect(cancel).toContain("p_resolved is not true then return 'reference:'")
  expect(sql).toContain("'cancel.reference_resolved'")
  expect(sql).toContain("'reference', booking_ref), p_by, v_at")
  expect(cancel).toContain("return 'printing:'")
})
it('protects attempted failures and the whole claimed parcel after edits', () => {
  const table = sql.split('create table public.dispatch_send_attempts')[1].split(');')[0]
  expect(table).toContain('request_id uuid primary key')
  expect(table).not.toMatch(/references|cascade/i)
  expect(sql).toContain('values (p_request, p_shop, p_order_id, p_members, p_number)')
  expect(sql).toContain('order_id = any(v_ids) or number = p_number or members && v_ids')
  expect(sql).toContain("d.push_started_at < p_now - interval '120 seconds'")
  expect(sql).toContain("on conflict (request_id) do nothing")
  expect(sql).toContain("v_attempt.started_at > clock_timestamp() - interval '10 minutes'")
  expect(sql).toContain("if v_verify <> '{}' then return 'verify:'")
  expect(sql).toContain("where shop_domain = p_shop and request_id = p_request and outcome is null")
  expect(sql).toContain("coalesce(request_id, id) = any(v_checked) and status = 'pushing'")
  expect(sql).toMatch(/order_id = any\(p_members\)[^;]*order by order_id for update[^;]*ownerCancel/)
})
it('rechecks the Shopify membership after ordered locks, before any reconciliation', () => {
  const check = sql.slice(sql.indexOf('create function public.flow_owner_unit'), sql.indexOf('insert into public.dispatch_send_attempts'))
  expect(check).toContain("jsonb_array_elements(c.strip->'with')")
  expect(check).toContain("jsonb_array_elements_text(c.strip->'heldWith')")
  expect(check).toContain("strip->'ridesOn'->>'number' = p_number")
  expect(check).toContain("strip->'ridesOn'->>'order' = c.order_number::text")
  expect(check).toMatch(/p_members \? order_id\s+order by order_id for update;[\s\S]*from public.flow_owner_unit[\s\S]*v_unit is distinct from p_members/)
})
it('audits just the attempts closed by this cancellation in the same transaction', () => {
  expect(sql).toMatch(/'number_cancel', v_cancel, 'cancel.attempts_reconciled'[^;]*jsonb_object_agg\(request_id, outcome\)[^;]*where request_id = any\(v_checked\)/)
})
it('looks for missing alerts on the original IST day independently of courier state', () => {
  const recover = sql.split('create function public.flow_missing_owner_alerts')[1].split('$$;')[0]
  expect(recover).toContain("h.day = (c.created_at at time zone 'Asia/Kolkata')::date")
  expect(recover).toContain("::time >= time '16:31'")
  expect(recover).toContain('or c.owner_pickup')
  expect(sql).toContain("unnest(c.members)")
  expect(sql).toContain("value->'parcels' ? (n::text || ':' || c.number)")
  expect(sql).toContain("new.event in ('cancel.kept','cancel.picked_up','cancel.left')")
  expect(recover).toContain('s.settled_at is null')
  expect(recover).toContain("a.key = 'owner_cancel_late:' || c.number")
  expect(recover).not.toContain('c.state')
})

it('records the roster and retires the retry in the statements that own the transitions', () => {
  expect(sql).toMatch(/'number_cancel', v_cancel, 'cancel.requested'[^;]*'members',v_members[^;]*p_by, v_at/)
  expect(sql).toMatch(/with retired as \([^;]*next_try_at = null, resolved_at = clock_timestamp\(\)[^;]*insert into public.events[^;]*'flow.alert_resolved'[^;]*from retired/)
})
it('checks a current ride before consulting history, then requires a listing if the ride disappeared', () => {
  const claim = sql.split('create function public.flow_claim_tracking')[1].split('$$;')[0]
  expect(claim).toMatch(/case when m.strip->>'ridesOn' is not null then[^;]*is distinct from v_source::text[^;]*is distinct from p_number\s+else public.flow_own_booking[^;]*c.strip->'with'/)
})

it('serializes late alerts and settlement, checking all members after the same lock', () => {
  for (const name of ['flow_owner_alert', 'flow_owner_settled']) {
    const body = sql.split(`create function public.${name}()`)[1].split('$$;')[0]
    expect(body).toContain("pg_advisory_xact_lock(hashtextextended(new.shop_domain || ':owner:' || v_number, 0))")
    expect(body).toMatch(/pg_advisory_xact_lock[^;]*;[^;]*from public.slip_prints[^;]*strip->'ownerCancel'->>'number' = v_number and settled_at is null/)
  }
  expect(sql).toContain('before insert on public.flow_alerts')
  expect(sql).toContain('after update of settled_at on public.slip_prints')
})

it('uses one booking check on both sides of the evidence lock, with the DTDC proof vocabulary', () => {
  const evidence = sql.split('create function public.flow_recorded_pickup')[1].split('$$;')[0]
  expect(evidence).toContain("value->'numbers'->c.number")
  expect(evidence).toContain("booked_number = c.number")
  expect(evidence).toContain("detail->>'number' = c.number")
  expect(evidence).toContain("'early_proof'")
  expect(evidence).toContain("::timestamptz >= booked")
  expect(evidence.match(/proof,by\}' in \(([^)]+)\)/)?.[1].replaceAll("'", '').split(',').sort()).toEqual([...DTDC_PROOF].sort())
  expect(sql.match(/public\.flow_recorded_pickup\(c\)/g)).toHaveLength(2)
  expect(sql).toContain("new.key in ('tracked:picked','auto:last')")
})
