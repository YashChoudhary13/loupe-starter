// tests/demand-page-render.test.ts — D188: the /demand page renders the gallery, the empty state and every error state.
import { renderToString } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
vi.mock('server-only', () => ({}))
const answer = vi.hoisted(() => ({ value: null as unknown }))
vi.mock('@/lib/auth/authorize', () => ({ requireOperatorWith: (load: () => Promise<unknown>) => load() }))
vi.mock('@/lib/demand/wants', () => ({ readWants: async () => answer.value }))
import DemandPage from '@/app/(shell)/demand/page'

const render = async (value: unknown) => { answer.value = value; return renderToString(await DemandPage()).replace(/<!-- -->/g, '') }

describe('the Demand page', () => {
  it('shows each product with its picture, the quantity and the title, in the order given', async () => {
    const html = await render({ ok: true, dropped: 1, products: [
      { productId: '1', title: 'Jaipur Bags 001 (Set of 3 Pouches)', imageUrl: 'https://cdn.shopify.com/a.jpg?width=400', quantity: 12 },
      { productId: '2', title: 'Tote 002', imageUrl: null, quantity: 1 },
    ] })
    expect(html).toContain('src="https://cdn.shopify.com/a.jpg?width=400"'); expect(html).toContain('loading="lazy"')
    expect(html.indexOf('>12<')).toBeLessThan(html.indexOf('>1<'))
    expect(html).toContain('Jaipur Bags 001 (Set of 3 Pouches)'); expect(html).toContain('No picture')
    expect(html).toContain('1 more product in the answer could not be read')
  })
  it('says there are no requests yet on an empty list', async () => {
    expect(await render({ ok: true, products: [], dropped: 0 })).toContain('No requests yet')
  })
  it('explains each failure instead of crashing', async () => {
    expect(await render({ ok: false, error: 'not_configured', detail: 'x' })).toContain('Demand is not set up on this server.')
    expect(await render({ ok: false, error: 'unreachable', detail: 'No answer within 8 s.' })).toContain('The account service did not answer.')
    expect(await render({ ok: false, error: 'bad_response', detail: 'The account service answered HTTP 500.' })).toContain('HTTP 500')
  })
})
