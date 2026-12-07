import 'server-only'
import type { AlertInput } from './types'

/**
 * The owner channel of the order-flow alerts (D198): the owner's Telegram bot. Loupe only sends with its token; the bot's
 * own process is untouched. The note follows the house style of the owner's bots (`ceo-bot/fmt.mjs`): the headline
 * sentence in bold, short bullets, a bold label before "Label: rest". Everything that comes from data is escaped.
 * The token is in the request URL only: never in a log, a stored note or an error.
 */
/** held = the bot's door counted it under its one-a-minute limit and names it in its next message: delivered, never resent. */
export interface ChannelOutcome { state: 'sent' | 'held' | 'waiting' | 'off' | 'failed'; note?: string }
export type Post = (url: string, init: RequestInit) => Promise<Response>
type Env = Record<string, string | undefined>

/** Hard rule 4: a timeout, 429 or 5xx is tried again; any other refusal is permanent. */
const retryable = (status: number): boolean => status === 408 || status === 429 || status >= 500
export const esc = (text: string): string => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
const MAX = 3800 // Telegram takes 4096 characters; the rest is room for the "more" line
export const TELEGRAM_WAIT_MS = 8000

export function telegramHtml(alert: Pick<AlertInput, 'headline' | 'lines' | 'orders'>): string {
  const bullets = (alert.lines ?? []).map(line => {
    const labelled = /^([A-Za-z][^:]{0,40}):\s+(.+)$/.exec(line)
    return labelled ? `• <b>${esc(labelled[1])}</b>: ${esc(labelled[2])}` : `• ${esc(line)}`
  })
  if (alert.orders?.length) bullets.push(`• <b>Orders</b>: ${alert.orders.map(order => `Qimati${order}`).join(', ')}`)
  let html = `<b>${esc(alert.headline)}</b>`
  for (const [at, bullet] of bullets.entries()) {
    if (html.length + bullet.length + 1 > MAX) { html += `\n• …and ${bullets.length - at} more`; break }
    html += `\n${bullet}`
  }
  return html
}

export async function sendTelegram(html: string, env: Env = process.env, post: Post = fetch): Promise<ChannelOutcome> {
  const token = env.ALERT_TELEGRAM_BOT_TOKEN?.trim() ?? '', chat = env.ALERT_TELEGRAM_CHAT_ID?.trim() ?? ''
  if (!/^\d+:[\w-]+$/.test(token) || !/^-?\d+$/.test(chat)) return { state: 'off', note: 'Telegram is not set up (ALERT_TELEGRAM_BOT_TOKEN, ALERT_TELEGRAM_CHAT_ID).' }
  try {
    const response = await post(`https://api.telegram.org/bot${token}/sendMessage`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ chat_id: chat, text: html, parse_mode: 'HTML' }), signal: AbortSignal.timeout(TELEGRAM_WAIT_MS) })
    if (response.ok) return { state: 'sent' }
    const answer = await response.json().catch(() => null) as { description?: unknown } | null
    const said = typeof answer?.description === 'string' ? `: ${answer.description.slice(0, 120)}` : ''
    return { state: retryable(response.status) ? 'waiting' : 'failed', note: `Telegram answered ${response.status}${said}` }
  } catch {
    return { state: 'waiting', note: 'Telegram did not answer.' }
  }
}
