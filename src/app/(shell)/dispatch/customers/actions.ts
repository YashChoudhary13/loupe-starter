'use server'

import { parcelActor } from '@/lib/auth/parcel-access'
import { ShopifyClient } from '@/lib/shopify/client'
import { readCustomer, saveCourierTag, searchCustomers, type CourierCustomer } from '@/lib/shopify/courier-customers'
import { slipShopifyError } from '@/lib/shopify/slip-orders'
import { choiceLabel, DOMESTIC, type CustomerChoice, type Domestic } from '@/lib/slips/preference'

export type CustomersAnswer = { ok: boolean; message: string; customers: CourierCustomer[] }
const fail = (cause: unknown): CustomersAnswer => ({ ok: false, message: slipShopifyError(cause), customers: [] })

export async function findCustomersAction(typed: string): Promise<CustomersAnswer> {
  try {
    await parcelActor()
    const { customers, more } = await searchCustomers(new ShopifyClient(), String(typed ?? ''))
    return { ok: true, message: !customers.length ? 'No customer found. Try the phone number they ordered with, or one of their order numbers.' : more ? 'Many customers match; the first 25 are shown. Type a phone number to find one.' : '', customers }
  } catch (cause) { return fail(cause) }
}

/** `previous`: the courier the screen showed. The profile is read again, and nothing is written when it changed meanwhile. `next` null: usual routing. */
export async function saveCustomerCourierAction(id: string, previous: CustomerChoice['courier'], next: Domestic | null): Promise<CustomersAnswer> {
  try {
    const by = await parcelActor()
    if (next !== null && !DOMESTIC.includes(next)) throw new Error('Pick a courier.')
    if (!/^gid:\/\/shopify\/Customer\/\d+$/.test(String(id))) throw new Error('Find the customer again.')
    const client = new ShopifyClient({ retryDelaysMs: [0] }), found = await readCustomer(client, id)
    if (!found) throw new Error('This customer is no longer in Shopify.')
    const { customer, tags } = found
    if (customer.courier !== previous) return { ok: false, message: `${customer.name}'s courier was changed meanwhile. Look again, then save.`, customers: [customer] }
    if (customer.courier !== next) await saveCourierTag(client, id, tags, next, by)
    return { ok: true, message: next ? `${customer.name}: the next orders go by ${choiceLabel(next)}. Slips already printed stay the same.` : `${customer.name}: the next orders follow the usual routing.`, customers: [{ ...customer, courier: next }] }
  } catch (cause) { return fail(cause) }
}
