import { createElement } from 'react'
import { renderToString } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
const seen = vi.hoisted(() => ({ active: [] as unknown[] }))
vi.mock('@/components/dispatch/ScanPanel', () => ({ ScanPanel: (props: { active: boolean }) => { seen.active.push(props.active); return createElement('p', null, 'SCAN-PANEL') } }))
vi.mock('@/components/dispatch/HandList', () => ({ HandList: (props: { list: unknown }) => createElement('div', null, 'HAND-LIST', props.list as never) }))
vi.mock('@/components/dispatch/HoldList', () => ({ HoldList: () => createElement('p', null, 'HOLD-LIST') }))
vi.mock('@/components/dispatch/DayView', () => ({ DayView: () => createElement('p', null, 'DAY-VIEW') }))
import { DispatchTabs } from '@/components/dispatch/DispatchTabs'

const html = () => renderToString(createElement(DispatchTabs, { list: createElement('p', null, 'FOOT-LIST') })).replace(/<!-- -->/g, '')

describe('Dispatch as four tabs of one page (D196, notes section 1)', () => {
  it('names the four tabs in the same order on the phone bar and the laptop control', () => {
    const navs = html().match(/<nav aria-label="Dispatch sections"[\s\S]*?<\/nav>/g)!
    expect(navs).toHaveLength(2)
    for (const nav of navs) expect(nav.replace(/<[^>]+>/g, '|').split('|').filter(Boolean)).toEqual(['Scan', 'Hand list', 'Hold list', 'Day'])
  })
  it('mounts every tab once, Scan among them, and before the browser answers shows Scan on a phone and Day on a laptop by CSS', () => {
    const page = html()
    for (const part of ['SCAN-PANEL', 'HAND-LIST', 'HOLD-LIST', 'DAY-VIEW', 'FOOT-LIST']) expect(page.split(part)).toHaveLength(2)
    expect(page).toMatch(/<div class="min-\[860px\]:hidden"><p>SCAN-PANEL/)
    expect(page).toMatch(/<div class="hidden min-\[860px\]:block"><p>DAY-VIEW/)
    expect(page).toMatch(/<div class="hidden"><div>HAND-LIST<p>FOOT-LIST/)
    expect(seen.active.at(-1)).toBe(true)
  })
  it('marks Scan current on the phone bar and Day on the laptop control', () => {
    const [laptop, phone] = html().match(/<nav aria-label="Dispatch sections"[\s\S]*?<\/nav>/g)!
    expect(laptop).toMatch(/aria-current="page"[^>]*>Day/)
    expect(phone).toMatch(/aria-current="page"[^>]*><svg[\s\S]*?<\/svg>Scan/)
  })
})
