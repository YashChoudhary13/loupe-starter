import { describe, expect, it } from 'vitest'
import { AGAIN_MS, aimInVideo, FinderGate, GAP_MS, isTrackingCode, pick, sightingAt, type Sighting } from '@/lib/dispatch/finder-scan'

const X1 = 'X40000731601', X2 = 'X40000731701', ORDER = 'Qimati9736'
const at = (value: string, inAim = true, off = 0): Sighting => ({ value, inAim, off })
/** Frames every 33 ms (a 30 fps camera) from `start`, each showing `sightings`; returns every code read. */
function run(gate: FinderGate, start: number, until: number, sightings: Sighting[]) {
  const read: { code: string; at: number }[] = []
  for (let t = start; t < until; t += 33) { const outcome = gate.observe(sightings, t); if (outcome.code) read.push({ code: outcome.code, at: t }) }
  return read
}

describe('the fulfilment finder takes a parcel as soon as it is steady (D191)', () => {
  it('reads a number after two sightings at least 150 ms apart, and once', () => {
    const gate = new FinderGate()
    const read = run(gate, 0, 2000, [at(X1)])
    expect(read).toEqual([{ code: X1, at: 165 }])
  })
  it('takes a different number once the last has been out of view 400 ms, then steady as before (lead, 7 Dec)', () => {
    const gate = new FinderGate()
    run(gate, 0, 500, [at(X1)]) // X1 last seen at 495
    const read = run(gate, 500, 1600, [at(X2)])
    expect(read.map(r => r.code)).toEqual([X2])
    expect(read[0].at).toBeGreaterThanOrEqual(495 + GAP_MS + 150); expect(read[0].at).toBeLessThan(495 + GAP_MS + 250)
  })
  it('two slips both in view never flip: the second is not read while the first is seen anywhere', () => {
    const gate = new FinderGate()
    run(gate, 0, 400, [at(X1)])
    expect(run(gate, 400, 6000, [at(X1, false, 1), at(X2, true, 0)])).toEqual([])
    expect(run(gate, 6000, 9000, [at(X2, true, 0), at(X1, true, 0.5)])).toEqual([])
  })
  it('a stack: when the parcel just read moves off, the one under it is read once, after the gap', () => {
    const gate = new FinderGate()
    run(gate, 0, 400, [at(X1)])
    const read = run(gate, 400, 5000, [at(X2)])
    expect(read).toEqual([{ code: X2, at: expect.any(Number) }]); expect(read[0].at).toBeGreaterThanOrEqual(400 + GAP_MS)
  })
  it('ignores the same number while it stays in view, and for 3 s after it was last seen', () => {
    const gate = new FinderGate()
    expect(run(gate, 0, 10000, [at(X1)]).length).toBe(1)
    expect(run(gate, 10000, 10000 + AGAIN_MS - 100, []).length).toBe(0)
    expect(run(gate, 10000 + AGAIN_MS - 100, 14000, [at(X1)]).length).toBe(0)
  })
  it('reads the same number again once it has been out of view for 3 s (the server answers ALREADY SENT)', () => {
    const gate = new FinderGate()
    run(gate, 0, 500, [at(X1)])
    run(gate, 500, 500 + AGAIN_MS + 50, [])
    expect(run(gate, 500 + AGAIN_MS + 50, 5000, [at(X1)]).map(r => r.code)).toEqual([X1])
  })
  it('never takes a barcode outside the aiming frame, even a tracking number', () => {
    const gate = new FinderGate()
    expect(run(gate, 0, 3000, [at(X2, false)])).toEqual([])
  })
  it('ignores the order barcode beside a tracking number, and passes it on only when it is alone in the frame', () => {
    expect(pick([at(ORDER, true, 0), at(X1, true, 0.4)])).toBe(X1)
    expect(run(new FinderGate(), 0, 1000, [at(ORDER, true, 0), at(X1, true, 0.4)]).map(r => r.code)).toEqual([X1])
    expect(pick([at(ORDER), at(X1, false)])).toBe(ORDER)
    expect(run(new FinderGate(), 0, 1000, [at(ORDER)]).map(r => r.code)).toEqual([ORDER])
  })
  it('takes the tracking number nearest the centre when two are in the frame', () => {
    expect(pick([at(X2, true, 0.6), at(X1, true, 0.1)])).toBe(X1)
  })
  it('says read while the number just read is in view, without flickering on a missed frame, and ready once it is gone', () => {
    const gate = new FinderGate()
    run(gate, 0, 400, [at(X1)])
    expect(gate.observe([at(X1, false)], 400).state).toBe('read')
    expect(gate.observe([], 433).state).toBe('read')
    expect(gate.observe([], 1100).state).toBe('ready')
  })
  it('a pause or a stalled decoder starts the steady count again', () => {
    const gate = new FinderGate()
    gate.observe([at(X1)], 0)
    expect(gate.observe([at(X1)], 200, true).state).toBe('paused')
    expect(gate.observe([at(X1)], 233).code).toBeUndefined()
    const stalled = new FinderGate()
    stalled.observe([at(X1)], 0)
    expect(stalled.observe([at(X1)], 2000).code).toBeUndefined()
    expect(stalled.observe([at(X1)], 2200).code).toBe(X1)
  })
  it('a missed frame between two sightings does not start over (a blurred frame is common)', () => {
    const gate = new FinderGate()
    gate.observe([at(X1)], 0); gate.observe([], 80)
    expect(gate.observe([at(X1)], 160).code).toBe(X1)
  })
})

describe('which barcode is the parcel\'s', () => {
  it('uses the scan\'s own rules: the order barcode and a short code are not tracking numbers', () => {
    expect(isTrackingCode(X1)).toBe(true)
    expect(isTrackingCode('D1234567890')).toBe(true)
    expect(isTrackingCode(ORDER)).toBe(false)
    expect(isTrackingCode('#QIMATI9736')).toBe(false)
    expect(isTrackingCode('X12')).toBe(false)
  })
  it('maps the aiming frame through object-cover: a portrait 1080x1920 stream in a 360x190 box', () => {
    // Scale 1/3: the box shows video rows 675 to 1245; the frame is 12% in from each side and 30% / 28% from top and bottom.
    expect(aimInVideo({ width: 360, height: 190 }, { width: 1080, height: 1920 })).toEqual({ x: 129, y: 846, width: 822, height: 240 })
    // A landscape stream in a wide box is cropped left and right instead.
    const wide = aimInVideo({ width: 800, height: 190 }, { width: 1920, height: 1080 })
    expect(wide.x).toBeGreaterThan(0); expect(wide.y).toBeGreaterThan(300)
  })
  it('a barcode is in the frame when its centre is', () => {
    const aim = { x: 100, y: 100, width: 200, height: 100 }
    expect(sightingAt(X1, { x: 150, y: 130, width: 100, height: 40 }, aim)).toMatchObject({ inAim: true, off: 0 })
    expect(sightingAt(X1, { x: 260, y: 120, width: 100, height: 40 }, aim).inAim).toBe(false)
    expect(sightingAt(X1, { x: 0, y: 0, width: 50, height: 50 }, aim).inAim).toBe(false)
  })
})
