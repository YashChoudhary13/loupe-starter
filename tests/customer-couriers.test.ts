import { createElement } from 'react'
import { renderToString } from 'react-dom/server'
import { beforeEach, describe, expect, it, vi } from 'vitest'

/** Customer couriers (D227): the list, the search and the one writer of the `Courier:` tag. Invented customers only. */
const m = vi.hoisted(() => ({ operator: vi.fn(), graphql: vi.fn(), insert: vi.fn<(row: unknown) => Promise<{ error: null }>>(async () => ({ error: null })) }))
vi.mock('server-only', () => ({}))
vi.mock('@/lib/auth/authorize', () => ({ requireOperatorForAction: m.operator, actorFor: (operator: { email: string }) => operator.email }))
vi.mock('@/lib/supabase/server', () => ({ supabaseServer: () => ({ from: () => ({ insert: m.insert }) }) }))
vi.mock('@/lib/shopify/client', () => ({ ShopifyClient: class { graphql = m.graphql; config = { storeDomain: 'test.myshopify.com' } } }))
import { findCustomersAction, saveCustomerCourierAction } from '@/app/(shell)/dispatch/customers/actions'
import { CustomerCouriers } from '@/components/dispatch/CustomerCouriers'
import { ShopifyClient } from '@/lib/shopify/client'
import { listCourierCustomers } from '@/lib/shopify/courier-customers'

const ID = 'gid://shopify/Customer/81'
const shop = { tags: [] as string[] }
const raw = () => ({ id: ID, tags: [...shop.tags], displayName: 'Buyer One', numberOfOrders: '12', defaultPhoneNumber: null, defaultEmailAddress: null, defaultAddress: { phone: '+919800000001', city: 'Dimapur', province: 'Nagaland', zip: '797115' } })
const asked = () => m.graphql.mock.calls.filter(([query]) => !/mutation/.test(query as string)).map(([, vars]) => (vars as { query: string }).query)
const writes = () => m.graphql.mock.calls.filter(([query]) => /mutation/.test(query as string)).length
beforeEach(() => {
  vi.clearAllMocks(); shop.tags = ['wholesale']
  m.operator.mockResolvedValue({ id: 'u1', email: 'owner@example.test', role: 'admin' })
  m.graphql.mockImplementation(async (query: string, vars: { tags: string[] }) => {
    if (query.includes('customers(')) return { customers: { nodes: [raw()], pageInfo: { hasNextPage: false } } }
    if (query.includes('orders(')) return { orders: { nodes: [{ name: 'Qimati98010', customer: null }, { name: 'Qimati9801', customer: raw() }] } }
    if (query.includes('customer(')) return { customer: raw() }
    const op = query.includes('tagsAdd(') ? 'tagsAdd' : 'tagsRemove'
    shop.tags = op === 'tagsAdd' ? [...new Set([...shop.tags, ...vars.tags])] : shop.tags.filter(tag => !vars.tags.includes(tag))
    return { [op]: { node: { id: ID, tags: shop.tags }, userErrors: [] } }
  })
})

