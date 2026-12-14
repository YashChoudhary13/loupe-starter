import { readFileSync } from 'node:fs'
import { describe, expect, it, vi } from 'vitest'
vi.mock('next/font/google', () => ({ Inter: () => ({ variable: '' }) }))
vi.mock('next/headers', () => ({ headers: async () => new Headers({ 'x-face': 'ship' }) }))
import { generateMetadata } from '@/app/layout'

/** D212 (review 3, Part 4 item 11): the paper watch reads a queue job under the Print slips page's own tab title as a Loupe
 * print whose job name did not take (`PAGE_TITLE`, pinned to "Fulfilment" in slips-paper-watch). Here the page's title is
 * pinned to the same: the ship face's root layout sets it, and nothing between the root and Print slips sets its own. */
describe('the Print slips page\'s own tab title', () => {
  it('is the ship face\'s label, "Fulfilment", and no layout or page on the way sets another', async () => {
    expect((await generateMetadata()).title).toBe('Fulfilment')
    for (const file of ['src/app/(shell)/layout.tsx', 'src/app/(shell)/dispatch/print/page.tsx', 'src/app/(shell)/dispatch/print/loading.tsx']) {
      expect([file, /export\s+(const\s+metadata|(async\s+)?function\s+generateMetadata)/.test(readFileSync(file, 'utf8'))]).toEqual([file, false])
    }
  })
})
