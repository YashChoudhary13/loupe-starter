'use client'

import { useState, useTransition } from 'react'
import { addBoxAction, changeCourierAction, lookUpParcelAction, saveCourierChoiceAction, sendAgainAction, type ParcelCard } from '@/app/(shell)/dispatch/parcel-actions'
import type { ParcelAction } from '@/lib/flow/parcel-actions'
import { choiceLabel, DOMESTIC, type Domestic } from '@/lib/slips/preference'
import type { SlipCarrier } from '@/lib/slips/types'

/** The owner's parcel actions (D199, R5.4 to R5.6): one order looked up, then Change courier, Add box or Send again, each
 * behind a confirm. The page books and prints with the next print; this card only queues it. */
const pill = 'rounded-pill px-4 py-2 text-[13px] focus-visible:outline-2 focus-visible:outline-offset-2 disabled:opacity-40'
const NAME: Record<ParcelAction, string> = { courier: 'Change courier', box: 'Add box', resend: 'Send again' }

export function ParcelActions() {
  const [typed, setTyped] = useState('')
  const [view, setView] = useState<ParcelCard | null>(null)
  const [message, setMessage] = useState('')
  const [asking, setAsking] = useState<ParcelAction | null>(null)
  const [courier, setCourier] = useState<SlipCarrier | ''>('')
  const [future, setFuture] = useState<Domestic | ''>('')
  const [busy, start] = useTransition()
  const number = view ? Number(view.order.replace(/\D/g, '')) : 0

  const refresh = async (n: number, said = '') => {
    const answer = await lookUpParcelAction(n)
    const choice = answer.view?.customerChoice?.courier
    setFuture(choice && choice !== 'conflict' ? choice : '')
    setView(answer.view ?? null); setAsking(null); setCourier('')
    setMessage([said, answer.ok ? '' : answer.message].filter(Boolean).join(' '))
  }
  const saveChoice = () => {
    const before = view?.customerChoice
    if (!before) return
    start(async () => {
      const answer = await saveCourierChoiceAction(number, before, future || null)
      await refresh(number, answer.message)
    })
  }
  const act = (action: ParcelAction) => start(async () => {
    const answer = action === 'courier' ? (courier ? await changeCourierAction(number, courier) : { ok: false, message: 'Pick a courier.' })
      : action === 'box' ? await addBoxAction(number) : await sendAgainAction(number, view?.alsoGoes ?? [])
    await refresh(number, answer.message) // what the owner sees next is read fresh: a cancelled number with no page behind it shows
  })
  const question = (action: ParcelAction, card: ParcelCard): string => {
    if (action === 'courier') return `${card.live.length ? `${card.live.join(' and ')} ${card.live.length > 1 ? 'are' : 'is'} cancelled now, and a` : 'A'} new slip with the courier you pick prints with the next print.`
    if (action === 'box') return `A second ${card.courier} number for ${card.order} is booked and printed with the next print.`
    const others = card.alsoGoes.length ? ` It also carried ${card.alsoGoes.join(', ')}: they get the new number too.` : ''
    return `A new ${card.courier} number for ${card.order} is booked and printed with the next print.${card.unused ? ` ${card.unused} is cancelled first.` : ''}${others} It replaces the old number in Shopify when it is scanned at the table.`
  }

  return <section aria-labelledby="parcel-title" className="mt-4 rounded-card bg-surface p-4 md:p-6">
    <h2 id="parcel-title" className="text-[15px] font-medium">Change a parcel</h2>
    <p className="mt-1 text-[13px] text-ink-soft">Owner only. Change the courier, add a second box, or send a parcel that came back. The new slip prints with the next print.</p>
    <form className="mt-3 flex flex-wrap items-center gap-2" onSubmit={event => { event.preventDefault(); const n = Number(typed.replace(/\D/g, '')); if (n) start(() => refresh(n)) }}>
      <input inputMode="numeric" value={typed} onChange={event => setTyped(event.target.value)} aria-label="Order number" placeholder="Order number" className="w-36 rounded-pill bg-chip px-3 py-2 text-[13px] text-ink focus:outline-2 focus:outline-ink" />
      <button type="submit" className={`${pill} bg-ink text-white`} disabled={busy || !typed.trim()}>{busy && !view ? 'Looking…' : 'Look up'}</button>
    </form>
    {message && <p role="status" className="mt-3 text-[13px]">{message}</p>}
    {view && <div className="mt-3 rounded-panel border border-chip bg-white p-3 text-[13px]">
      <p><span className="font-medium">{view.order}</span> · {view.courier} · {view.numbers.join(', ') || 'no number'} · {view.left ? `fulfilled ${view.left}` : 'unfulfilled'}</p>
      {view.customerChoice && <div className="mt-3 border-y border-chip py-3">
        <p className="font-medium">Future orders for this customer</p>
        {view.customerChoice.courier === 'conflict' ? <p role="alert">Check the Courier tags in Shopify. Keep one valid courier for this customer.</p> : <>
          <div className="mt-2 flex flex-wrap items-center gap-2">
            <select aria-label="Courier for future orders" className="rounded-pill border border-chip bg-white px-3 py-2" value={future} disabled={busy}
              onChange={event => setFuture(event.target.value as Domestic | '')}>
              <option value="">Use usual routing</option>
              {DOMESTIC.map(value => <option key={value} value={value}>{choiceLabel(value)}</option>)}
            </select>
            <button type="button" className={`${pill} bg-ink text-white`} disabled={busy || (future || null) === view.customerChoice.courier} onClick={saveChoice}>Save preference</button>
          </div>
          <p className="mt-1 text-ink-soft">Saved on the Shopify customer profile. Existing labels stay the same.</p>
        </>}
      </div>}
      {view.stranded && <p role="alert" className="mt-2 text-amber">{view.stranded}</p>}
      <ul className="mt-3 grid gap-2">{(['courier', 'box', 'resend'] as const).map(action => <li key={action} className="flex flex-wrap items-center gap-2">
        <button type="button" className={`${pill} ${asking === action ? 'bg-ink text-white' : 'bg-chip text-ink'}`} disabled={busy || !!view.why[action]} onClick={() => setAsking(asking === action ? null : action)}>{NAME[action]}</button>
        {view.why[action] && <span className="text-ink-soft">{view.why[action]}</span>}
        {asking === action && !view.why[action] && <div className="flex w-full flex-wrap items-center gap-2">
          {action === 'courier' && <select value={courier} onChange={event => setCourier(event.target.value as SlipCarrier)} aria-label="New courier" className="rounded-pill bg-chip px-3 py-2 text-[13px] focus:outline-2 focus:outline-ink">
            <option value="">Pick a courier</option>{view.choices.map(choice => <option key={choice.id} value={choice.id}>{choice.name}</option>)}
          </select>}
          <span>{question(action, view)}</span>
          <button type="button" className={`${pill} bg-ink text-white`} disabled={busy || (action === 'courier' && !courier)} onClick={() => act(action)}>Yes, {NAME[action].toLowerCase()}</button>
          <button type="button" className={`${pill} bg-chip text-ink`} disabled={busy} onClick={() => setAsking(null)}>No</button>
        </div>}
      </li>)}</ul>
    </div>}
  </section>
}
