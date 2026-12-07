import { describe, expect, it } from 'vitest'
import { confirmLabel, headingOf, lineShape, moreOf, numberLine, SHAPE, showsLines, tally, wordOf } from '@/lib/dispatch/scan-look'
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
      ['Sent', 'Already sent', 'Confirm', 'Stop', 'Stop', 'Stop', 'Not sent', 'Not sent', 'Try again', 'Try again', 'Try again', 'Try again', 'Set aside', 'Stop'])
    expect(wordOf({ title: 'Something new', tone: 'amber' })).toBe('Something new')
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
  it('says a stopped parcel sent nothing, never a partly sent one', () => {
    expect(moreOf(outcome({ tone: 'red', fulfilled: 0 }))).toBe('Nothing was sent.'); expect(moreOf(outcome({ tone: 'red', fulfilled: 1 }))).toBeNull(); expect(moreOf(outcome())).toBeNull()
  })
  it('shows a line held back with a stopped parcel, or sent before, as a dash, one to be sent or just sent as a tick', () => {
    expect(lineShape({ orderName: 'a', tone: 'plain', say: '' }, 'red')).toBe('dash'); expect(lineShape({ orderName: 'a', tone: 'plain', say: '' }, 'amber')).toBe('ok')
    expect(lineShape({ orderName: 'a', tone: 'green', say: '' }, 'amber')).toBe('dash'); expect(lineShape({ orderName: 'a', tone: 'green', say: '' }, 'green')).toBe('ok')
    expect(lineShape({ orderName: 'a', tone: 'red', say: '' }, 'amber')).toBe('stop'); expect(lineShape({ orderName: 'a', tone: 'amber', say: '' }, 'amber')).toBe('look')
  })
  it('counts this phone\'s answers by colour, without a request, and counts repeated reads on their row', () => {
    let rows = started(started(started([], 'a', 'X1'), 'b', 'X2'), 'c', 'X3')
    rows = settled(settled(rows, 'a', outcome(), 1), 'b', outcome({ tone: 'red' }), 2)
    expect(tally(rows)).toEqual({ sent: 1, look: 0, stopped: 1 })
    expect(repeated(repeated(rows, 'X1'), 'X1').find(row => row.code === 'X1')?.reads).toBe(3)
  })
})
