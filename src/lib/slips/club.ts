// stub; package C owns it after
import type { CourierId } from '@/lib/couriers/types'
import { norm } from './plan'
import type { SlipOrder } from './types'
/** R0: same name, address, pincode and phone. */
export const personKey = (o: SlipOrder): string => [o.shippingAddress?.name, o.shippingAddress?.address1, o.shippingAddress?.zip, (o.shippingAddress?.phone ?? o.phone ?? '').replace(/\D/g, '').slice(-10)].map(norm).join('|')
export interface ClubMember { number: number; person: string; held: boolean; printedAt: string | null; printingNow: boolean; live: { courier: CourierId; number: string } | null; ridesOn: number | null; roll: boolean }
export type ParcelDecision =
  | { kind: 'book' }
  | { kind: 'ride'; on: number; cancel: readonly number[]; rebook: boolean }
  | { kind: 'ask'; older: number }
  | { kind: 'wait'; on: number }
export type DecideParcel = (self: ClubMember, group: readonly ClubMember[], now: Date, answers: Readonly<Record<number, 'here' | 'left'>>) => ParcelDecision
/** Stub: every order books its own number. Package C writes R3. */
export const decideParcel: DecideParcel = () => ({ kind: 'book' })
