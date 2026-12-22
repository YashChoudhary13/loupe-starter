'use client'

import { useState, useTransition } from 'react'
import { findCustomersAction, saveCustomerCaseAction, type CustomersAnswer } from '@/app/(shell)/dispatch/customers/actions'
import type { CourierCustomer } from '@/lib/shopify/courier-customers'
import { choiceLabel, DOMESTIC, type Domestic } from '@/lib/slips/preference'

/** Special customers (D227, D230): the customers with a courier, a saved address or a packing note of their own, and a search to add one. The Shopify profile keeps them;
 * this list is what the server read, plus what was saved here since (Shopify's search shows a new tag only after some seconds). */
type Next = { courier: Domestic | null; savedAddress: boolean; note: string }
const special = (customer: CourierCustomer) => customer.courier !== null || customer.savedAddress || !!customer.note
const rowKey = (customer: CourierCustomer) => `${customer.id} ${customer.courier} ${customer.savedAddress} ${customer.note}`
const pill = 'rounded-pill px-4 py-2 text-[13px] focus-visible:outline-2 focus-visible:outline-offset-2 disabled:opacity-40'
const put = (list: readonly CourierCustomer[], changed: readonly CourierCustomer[]) => list.map(item => changed.find(c => c.id === item.id) ?? item)

export function CustomerCouriers({ saved, more, problem }: { saved: CourierCustomer[]; more: boolean; problem: string | null }) {
  const [list, setList] = useState(saved)
  const [found, setFound] = useState<CourierCustomer[]>([])
  const [typed, setTyped] = useState('')
  const [message, setMessage] = useState<{ at: 'find' | 'list'; text: string } | null>(null)
  const [busy, start] = useTransition()
  const shown = list.filter(special)

  const search = () => start(async () => {
    const answer = await findCustomersAction(typed)
    setFound(answer.customers); setMessage({ at: 'find', text: answer.message })
  })
  const save = (at: 'find' | 'list', customer: CourierCustomer, next: Next) => start(async () => {
    const answer: CustomersAnswer = await saveCustomerCaseAction(customer.id, { courier: customer.courier, savedAddress: customer.savedAddress, note: customer.note }, next)
    const [changed] = answer.customers
    if (changed) {
      setList(before => before.some(item => item.id === changed.id) ? put(before, [changed]) : [changed, ...before])
      setFound(before => answer.ok && at === 'find' ? [] : put(before, [changed]))
      if (answer.ok && at === 'find') setTyped('')
    }
    setMessage({ at, text: answer.message })
  })
  const said = (at: 'find' | 'list') => message?.at === at && message.text ? <p role="status" className="mt-3 text-[13px]">{message.text}</p> : null

  return <>
    <section aria-labelledby="add-title" className="rounded-card bg-surface p-4 md:p-6">
      <h2 id="add-title" className="text-[15px] font-medium">Add a customer</h2>
      <form className="mt-3 flex flex-wrap items-center gap-2" onSubmit={event => { event.preventDefault(); if (typed.trim()) search() }}>
        <input type="search" value={typed} onChange={event => setTyped(event.target.value)} maxLength={100} aria-label="Phone number, order number, name or email" placeholder="Phone number, order number, name or email"
          className="w-full rounded-pill bg-chip px-3 py-2 text-[13px] text-ink focus:outline-2 focus:outline-ink sm:w-80" />
        <button type="submit" className={`${pill} bg-ink text-white`} disabled={busy || !typed.trim()}>{busy ? 'Working…' : 'Find'}</button>
      </form>
      {said('find')}
      {found.length > 0 && <ul className="mt-3 grid gap-2">{found.map(customer => <Row key={rowKey(customer)} customer={customer} busy={busy} save={next => save('find', customer, next)} />)}</ul>}
    </section>
    <section aria-labelledby="saved-title" className="rounded-card bg-surface p-4 md:p-6">
      <h2 id="saved-title" className="text-[15px] font-medium">Saved customers{problem ? '' : ` (${shown.length})`}</h2>
      {problem && <p role="alert" className="mt-3 text-[13px] text-amber">The saved customers could not be read. {problem}</p>}
      {more && <p role="alert" className="mt-3 text-[13px] text-amber">Only the first 250 are listed. Find the others by phone number.</p>}
      {said('list')}
      {shown.length > 0 ? <ul className="mt-3 grid gap-2">{shown.map(customer => <Row key={rowKey(customer)} customer={customer} busy={busy} save={next => save('list', customer, next)} remove />)}</ul>
        : !problem && <p className="mt-3 text-[13px] text-ink-soft">No special customer is saved yet. Every order follows the usual routing.</p>}
    </section>
  </>
}

function Row({ customer, busy, save, remove = false }: { customer: CourierCustomer; busy: boolean; save: (next: Next) => void; remove?: boolean }) {
  const now = customer.courier === 'conflict' ? null : customer.courier
  const [courier, setCourier] = useState<Domestic | ''>(now ?? '')
  const [savedAddress, setSavedAddress] = useState(customer.savedAddress)
  const [note, setNote] = useState(customer.note)
  const same = (courier || null) === customer.courier && savedAddress === customer.savedAddress && note.trim() === customer.note
  return <li className="grid gap-3 rounded-panel border border-chip bg-white p-3 text-[13px]">
    <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
      <div className="min-w-0">
        <p className="font-medium">{customer.name}</p>
        <p className="text-ink-soft">{[customer.phone ?? customer.email, customer.place, `${customer.orders} ${customer.orders === 1 ? 'order' : 'orders'}`].filter(Boolean).join(' · ')}</p>
      </div>
      <a href={customer.adminUrl} target="_blank" rel="noreferrer" className="underline underline-offset-2">Shopify</a>
    </div>
    {customer.courier === 'conflict' && <p role="alert" className="text-amber">The courier tags in Shopify do not agree, so this customer’s orders wait. Pick one and save.</p>}
    <form className="grid gap-3" onSubmit={event => { event.preventDefault(); if (!same) save({ courier: courier || null, savedAddress, note }) }}>
      <div className="flex flex-wrap items-center gap-x-5 gap-y-2">
        <select aria-label={`Courier for ${customer.name}`} className="rounded-pill border border-chip bg-white px-3 py-2" value={courier} disabled={busy} onChange={event => setCourier(event.target.value as Domestic | '')}>
          <option value="">Usual courier</option>
          {DOMESTIC.map(value => <option key={value} value={value}>{choiceLabel(value)}</option>)}
        </select>
        <label className="flex items-center gap-2">
          <input type="checkbox" checked={savedAddress} disabled={busy} onChange={event => setSavedAddress(event.target.checked)} className="size-4 accent-ink" />
          Use their saved address when an order has none
        </label>
      </div>
      {savedAddress && !customer.addressReady && <p role="alert" className="text-amber">The address saved in Shopify is not complete (street, city and a six-digit PIN code), so it cannot be used yet. Fill it in on their Shopify profile.</p>}
      <div className="flex flex-wrap items-center gap-2">
        <input value={note} disabled={busy} onChange={event => setNote(event.target.value)} maxLength={200} aria-label={`Packing note for ${customer.name}`} placeholder="Packing note, printed on every slip"
          className="min-w-0 flex-1 basis-60 rounded-pill bg-chip px-3 py-2 text-ink focus:outline-2 focus:outline-ink" />
        <button type="submit" className={`${pill} bg-ink text-white`} disabled={busy || same}>Save</button>
        {remove && <button type="button" className={`${pill} bg-chip text-ink`} disabled={busy} onClick={() => save({ courier: null, savedAddress: false, note: '' })}>Remove</button>}
      </div>
    </form>
  </li>
}
