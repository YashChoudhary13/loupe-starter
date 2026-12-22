'use server'

import { parcelActor } from '@/lib/auth/parcel-access'
import { ShopifyClient } from '@/lib/shopify/client'
import { NOTE_MAX, readCustomer, saveCourierTag, saveCustomerCase, searchCustomers, type CourierCustomer } from '@/lib/shopify/courier-customers'
import { slipShopifyError } from '@/lib/shopify/slip-orders'
import { DOMESTIC, type Domestic } from '@/lib/slips/preference'

export type CustomersAnswer = { ok: boolean; message: string; customers: CourierCustomer[] }
const fail = (cause: unknown): CustomersAnswer => ({ ok: false, message: slipShopifyError(cause), customers: [] })

export async function findCustomersAction(typed: string): Promise<CustomersAnswer> {
  try {
    await parcelActor()
    const { customers, more } = await searchCustomers(new ShopifyClient(), String(typed ?? ''))
    return { ok: true, message: !customers.length ? 'No customer found. Try the phone number they ordered with, or one of their order numbers.' : more ? 'Many customers match; the first 25 are shown. Type a phone number to find one.' : '', customers }
  } catch (cause) { return fail(cause) }
}

export type CustomerCase = Pick<CourierCustomer, 'courier' | 'savedAddress' | 'note'>
/** D230: everything saved for one customer, in one press: the courier (`next.courier` null: usual routing), the saved address for an
 * order that comes without one, and the packing note. `previous`: what the screen showed. The profile is read again, and nothing is
 * written when any of the three changed meanwhile. */
export async function saveCustomerCaseAction(id: string, previous: CustomerCase, next: CustomerCase & { courier: Domestic | null }): Promise<CustomersAnswer> {
  try {
    const by = await parcelActor()
    if (next.courier !== null && !DOMESTIC.includes(next.courier)) throw new Error('Pick a courier.')
    if (!/^gid:\/\/shopify\/Customer\/\d+$/.test(String(id))) throw new Error('Find the customer again.')
    const note = String(next.note ?? '').split(/\s+/).filter(Boolean).join(' '), savedAddress = next.savedAddress === true
    if (note.length > NOTE_MAX) throw new Error(`Keep the packing note under ${NOTE_MAX} characters.`)
    const client = new ShopifyClient({ retryDelaysMs: [0] }), found = await readCustomer(client, id)
    if (!found) throw new Error('This customer is no longer in Shopify.')
    const { customer, tags } = found
    if (customer.courier !== previous.courier || customer.savedAddress !== previous.savedAddress || customer.note !== previous.note) return { ok: false, message: `${customer.name} was changed meanwhile. Look again, then save.`, customers: [customer] }
    if (customer.courier !== next.courier) await saveCourierTag(client, id, tags, next.courier, by)
    if (customer.savedAddress !== savedAddress || customer.note !== note) await saveCustomerCase(client, id, { ...customer, tags }, { savedAddress, note }, by)
    const nothing = !next.courier && !savedAddress && !note
    return { ok: true, message: nothing ? `${customer.name}: nothing special from the next order on.` : `${customer.name}: saved for the next orders. Slips already printed stay the same.`, customers: [{ ...customer, courier: next.courier, savedAddress, note }] }
  } catch (cause) { return fail(cause) }
}
