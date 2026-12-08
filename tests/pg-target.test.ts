import { beforeEach, describe, expect, it, vi } from 'vitest'

const { exists } = vi.hoisted(() => ({ exists: vi.fn() }))
vi.mock('node:fs', async (original) => ({
  ...await original<typeof import('node:fs')>(),
  existsSync: exists,
}))
vi.mock('node:os', () => ({ homedir: () => '/test-home' }))
vi.mock('dotenv', () => ({ config: vi.fn() }))

import { pgConfig, supabaseConfig } from '../scripts/lib/pg'

describe('database target after migration', () => {
  beforeEach(() => {
    exists.mockReset().mockReturnValue(false)
    vi.stubEnv('LOUPE_DB_URL', '')
    vi.stubEnv('SUPABASE_PROJECT_REF', 'fixture')
    vi.stubEnv('SUPABASE_DB_PASSWORD', 'fixture-password')
  })

  it('keeps Supabase available before the switch', () => {
    expect(pgConfig().user).toBe('postgres.fixture')
  })

  it('refuses implicit access to the frozen Supabase copy', () => {
    exists.mockReturnValue(true)
    expect(() => pgConfig()).toThrow('Loupe moved to server 3')
    expect(exists).toHaveBeenCalledWith('/test-home/.local/state/loupe/server3')
  })

  it('uses the explicit new database and retains explicit source reads for comparison', () => {
    exists.mockReturnValue(true)
    vi.stubEnv('LOUPE_DB_URL', 'postgres://fixture@127.0.0.1/loupe')
    expect(pgConfig().connectionString).toBe('postgres://fixture@127.0.0.1/loupe')
    expect(supabaseConfig().user).toBe('postgres.fixture')
  })
})
