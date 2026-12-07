import { CUTOFF_IST, istMinutes } from '@/lib/slips/auto'
export const istDay = (at: Date = new Date()): string => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(at)
/** R0, R8.3: placed 16:31 IST one day to 16:30 the next → the second day. */
export function windowDay(createdAt: string | Date): string {
  const at = new Date(createdAt)
  return istMinutes(at) > CUTOFF_IST ? istDay(new Date(at.getTime() + 86_400_000)) : istDay(at)
}
