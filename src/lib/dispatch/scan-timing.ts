/**
 * Where a scan's time goes (D191): the server's milliseconds per stage, sent with the answer, as a `Server-Timing` header
 * and in the scan's events row, so a slow "Checking" can be read from the floor. A stage is the wall time during which at
 * least one call of its kind was running, so stages that ran side by side overlap and can add up to more than the total.
 */
export const STAGES = ['lookup', 'read', 'fulfil', 'save'] as const
export type Stage = (typeof STAGES)[number]
/** lookup: Loupe's reads (sign-in, slips, parcels) · read: Shopify reads · fulfil: Shopify writes (fulfilment, hold
 * release) · save: Loupe's writes (parcel, rows, claim, results, history) · total: from the request to the answer. */
export type ScanTiming = Record<Stage | 'total', number>

/** Covered length of a set of [start, end) spans. */
export function covered(spans: readonly (readonly [number, number])[]): number {
  let sum = 0, reach = -Infinity
  for (const [start, end] of [...spans].sort((a, b) => a[0] - b[0])) {
    if (end <= reach) continue
    sum += end - Math.max(start, reach)
    reach = end
  }
  return sum
}

export function stageTimer(now: () => number = () => performance.now()) {
  const start = now()
  const spans: Record<Stage, [number, number][]> = { lookup: [], read: [], fulfil: [], save: [] }
  return {
    /** Runs `work`, counting its time to `stage` whether it succeeds or throws. */
    track<T>(stage: Stage, work: () => Promise<T>): Promise<T> {
      const from = now()
      return work().finally(() => { spans[stage].push([from, now()]) })
    },
    snapshot(): ScanTiming {
      const ms = (value: number) => Math.round(value)
      return { lookup: ms(covered(spans.lookup)), read: ms(covered(spans.read)), fulfil: ms(covered(spans.fulfil)), save: ms(covered(spans.save)), total: ms(now() - start) }
    },
  }
}
export type StageTimer = ReturnType<typeof stageTimer>

/** Every function of `target` named in `stages` runs through the timer under its stage; anything else is left as it is. */
export function timed<T extends object>(target: T, timer: StageTimer, stages: Partial<Record<keyof T, Stage>>): T {
  const out = { ...target }
  for (const key of Object.keys(stages) as (keyof T)[]) {
    const fn = target[key], stage = stages[key]!
    if (typeof fn === 'function') out[key] = ((...args: unknown[]) => timer.track(stage, () => Promise.resolve((fn as (...a: unknown[]) => unknown).apply(target, args)))) as T[keyof T]
  }
  return out
}

/** The `Server-Timing` header value. */
export const serverTiming = (ms: ScanTiming): string => [...STAGES, 'total' as const].map(stage => `${stage};dur=${ms[stage]}`).join(', ')
