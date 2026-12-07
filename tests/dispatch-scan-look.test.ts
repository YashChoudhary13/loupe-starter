import { describe, expect, it } from 'vitest'
import { confirmLabel, headingOf, lineShape, lookOf, moreOf, numberLine, SHAPE, showsLines, takeOutOf, tally, unsureOf, wordOf } from '@/lib/dispatch/scan-look'
import { repeated, settled, started } from '@/lib/dispatch/scan-rows'
import type { ScanOutcome } from '@/lib/dispatch/scan'

const outcome = (changes: Partial<ScanOutcome> = {}): ScanOutcome => ({ tone: 'green', title: 'Fulfilled', say: '', number: 'X40000731601', order: 'Qimati1', lines: [], fulfilled: 1, ...changes })

describe('how a scan answer reads on the screen (presentation only)', () => {
  it('gives every server answer one of the draft words, and a shape beside the colour', () => {
    expect([
      ['Fulfilled', 'green'], ['Already fulfilled', 'green'], ['Confirm', 'amber'], ['Stop', 'red'], ['Changed', 'red'], ['Not finished', 'red'],
      ['Not a Loupe number', 'amber'], ['Send as usual', 'amber'], ['Order barcode', 'amber'], ['Not a tracking number', 'amber'], ['No answer', 'amber'],
      ['Busy', 'amber'], ['Not sent', 'amber'], ['Not sent', 'red'],
    ].map(([title, tone]) => wordOf({ title, tone: tone as ScanOutcome['tone'] }))).toEqual(
      ['Sent', 'Already sent', 'Confirm', 'Stop', 'Stop', 'Not sure', 'Not sent', 'Send as usual', 'Try again', 'Try again', 'Try again', 'Try again', 'Set aside', 'Stop'])
    expect(lookOf({ title: 'Hold list open', tone: 'amber' })).toEqual({ word: 'Stop', tone: 'red' }) // an answer the screen does not know is a stop
    expect(lookOf({ title: 'Fulfilled', tone: 'purple' as ScanOutcome['tone'] })).toEqual({ word: 'Stop', tone: 'red' })
    expect(lookOf({ title: 'Fulfilled', tone: 'green' })).toEqual({ word: 'Sent', tone: 'green' })
    expect(SHAPE).toEqual({ green: 'ok', amber: 'look', red: 'stop' })
  })
  it('heads a club by its size, anything else by its order, and names DTDC only for an X number', () => {
    const club = outcome({ tone: 'amber', title: 'Confirm', confirm: { number: 'X1', lines: [] }, sends: 2, lines: [{ orderName: 'Qimati1', tone: 'plain', say: '' }, { orderName: 'Qimati2', tone: 'plain', say: '' }] })
    expect(headingOf(club)).toBe('2 orders in this parcel'); expect(headingOf(outcome())).toBe('Qimati1'); expect(headingOf(outcome({ order: null }))).toBe('X40000731601')
    expect(numberLine(outcome())).toBe('DTDC · X40000731601'); expect(numberLine(outcome({ number: 'D1007314999' }))).toBe('D1007314999'); expect(numberLine(outcome({ order: null }))).toBe('')
  })
  it('names exactly what the tap does', () => {
    expect(confirmLabel(outcome({ sends: 2 }))).toBe('Send 2 orders')
    expect(confirmLabel(outcome({ sends: 1, lines: [{ orderName: 'Qimati2', tone: 'red', say: 'Take its items out' }] }))).toBe('Items taken out · send 1 order')
  })
  it('lists a plate\'s orders unless the one line only repeats the plate', () => {
    expect(showsLines(outcome({ lines: [{ orderName: 'Qimati1', tone: 'green', say: 'Fulfilled with DTDC X1.' }] }))).toBe(false)
    expect(showsLines(outcome({ tone: 'red', title: 'Stop', lines: [{ orderName: 'Qimati1', tone: 'red', say: "It was Qimati1's number." }] }))).toBe(true)
    expect(showsLines(outcome({ lines: [{ orderName: 'Qimati1', tone: 'green', say: '' }, { orderName: 'Qimati2', tone: 'green', say: '' }] }))).toBe(true)
    expect(showsLines(outcome())).toBe(false)
  })
  it('a D parcel says SEND AS USUAL, an unknown number NOT SENT (lead, 7 Dec)', () => {
    expect(lookOf({ title: 'Send as usual', tone: 'amber' })).toEqual({ word: 'Send as usual', tone: 'amber' })
    expect(lookOf({ title: 'Not a Loupe number', tone: 'amber' })).toEqual({ word: 'Not sent', tone: 'amber' })
  })
  it('a parcel whose outcome is not known says so in the stop colour, and is counted neither sent nor stopped', () => {
    const unsure = outcome({ tone: 'red', title: 'Not finished', fulfilled: 0 })
    expect(lookOf(unsure)).toEqual({ word: 'Not sure', tone: 'red' })
    expect(unsureOf(unsure)).toBe('Not sure this was sent. Scan it again.'); expect(unsureOf({ ...unsure, fulfilled: 1 })).toBe('Not sure every order was sent. Scan it again.')
    expect(unsureOf(outcome({ tone: 'red', title: 'Stop' }))).toBeNull()
    const rows = settled(settled(started(started([], 'a', 'X1'), 'b', 'X2'), 'a', unsure, 1), 'b', outcome({ tone: 'red', title: 'Stop' }), 2)
    expect(tally(rows)).toEqual({ sent: 0, look: 0, stopped: 1 })
  })
  it('says a stopped parcel sent nothing, never a partly sent one', () => {
    expect(moreOf(outcome({ tone: 'red', title: 'Stop', fulfilled: 0 }))).toBe('Nothing was sent.'); expect(moreOf(outcome({ tone: 'red', fulfilled: 1 }))).toBeNull(); expect(moreOf(outcome())).toBeNull()
    expect(moreOf(outcome({ tone: 'red', title: 'Not finished', fulfilled: 0 }))).toBeNull() // a lost answer may hide a landed fulfilment (review S1)
  })
  it('ticks an order to be sent or sent by this scan, dashes one held back or sent before', () => {
    const plate = (title: string, tone: ScanOutcome['tone']) => ({ title, tone })
    const line = (tone: 'plain' | 'green' | 'amber' | 'red') => ({ orderName: 'a', tone, say: '' })
    expect(lineShape(line('plain'), plate('Stop', 'red'))).toBe('dash'); expect(lineShape(line('plain'), plate('Confirm', 'amber'))).toBe('ok')
    expect(lineShape(line('green'), plate('Confirm', 'amber'))).toBe('dash'); expect(lineShape(line('green'), plate('Stop', 'red'))).toBe('dash')
    expect(lineShape(line('green'), plate('Fulfilled', 'green'))).toBe('ok')
    expect(lineShape(line('green'), plate('Fulfilled', 'amber'))).toBe('ok') // a club sent with a cancelled partner: the sent order is a tick (review S2)
    expect(lineShape(line('green'), plate('Not finished', 'red'))).toBe('ok') // a part-sent club shows which order went (review round 2)
    expect(lineShape(line('green'), plate('Busy', 'amber'))).toBe('ok')
    for (const title of ['Changed', 'Already fulfilled']) expect(lineShape(line('green'), plate(title, title === 'Changed' ? 'red' : 'green'))).toBe('dash')
    expect(lineShape(line('red'), plate('Confirm', 'amber'))).toBe('stop'); expect(lineShape(line('amber'), plate('Confirm', 'amber'))).toBe('look')
  })
  it('names the order to take out before the button can be tapped (review S3)', () => {
    const sheet = outcome({ tone: 'amber', title: 'Confirm', confirm: { number: 'X1', lines: [] }, lines: [{ orderName: '#7319', tone: 'plain', say: '' }, { orderName: '#7315', tone: 'red', say: '' }] })
    expect(takeOutOf(sheet)).toBe('Take out the items of #7315, then send.')
    expect(takeOutOf({ ...sheet, confirm: undefined })).toBeNull(); expect(takeOutOf(outcome())).toBeNull()
  })
  it('counts this phone\'s answers by colour, without a request, and counts repeated reads on their row', () => {
    let rows = started(started(started([], 'a', 'X1'), 'b', 'X2'), 'c', 'X3')
    rows = settled(settled(rows, 'a', outcome(), 1), 'b', outcome({ tone: 'red' }), 2)
    expect(tally(rows)).toEqual({ sent: 1, look: 0, stopped: 1 })
    expect(repeated(repeated(rows, 'X1'), 'X1').find(row => row.code === 'X1')?.reads).toBe(3)
  })
})
