import { describe, expect, it } from 'vitest'
import { checkNumber, HAND_RULES, wrongNumber } from '@/lib/dispatch/hand-number'
import type { HandCourier } from '@/lib/flow/summary'

// Invented numbers only.
const ALL = Object.keys(HAND_RULES) as HandCourier[]

describe('a number typed on the hand list (R6.4)', () => {
  it('knows each courier\'s number when it sees one', () => {
    const seen: [HandCourier, string, string][] = [
      ['D tracking', 'd123 456 7890', 'Looks like a DTDC D number.'], ['Tirupati', '123456789012', 'Looks like a Tirupati number.'], ['India Post', 'er123456789in', 'Looks like an India Post number.'],
      ['Roll sticker', 'X1234567890', 'Looks like a DTDC number.'], ['Delhivery', '12345678901234', 'Looks like a Delhivery number.'], ['DTDC', 'X1234567890', 'Looks like a DTDC number.'],
    ]
    for (const [courier, typed, say] of seen) expect([courier, checkNumber(courier, typed)]).toEqual([courier, { number: typed.replace(/ /g, '').toUpperCase(), go: true, tone: 'ok', say }])
  })
  it('only warns about a shape it does not know: staff may always go on (the owner, 8 Dec)', () => {
    expect(checkNumber('Tirupati', '55128700')).toEqual({ number: '55128700', go: true, tone: 'look', say: 'This does not look like a Tirupati number. Check it.' })
    for (const [courier, typed] of [['India Post', '998877665'], ['D tracking', 'D123456789'], ['D tracking', 'W1234567890'], ['Delhivery', '1234567'], ['Roll sticker', 'ZZ12345']] as [HandCourier, string][]) {
      expect([courier, typed, checkNumber(courier, typed)]).toEqual([courier, typed, expect.objectContaining({ go: true, tone: 'look', say: expect.stringMatching(/^This does not look like an? .+ number\. Check it\.$/) })])
    }
  })
  it('says what to type, and no more, while the number is still short', () => {
    for (const courier of ALL) expect(checkNumber(courier, '')).toMatchObject({ go: false, tone: 'none', say: HAND_RULES[courier].hint })
    expect(checkNumber('D tracking', 'D123')).toMatchObject({ go: false, tone: 'none', say: 'D and 10 digits, for example D1234567890.' })
  })
  it('stops an X number where the parcel has none, and takes it on a roll sticker', () => {
    for (const courier of ['D tracking', 'Tirupati', 'India Post', 'Delhivery'] as HandCourier[]) {
      expect(checkNumber(courier, 'X1234567890')).toMatchObject({ go: false, tone: 'stop', say: 'That is an X number. X numbers are scanned at the table, not typed here.' })
      expect(checkNumber(courier, 'X12').tone).toBe('stop') // at once, not after ten more digits
    }
    expect(checkNumber('Roll sticker', 'X1234567890').go).toBe(true)
  })
  it('stops the slip\'s order barcode and characters no number has', () => {
    expect(checkNumber('Tirupati', 'Qimati9371')).toMatchObject({ go: false, tone: 'stop', say: 'That is the order barcode. Use the number on the courier receipt.' })
    expect(checkNumber('Tirupati', '1234-5678')).toMatchObject({ go: false, tone: 'stop', say: 'Use letters and digits only in a tracking number.' })
    expect(wrongNumber('Tirupati', '1'.repeat(31))).toBe('A tracking number is 6 to 30 characters.')
  })
  it('refuses a number already on another parcel by name, but not one of its own parcel', () => {
    const used = { D1234567890: ['Qimati9349'], D1234567891: ['Qimati9349', 'Qimati9350'] }
    expect(checkNumber('D tracking', 'D1234567890', used)).toMatchObject({ go: false, tone: 'stop', say: 'This number is already on Qimati9349.' })
    expect(checkNumber('D tracking', 'D1234567891', used, ['Qimati9350'])).toMatchObject({ go: false, say: 'This number is already on Qimati9349.' })
    expect(checkNumber('D tracking', 'D1234567891', used, ['Qimati9349', 'Qimati9350'])).toMatchObject({ go: true, tone: 'ok' })
  })
  it('names a courier Shopify knows for every row; only International lets staff choose, preset India Post (lead, 8 Dec)', () => {
    expect(ALL.filter(courier => HAND_RULES[courier].pick)).toEqual(['International'])
    expect(HAND_RULES.International.carrier).toBe('India Post')
  })
})
