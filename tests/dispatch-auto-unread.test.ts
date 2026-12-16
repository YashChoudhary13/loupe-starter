import { describe, expect, it } from 'vitest'
import { autoFulfil, STATE_KEY } from '@/lib/dispatch/auto'
import { ms, NOW, OWNER, page, PICKED, PRINTED, setup, WAITING } from './helpers/auto-world'
import { shopOrder, slip } from './helpers/scan-world'
import { X, X2 } from './helpers/scan-case'

// D217: the "could not be read" alerts of numbers a courier does not answer while it answers others, and boxes never read
// (moved from dispatch-auto.test.ts, under 500 lines).
describe('numbers the courier does not answer', () => {
  it('a number its courier never answers on 3 runs in a row, while it answers others: one "could not be read" alert that run; each number named once a day', async () => {
    const s = setup({ orders: [1, 2, 3].map(n => shopOrder(n)), slips: [slip(1, { number: X }), slip(2, { number: X2 }), slip(3, { number: 'X1000000003' })], trails: { [X]: WAITING, [X2]: WAITING } })
    for (const run of [0, 1]) expect(await autoFulfil(new Date(NOW.getTime() + run * 600_000), s.deps)).toMatchObject({ alerts: { raised: 0 } })
    expect(s.last()['X1000000003']).toMatchObject({ decision: 'unread', unread: 2 })
    expect(await autoFulfil(new Date(NOW.getTime() + 1_200_000), s.deps)).toMatchObject({ alerts: { raised: 1 } }) // 17:50
    const told = (hhmm: string, number: string, order: number) => ({ kind: 'left_without_scan', key: `left_without_scan:auto:unread:DTDC:2026-12-07:${hhmm}`, orders: [order], headline: `DTDC's tracking of ${number} could not be read on 3 runs in a row.`,
      lines: ['Its parcel is not fulfilled from the courier\'s scan while this lasts.', OWNER] })
    expect([...s.raised.values()]).toEqual([told('1750', 'X1000000003', 3)])
    expect(await autoFulfil(new Date(NOW.getTime() + 1_800_000), s.deps)).toMatchObject({ alerts: { raised: 0 } }) // still stuck, named already today
    // Later the same day X2 stops answering too: told on its own third run, alone.
    const read = s.deps.trails.DTDC!
    s.deps.trails.DTDC = async numbers => new Map([...await read(numbers)].filter(([number]) => number !== X2))
    for (const run of [4, 5, 6]) await autoFulfil(new Date(NOW.getTime() + run * 600_000), s.deps)
    expect([...s.raised.values()]).toEqual([told('1750', 'X1000000003', 3), told('1830', X2, 2)])
  })
  it('re-check 6: a partial DTDC outage (25 numbers stuck while it answers others) is one alert that run, naming the first 10 and how many more', async () => {
    const ns = Array.from({ length: 26 }, (_, i) => i + 1), number = (n: number) => `X${1_000_000_500 + n}`
    const s = setup({ orders: ns.map(n => shopOrder(n)), slips: ns.map(n => slip(n, { number: number(n) })), trails: { [number(1)]: WAITING }, pages: ns.map(n => page(n, new Date(ms(PRINTED) + n * 60_000).toISOString(), 'b1', number(n))) })
    for (const run of [0, 1, 2]) await autoFulfil(new Date(NOW.getTime() + run * 600_000), s.deps)
    expect(s.alertCalls).toHaveLength(1)
    expect(s.alertCalls[0]).toEqual({ kind: 'left_without_scan', key: 'left_without_scan:auto:unread:DTDC:2026-12-07:1750', orders: ns.slice(1, 11), headline: 'DTDC\'s tracking of 25 numbers could not be read on 3 runs in a row.',
      lines: [`${ns.slice(1, 11).map(number).join(', ')} … and 15 more.`, 'Their parcels are not fulfilled from the courier\'s scan while this lasts.', OWNER] })
    await autoFulfil(new Date(NOW.getTime() + 1_800_000), s.deps)
    expect(s.alertCalls[1].lines?.[0]).not.toMatch(new RegExp(ns.slice(1, 11).map(number).join('|'))) // the first ten are not named again that day
  })
  it('the partner\'s round 5: a box never read at all beside a proven main gets the 4-hour alert too', async () => {
    const s = setup({ orders: [shopOrder(1)], slips: [slip(1, { number: X, boxes: [{ number: X2 }] })], trails: { [X]: PICKED } }) // X2: never an answer
    expect(await autoFulfil(new Date('2026-12-07T15:30:00Z'), s.deps)).toMatchObject({ waiting: 1, alerts: { raised: 0 } }) // 21:00, 3 h 36 after
    expect(s.last()[X]).toMatchObject({ decision: 'wait', boxes: [X2] })
    expect(await autoFulfil(new Date('2026-12-08T03:20:00Z'), s.deps)).toMatchObject({ alerts: { raised: 1 } }) // 08:50
    expect([...s.raised.values()][0]).toMatchObject({ key: `left_without_scan:auto:1:${X}:box_waits`, headline: 'One box of Qimati1 is with DTDC, the other is not.', lines: [`${X2}: no scan; ${X}: scanned at 7 Dec, 05:24 pm.`, 'Nothing is fulfilled.', OWNER] })
  })
  it('re-check 7: the numbers past the 10th are named in the next run\'s alert, so every stuck number is named once', async () => {
    const ns = Array.from({ length: 26 }, (_, i) => i + 1), number = (n: number) => `X${1_000_000_500 + n}`
    const s = setup({ orders: ns.map(n => shopOrder(n)), slips: ns.map(n => slip(n, { number: number(n) })), trails: { [number(1)]: WAITING }, pages: ns.map(n => page(n, new Date(ms(PRINTED) + n * 60_000).toISOString(), 'b1', number(n))) })
    for (const run of [0, 1, 2, 3, 4, 5]) await autoFulfil(new Date(NOW.getTime() + run * 600_000), s.deps)
    const named = s.alertCalls.map(alert => alert.lines?.[0] ?? '')
    expect(s.alertCalls.map(alert => [alert.key, alert.headline])).toEqual([
      ['left_without_scan:auto:unread:DTDC:2026-12-07:1750', 'DTDC\'s tracking of 25 numbers could not be read on 3 runs in a row.'],
      ['left_without_scan:auto:unread:DTDC:2026-12-07:1800', 'DTDC\'s tracking of 15 numbers could not be read on 3 runs in a row.'],
      ['left_without_scan:auto:unread:DTDC:2026-12-07:1810', 'DTDC\'s tracking of 5 numbers could not be read on 3 runs in a row.'],
    ])
    expect(named).toEqual([`${ns.slice(1, 11).map(number).join(', ')} … and 15 more.`, `${ns.slice(11, 21).map(number).join(', ')} … and 5 more.`, `${ns.slice(21).map(number).join(', ')}.`])
    expect(s.alertCalls.map(alert => alert.orders)).toEqual([ns.slice(1, 11), ns.slice(11, 21), ns.slice(21)]) // each parcel told with its name
  })
  it('re-check 7: a second run in the same minute gets the same alert key and marks nothing as told; the next run names its numbers', async () => {
    const s = setup({ orders: [1, 2, 3].map(n => shopOrder(n)), slips: [slip(1, { number: X }), slip(2, { number: X2 }), slip(3, { number: 'X1000000003' })], trails: { [X]: WAITING } })
    for (const run of [0, 1]) await autoFulfil(new Date(NOW.getTime() + run * 600_000), s.deps)
    const at = new Date(NOW.getTime() + 1_200_000) // 17:50: X2 and X3 reach their third unread run
    const alert = s.deps.alert
    s.deps.alert = async input => (input.key.includes(':unread:') ? 'already' : alert(input)) // a manual run raised this minute's key first
    await autoFulfil(at, s.deps)
    expect(s.last()).toBeDefined(); expect((await s.deps.state(STATE_KEY) as { unreadTold?: unknown }).unreadTold).toBeUndefined()
    s.deps.alert = alert
    await autoFulfil(new Date(NOW.getTime() + 1_800_000), s.deps) // 18:00
    expect([...s.raised.values()].map(sent => [sent.key, sent.lines?.[0]])).toEqual([['left_without_scan:auto:unread:DTDC:2026-12-07:1800', `${X2}, X1000000003.`]])
  })
  it('the partner\'s round 6, item 8: an extra box never answered beside an unproven main is told after 3 runs, by its own number', async () => {
    const s = setup({ orders: [shopOrder(1)], slips: [slip(1, { number: X, boxes: [{ number: X2 }] })], trails: { [X]: WAITING } }) // X2: never an answer
    for (const run of [0, 1]) expect(await autoFulfil(new Date(NOW.getTime() + run * 600_000), s.deps)).toMatchObject({ waiting: 1, alerts: { raised: 0 } })
    expect(s.last()[X]).toMatchObject({ decision: 'wait', unreadBoxes: { [X2]: 2 } })
    expect(await autoFulfil(new Date(NOW.getTime() + 1_200_000), s.deps)).toMatchObject({ alerts: { raised: 1 } })
    expect([...s.raised.values()]).toEqual([{ kind: 'left_without_scan', key: 'left_without_scan:auto:unread:DTDC:2026-12-07:1750', orders: [1], headline: `DTDC's tracking of ${X2} could not be read on 3 runs in a row.`,
      lines: ['Its parcel is not fulfilled from the courier\'s scan while this lasts.', OWNER] }])
  })
  it('the reverse: the main never answered beside a proven box: the unread alert for the main, and the box warning 4 hours after the box\'s scan', async () => {
    const s = setup({ orders: [shopOrder(1)], slips: [slip(1, { number: X, boxes: [{ number: X2 }] })], trails: { [X2]: PICKED } }) // X: never an answer
    for (const run of [0, 1, 2]) await autoFulfil(new Date(NOW.getTime() + run * 600_000), s.deps) // 17:30 to 17:50
    expect([...s.raised.keys()]).toEqual(['left_without_scan:auto:unread:DTDC:2026-12-07:1750'])
    expect(s.last()[X]).toMatchObject({ decision: 'unread', boxes: [X] })
    await autoFulfil(new Date('2026-12-08T03:20:00Z'), s.deps) // 08:50
    expect([...s.raised.values()].find(alert => alert.key.endsWith(':box_waits'))).toEqual({ kind: 'left_without_scan', key: `left_without_scan:auto:1:${X}:box_waits`, orders: [1], headline: 'One box of Qimati1 is with DTDC, the other is not.',
      lines: [`${X}: no scan; ${X2}: scanned at 7 Dec, 05:24 pm.`, 'Nothing is fulfilled.', OWNER] })
  })
})
