import { describe, expect, it } from 'vitest'
import { istDay, windowDay } from '@/lib/flow/day'

// IST = UTC + 5:30. The window (R0, R8.3): placed 16:31 one day to 16:30 the next belongs to the second day.
describe('window day', () => {
  it('keeps an order placed up to 16:30:59 IST on its own day', () => {
    expect(windowDay('2026-12-07T11:00:00Z')).toBe('2026-12-07') // 16:30:00 IST
    expect(windowDay('2026-12-07T11:00:59Z')).toBe('2026-12-07') // 16:30:59 IST
    expect(windowDay('2026-12-06T18:30:00Z')).toBe('2026-12-07') // midnight IST
  })
  it('moves an order placed from 16:31 IST to the next day', () => {
    expect(windowDay('2026-12-07T11:01:00Z')).toBe('2026-12-08') // 16:31 IST
    expect(windowDay('2026-12-07T18:29:00Z')).toBe('2026-12-08') // 23:59 IST
  })
  it('crosses a month and a year end', () => {
    expect(windowDay('2026-11-30T12:00:00Z')).toBe('2026-12-01')
    expect(windowDay('2026-12-31T12:00:00Z')).toBe('2027-01-01')
  })
  it('reads the IST calendar day', () => {
    expect(istDay(new Date('2026-12-07T18:29:59Z'))).toBe('2026-12-07')
    expect(istDay(new Date('2026-12-07T18:30:00Z'))).toBe('2026-12-08')
  })
})
