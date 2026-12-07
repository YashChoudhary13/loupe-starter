import { CourierError, type Courier, type CourierId, type CourierLabel, type ParcelSpec, type Tracked } from './types'

/**
 * A pretend courier for tests (D192). Every call is recorded; each method answers from its queue of scripted answers in
 * order and, when the queue is empty, with a plain default: a fresh number, a cancel that succeeds, a label, every number
 * 'booked', no reference found, a wallet of Rs 5,000. A scripted `CourierError` is thrown; push more answers at any time.
 *
 *   const dtdc = fakeCourier('DTDC', { book: [new CourierError('account', 'NO_SERIES_AVAILABLE', 'NO_SERIES_AVAILABLE')] })
 *   await expect(dtdc.book(parcel)).rejects.toThrow('NO_SERIES_AVAILABLE'); expect(await dtdc.book(parcel)).toBe('X9000000001')
 */
export type FakeAnswer<T> = T | CourierError
export interface FakeScript {
  book?: FakeAnswer<string>[]
  cancel?: FakeAnswer<void>[]
  label?: FakeAnswer<CourierLabel>[]
  /** number → state; a number not listed tracks as 'booked'. */
  track?: Record<string, Tracked['state']>
  /** reference → number, for `findByReference`. */
  references?: Record<string, string>
  balance?: FakeAnswer<number>[]
}
export interface FakeCourier extends Courier {
  readonly answers: Required<Omit<FakeScript, 'track' | 'references'>> & { track: Record<string, Tracked['state']>; references: Record<string, string> }
  readonly calls: { book: ParcelSpec[]; cancel: string[]; label: string[]; track: string[][]; find: string[]; balance: number }
}

const FIRST: Record<CourierId, number> = { DTDC: 9_000_000_000, Delhivery: 53_190_000_000_000 }
const LABEL: Record<CourierId, CourierLabel> = {
  DTDC: { courier: 'DTDC', org: 'Q01', dst: 'C48', mode: 'AR', service: 'PRIORITY', weight: '0.35', date: '07-12-2026' },
  Delhivery: { courier: 'Delhivery', fields: {} },
}

export function fakeCourier(id: CourierId, script: FakeScript = {}): FakeCourier {
  let minted = FIRST[id]
  const answers = { book: [...(script.book ?? [])], cancel: [...(script.cancel ?? [])], label: [...(script.label ?? [])], balance: [...(script.balance ?? [])], track: { ...script.track }, references: { ...script.references } }
  const calls: FakeCourier['calls'] = { book: [], cancel: [], label: [], track: [], find: [], balance: 0 }
  const next = <T>(queue: FakeAnswer<T>[], fallback: () => T): T => {
    const answer = queue.length ? queue.shift()! : fallback()
    if (answer instanceof CourierError) throw answer
    return answer
  }
  return {
    id, answers, calls,
    book: async parcel => { calls.book.push(parcel); return next(answers.book, () => `${id === 'DTDC' ? 'X' : ''}${++minted}`) },
    findByReference: async reference => { calls.find.push(reference); return answers.references[reference] ?? null },
    label: async number => { calls.label.push(number); return next(answers.label, () => LABEL[id]) },
    cancel: async number => { calls.cancel.push(number); next(answers.cancel, () => undefined) },
    track: async numbers => { calls.track.push([...numbers]); return new Map(numbers.map(number => [number, { state: answers.track[number] ?? 'booked', raw: answers.track[number] ?? 'booked', at: null }])) },
    balance: async () => { calls.balance++; return next(answers.balance, () => 5_000) },
  }
}
