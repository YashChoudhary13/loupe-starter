import { lines } from './plan'
import type { SlipLine, SlipOrder } from './types'

/**
 * R1.11 (owner, 8 Dec 2026): bags are weighed in points, by the sub-category the product title ends with ("Jaipur Bags 001
 * (Tote Bag)"): a tote or sling bag 3, a hair tool bag (the owner's "Dyson bag") or a set of 3 pouches 1.5, a cosmetic
 * pouch 1; a coin pouch and jewellery 0. A parcel whose points pass 3 is too bulky for the X series: it goes as D tracking,
 * like a Delhi, NCR or Rajasthan parcel. Only the pieces still to send count. Pure: the watcher and the doors import it.
 */
const POINTS: Readonly<Record<string, number>> = { 'tote bag': 3, 'sling bag': 3, 'hair tool bag': 1.5, 'set of 3 pouches': 1.5, 'cosmetic pouch': 1 }
const kind = (title: string): string => title.match(/\(([^()]*)\)\s*$/)?.[1]?.trim().toLowerCase() ?? ''
export const bagPoints = (order: Pick<SlipOrder, 'lines'>): number => lines(order as SlipOrder).reduce((sum, line) => sum + (POINTS[kind(line.title)] ?? 0) * line.unfulfilledQuantity, 0)
/** The orders of one parcel together pass 3 points. */
export const bulky = (parcel: readonly Pick<SlipOrder, 'lines'>[]): boolean => parcel.reduce((sum, order) => sum + bagPoints(order), 0) > 3
/** D216 (owner, 16 Dec): a piece of a bag sub-category, a coin pouch too (0 points here, still a bag on the courier's paper). */
export const isBag = (line: Pick<SlipLine, 'title'>): boolean => Object.hasOwn(POINTS, kind(line.title)) || kind(line.title) === 'coin pouch'
