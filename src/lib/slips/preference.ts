import type { SlipOrder } from './types'

export const DOMESTIC = ['DTDC', 'Delhivery', 'Tirupati', 'Speed Post'] as const
export type Domestic = typeof DOMESTIC[number]
export const choiceLabel = (courier: Domestic) => courier === 'Speed Post' ? 'India Post' : courier
export const courierTags = (tags?: readonly string[]) => tags?.filter(tag => /^courier\s*:/i.test(tag.trim())) ?? []
export type CustomerChoice = { id: string; courier: Domestic | 'conflict' | null }

// A Shopify customer tag travels with the account even after a phone or address change.
// Unknown or contradictory courier tags require a decision before committing a label.
export function preference(orders: readonly SlipOrder[]): Domestic | 'conflict' | null {
  const choices = new Set<Domestic>()
  for (const order of orders) for (const tag of order.customer?.tags ?? []) {
    const match = /^courier\s*:\s*(.*)$/i.exec(tag.trim())
    if (!match) continue
    switch (match[1].toLowerCase()) {
      case 'delhivery': choices.add('Delhivery'); break
      case 'dtdc': choices.add('DTDC'); break
      case 'tirupati': choices.add('Tirupati'); break
      case 'india post': case 'speed post': choices.add('Speed Post'); break
      default: return 'conflict'
    }
  }
  return choices.size > 1 ? 'conflict' : [...choices][0] ?? null
}
