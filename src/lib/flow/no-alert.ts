import type { AlertInput } from './types'

/** Where B's alerts go until package H's `raiseAlert` is merged (D192): nowhere but the server log. The lead swaps this one
 * import for `raiseAlert` in the slips route, the Print slips actions and the number-cancels cron. */
export const noAlert = async (input: AlertInput): Promise<void> => { console.warn('order-flow alert (no channel yet):', input.kind, input.key) }
