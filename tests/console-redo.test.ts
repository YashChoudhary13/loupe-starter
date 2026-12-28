import { describe, expect, it } from 'vitest'

import { landedRedos, mergePhotos, redoAnswer } from '@/components/console/redo'
import type { PhotoSummary } from '@/lib/console/types'

const photo = (id: string, versions: number, job: string | null, note: string | null = null): PhotoSummary =>
  ({ intakeFileId: id, reenhanceJobId: job, agentNote: note, versions: Array.from({ length: versions }, (_, n) => ({ id: `${id}-v${n}`, versionNo: n })) }) as unknown as PhotoSummary

describe('D242: the corrected picture replaces the wrong one in an open form', () => {
  it('names the new version once, when the mark clears', () => {
    const waiting = new Map<string, number>()
    expect(landedRedos(waiting, [photo('a', 1, 'job'), photo('b', 1, null)]).size).toBe(0)
    expect(landedRedos(waiting, [photo('a', 1, 'job')]).size).toBe(0)
    expect([...landedRedos(waiting, [photo('a', 2, null), photo('b', 1, null)])]).toEqual([['a', 'a-v1']])
    // He may choose the older version again afterwards; nothing takes it from him.
    expect(landedRedos(waiting, [photo('a', 2, null)]).size).toBe(0)
  })
  it('changes nothing when Claude gave up, and a second redo works like the first', () => {
    const waiting = new Map<string, number>()
    landedRedos(waiting, [photo('a', 2, 'job')])
    expect(landedRedos(waiting, [photo('a', 2, null)]).size).toBe(0)
    landedRedos(waiting, [photo('a', 2, 'job-2')])
    expect([...landedRedos(waiting, [photo('a', 3, null)])]).toEqual([['a', 'a-v2']])
  })
  it('merges fresh photographs by id and keeps the order', () => {
    expect(mergePhotos([photo('a', 1, null), photo('b', 1, 'job')], [photo('b', 2, null)]).map((p) => p.versions.length)).toEqual([1, 2])
  })
  it('shows an answer only for a picture somebody pressed Redo on', () => {
    expect(redoAnswer(photo('a', 1, null, 'matches the photograph'))).toBeNull()
    expect(redoAnswer(photo('a', 2, null, 'Understood: 3 stones.'))).toBe('Understood: 3 stones.')
    expect(redoAnswer(photo('a', 1, null, 'Not fixed: Claude tried.'))).toBe('Not fixed: Claude tried.')
    expect(redoAnswer(photo('a', 2, 'job', 'Understood: old answer.'))).toBeNull()
  })
})