describe('Customer couriers', () => {
  it('lists by every courier tag Loupe writes or reads', async () => {
    shop.tags = ['Courier:India Post']
    const { customers } = await listCourierCustomers(new ShopifyClient())
    expect(asked()).toEqual(["tag:'Courier:DTDC' OR tag:'Courier:Delhivery' OR tag:'Courier:Tirupati' OR tag:'Courier:India Post' OR tag:'Courier:Speed Post'"])
    expect(customers).toEqual([{ id: ID, name: 'Buyer One', phone: '+919800000001', email: null, place: 'Dimapur, Nagaland, 797115', orders: 12, courier: 'Speed Post', adminUrl: 'https://test.myshopify.com/admin/customers/81' }])
  })
  it('finds by phone number however it is typed, by order number, and by name with Shopify\'s search signs taken out', async () => {
    for (const typed of ['+91 98000-00001', '09800000001', '9800000001', '#9801', 'qimati9801', 'Buyer "One" tag:x -y']) expect((await findCustomersAction(typed)).customers).toHaveLength(1)
    expect(asked()).toEqual(['9800000001', '9800000001', '9800000001', 'name:Qimati9801 OR name:#9801 OR name:9801', 'name:Qimati9801 OR name:#9801 OR name:9801', 'Buyer  One  tag x y'])
    expect(await findCustomersAction('98000 000')).toMatchObject({ ok: false, message: 'Type the whole phone number, ten digits.' })
    expect(await findCustomersAction(' "" ')).toMatchObject({ ok: false, customers: [] })
  })
  it('saves, changes and removes only the courier tag, and logs who did it', async () => {
    expect(await saveCustomerCourierAction(ID, null, 'Delhivery')).toMatchObject({ ok: true, customers: [{ courier: 'Delhivery' }] })
    expect(shop.tags).toEqual(['wholesale', 'Courier:Delhivery'])
    await saveCustomerCourierAction(ID, 'Delhivery', 'Speed Post')
    expect(shop.tags).toEqual(['wholesale', 'Courier:India Post'])
    await saveCustomerCourierAction(ID, 'Speed Post', null)
    expect(shop.tags).toEqual(['wholesale'])
    expect(m.insert.mock.calls.map(([row]) => row)).toMatchObject([{ actor: 'owner@example.test', detail: { from: [], to: 'Courier:Delhivery' } }, { detail: { to: 'Courier:India Post' } }, { detail: { from: ['Courier:India Post'], to: null } }])
  })
  it('two couriers on one profile: the one picked stays, the other goes', async () => {
    shop.tags = ['Courier:Delhivery', 'wholesale', 'Courier:DTDC']
    expect(await saveCustomerCourierAction(ID, 'conflict', 'Delhivery')).toMatchObject({ ok: true })
    expect(shop.tags).toEqual(['Courier:Delhivery', 'wholesale'])
  })
  it('writes nothing for another account, a courier changed meanwhile, an unknown courier or a bad id', async () => {
    shop.tags = ['Courier:DTDC']
    expect(await saveCustomerCourierAction(ID, null, 'Delhivery')).toMatchObject({ ok: false, customers: [{ courier: 'DTDC' }] })
    expect((await saveCustomerCourierAction(ID, 'DTDC', 'Bluedart' as never)).ok).toBe(false)
    expect((await saveCustomerCourierAction('gid://shopify/Order/1', 'DTDC', null)).ok).toBe(false)
    m.operator.mockResolvedValue({ id: 'u9', email: 'desk@example.test', role: 'operator' })
    expect((await saveCustomerCourierAction(ID, 'DTDC', null)).ok).toBe(false)
    expect((await findCustomersAction('9800000001')).ok).toBe(false)
    expect(writes()).toBe(0)
  })
  it('the screen shows each saved customer with the courier and a way to change or remove it', async () => {
    const one = { id: ID, name: 'Buyer One', phone: '+919800000001', email: null, place: 'Dimapur', orders: 1, courier: 'Delhivery' as const, adminUrl: 'https://test.myshopify.com/admin/customers/81' }
    const render = (props: Parameters<typeof CustomerCouriers>[0]) => renderToString(createElement(CustomerCouriers, props)).replace(/<!-- -->/g, '')
    const html = render({ saved: [one, { ...one, id: 'b', name: 'Buyer Two', courier: 'conflict' }], more: false, problem: null })
    for (const text of ['Saved customers (2)', 'Buyer One', '+919800000001 · Dimapur · 1 order', 'aria-label="Courier for Buyer One"', '<option value="Delhivery" selected="">Delhivery</option>', 'India Post', '>Remove</button>', 'do not agree', 'href="https://test.myshopify.com/admin/customers/81"']) expect(html).toContain(text)
    expect(render({ saved: [], more: false, problem: 'Shopify did not answer.' })).toContain('could not be read. Shopify did not answer.')
    expect(render({ saved: [], more: false, problem: null })).toContain('Every order follows the usual routing.')
  })
})
