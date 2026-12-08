import { existsSync } from 'node:fs'

import { describe, expect, it } from 'vitest'

import { CRONTAB_BEGIN, CRONTAB_END, JOBS, crontabBlock } from '../scripts/lib/cron-jobs'

// The server-3 crontab (own Postgres, 2026-12) is made from the same table pg_cron was: one line per job, each calling
// scripts/cron-call.sh with a route that exists and a timeout it accepts (1 to 600 s).
describe('crontab block', () => {
  const lines = crontabBlock().split('\n')

  it('has the markers cron-install.sh cuts by, around one line per job', () => {
    expect(lines[0].startsWith(CRONTAB_BEGIN)).toBe(true)
    expect(lines.at(-1)?.startsWith(CRONTAB_END)).toBe(true)
    expect(lines.slice(1, -1)).toHaveLength(JOBS.length)
  })

  it('writes every job as five schedule fields, the call, its route and timeout', () => {
    const line = /^([0-9*/,-]+ ){5}\/home\/ubuntu\/loupe\/current\/scripts\/cron-call\.sh (\/api\/cron\/[a-z0-9-]+) (\d+) >>\/home\/ubuntu\/loupe\/shared\/cron\.log 2>&1 # loupe-[a-z-]+$/
    lines.slice(1, -1).forEach((text, i) => {
      const match = line.exec(text)
      expect(match, text).not.toBeNull()
      expect(text.startsWith(`${JOBS[i].schedule} `)).toBe(true)
      expect(match?.[2]).toBe(JOBS[i].path)
      expect(Number(match?.[3])).toBeGreaterThanOrEqual(1)
      expect(Number(match?.[3])).toBeLessThanOrEqual(600)
      expect(existsSync(`src/app${JOBS[i].path}/route.ts`), JOBS[i].path).toBe(true)
    })
  })

  it('never holds a % (cron would turn it into a newline)', () => {
    expect(crontabBlock()).not.toContain('%')
  })
})
