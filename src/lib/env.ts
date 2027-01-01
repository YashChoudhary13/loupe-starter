import 'server-only'
import { istDay } from './flow/day'
import { guardStops } from './flow/owner-stop'

import { validatedSessionSecret } from '@/lib/auth/session'
import { validatedCronSecret } from '@/lib/cron/secret'
import type { DelhiveryOneConfig } from '@/lib/couriers/delhivery'

/**
 * Server-side environment access.
 *
 * `import 'server-only'` is the first line on purpose: if any client component
 * ever reaches this module — directly or through a transitive import — the build
 * fails with a hard error instead of quietly shipping a secret to the browser.
 * CLAUDE.md hard rule 7.
 *
 * Client-safe values are NOT read through here. They are read from
 * process.env.NEXT_PUBLIC_* at their point of use so Next.js can inline them.
 */

function required(key: string): string {
  const value = process.env[key]?.trim()
  if (!value) {
    throw new Error(
      `Missing required environment variable ${key}. ` +
        `Copy .env.local.example to .env.local and fill it in.`,
    )
  }
  return value
}

export const serverEnv = {
  /** Supabase REST endpoint. Not a secret, but read here for a single source of truth. */
  get supabaseUrl(): string {
    return required('NEXT_PUBLIC_SUPABASE_URL')
  },

  /**
   * Full-access key. Bypasses Row Level Security. Never log it, never return it
   * from a route handler, never put it in a prop.
   */
  get supabaseServiceRoleKey(): string {
    return required('SUPABASE_SERVICE_ROLE_KEY')
  },

  /** Shared secret accepted by server-side cron routes. */
  get cronSecret(): string {
    return validatedCronSecret(process.env.CRON_SECRET)
  },

  /** Stable deployed origin used when provisioning external cron callers. */
  get cronBaseUrl(): string {
    return required('CRON_BASE_URL')
  },

  /** The office print relay's system door (D157). Both empty = office printing off, labels print from the browser. */
  get printRelayUrl(): string {
    return (process.env.PRINT_RELAY_URL ?? '').trim().replace(/\/+$/, '')
  },
  get printRelayToken(): string {
    return (process.env.PRINT_RELAY_TOKEN ?? '').trim()
  },
  /** D219: whole minutes before auto print takes a new order. */
  get printBufferMin(): number {
    const value = (process.env.PRINT_BUFFER_MIN ?? '').trim()
    return /^\d+$/.test(value) && Number.isSafeInteger(Number(value)) ? Number(value) : 0
  },
  /** D212: on only for exactly `on` (and the relay above set): a batch is printed, and its orders In progress, once the
   * office PC's watcher says the printer printed it, not when the page hands it to the browser's print. */
  get paperWatch(): boolean {
    return process.env.PAPER_WATCH === 'on'
  },
  /** D239: who prints new slips by themselves. `agent` only for exactly that word: the timed job makes a PDF and the office
   * PC's print agent prints it; anything else = the office PC's Chrome window (?auto), as before. Read it through
   * `agentPrintOn`, which also asks for the relay and the paper watch. */
  get autoPrintVia(): 'chrome' | 'agent' {
    return (process.env.AUTO_PRINT_VIA ?? '').trim() === 'agent' ? 'agent' : 'chrome'
  },
  /** D246: what the print alarm on the Canada server shows to read `/api/print-health`; empty = the page is closed. */
  get printHealthToken(): string {
    return (process.env.PRINT_HEALTH_TOKEN ?? '').trim()
  },
  /** D239: the browser that turns a slip page into a PDF. */
  get chromeBin(): string {
    return (process.env.CHROME_BIN ?? '').trim() || 'google-chrome-stable'
  },
  /** Additional active app_users account for the Change a parcel panel only. */
  get parcelOperatorId(): string | null {
    return process.env.PARCEL_OPERATOR_ID?.trim() || null
  },
  get ownerCancel(): boolean {
    return guardStops()
  },
  get allowOwnerCancel(): boolean {
    return process.env.OWNER_CANCEL === 'on'
  },
  /** D217: fulfilment from the courier's scan. `on` fulfils plain parcels the courier proved picked up; `shadow` decides and
   * alerts the team. A dated X pilot expires to shadow at IST midnight. */
  get autoFulfil(): 'off' | 'shadow' | 'pilot' | 'on' {
    const value = (process.env.AUTO_FULFIL ?? '').trim()
    if (/^dtdc-x:\d{4}-\d{2}-\d{2}$/.test(value)) return value === 'dtdc-x:' + istDay() ? 'pilot' : 'shadow'
    return value === 'on' || value === 'shadow' ? value : 'off'
  },

  /** Delhivery's API token, asked for pin-code serviceability on packing slips (D162). Empty = Delhivery is not
   * asked: a pin DTDC flags still prints DTDC and a pin DTDC does not serve prints CHECK COURIER. */
  get delhiveryApiKey(): string {
    return (process.env.DELHIVERY_API_KEY ?? '').trim()
  },
  /** DTDC's Shipsy API for booking a parcel when its slip prints (D184): the account's api-key, customer code, service
   * (as DTDC enabled it, e.g. PRIORITY) and the ten-digit sender phone. Any one empty = no booking; slips print as before. */
  get dtdc(): { apiKey: string; customerCode: string; serviceType: string; senderPhone: string } {
    const read = (name: string) => (process.env[name] ?? '').trim()
    return { apiKey: read('DTDC_API_KEY'), customerCode: read('DTDC_CUSTOMER_CODE'), serviceType: read('DTDC_SERVICE_TYPE'), senderPhone: read('DTDC_SENDER_PHONE').replace(/\D/g, '').slice(-10) }
  },
  /** Delhivery booking at print (D194, design 2.4 points 19 and 31): on only for exactly `on`, read through `canBook`. The
   * key above is on the server for the pin check already, so without this switch a deploy alone would start paid
   * bookings. Off: new Delhivery slips print naming the courier with no number, as before; numbers already booked are
   * still cancelled and tracked, and the wallet check reads either way. */
  get delhiveryBooking(): boolean {
    return process.env.DELHIVERY_BOOKING === 'on'
  },
  /** D216: Loupe books the next working day's Delhivery pickup itself (the wallet cron) and the 12:00 check asks about the
   * parcels still in the office; on only for exactly `on`. Off: the "Delhivery pickup booked today" button, as before. */
  get delhiveryPickup(): boolean {
    return process.env.DELHIVERY_PICKUP === 'on'
  },
  /** Delhivery One's MCP gateway, read only for the prepaid wallet (D194, R2.5): the six D1_* values of the owner's
   * DELHIVERY_MCP.json, D1_USER_EMAIL optional. Any of the six empty, or a URL not on https = null, the wallet is not read. */
  get delhiveryOne(): DelhiveryOneConfig | null {
    const read = (name: string) => (process.env[name] ?? '').trim()
    const one = { clientId: read('D1_CLIENT_ID'), clientSecret: read('D1_CLIENT_SECRET'), authUrl: read('D1_AUTH_URL'), realm: read('D1_REALM'), clientCms: read('D1_CLIENT_CMS'), mcpUrl: read('D1_MCP_URL'), userEmail: read('D1_USER_EMAIL') }
    return one.clientId && one.clientSecret && one.realm && one.clientCms && one.authUrl.startsWith('https://') && one.mcpUrl.startsWith('https://') ? one : null
  },
  /** Phone numbers, comma-separated, of customers whose every parcel goes by Delhivery (owner, 2026-11-25). Raw text; the slips route normalises it. */
  get delhiveryPhones(): string {
    return (process.env.DELHIVERY_PHONES ?? '').trim()
  },

  /** Shared secret the vision worker presents to /api/worker/* (D111). */
  get workerSecret(): string {
    return validatedCronSecret(process.env.WORKER_SECRET)
  },

  /** Shared secret the WhatsApp bot (n8n) presents to /api/qc/shortages (D128). Same 64-hex shape as the other machine credentials. */
  get qcBotSecret(): string {
    return validatedCronSecret(process.env.QC_BOT_SECRET)
  },

  /** Shared secret Claude presents to /api/agent/images when it delivers finished product images (D142). 64 hex, like the others. */
  get agentSecret(): string {
    return validatedCronSecret(process.env.AGENT_SECRET)
  },

  /** Shared secret Qimati Saathi presents to /api/agent/saathi: parcel state and raw product photographs, read only (D244). 64 hex. */
  get saathiSecret(): string {
    return validatedCronSecret(process.env.SAATHI_SECRET)
  },

  /** Colour re-rank weight for identify search: 1.0 = pure cosine (off), lower gives
   * colour more say. Off by default until tuned on real photos (docs/COLOUR-RERANK.md). */
  get matchColourAlpha(): number {
    const raw = Number.parseFloat(process.env.MATCH_COLOUR_ALPHA ?? '1')
    return Number.isFinite(raw) ? Math.min(1, Math.max(0, raw)) : 1
  },

  /** The Home assistant's chat model is reached on the Claude API directly (D149), with a key issued for this one use. */
  get homeClaudeApiKey(): string {
    return required('HOME_CLAUDE_API_KEY')
  },

  /** Private Cloudflare R2 S3-compatible endpoint and credentials. */
  get r2Endpoint(): string {
    return required('R2_ENDPOINT')
  },
  get r2AccessKeyId(): string {
    return required('R2_ACCESS_KEY_ID')
  },
  get r2SecretAccessKey(): string {
    return required('R2_SECRET_ACCESS_KEY')
  },
  get r2Bucket(): string {
    return required('R2_BUCKET')
  },

  /**
   * Google sign-in (Phase 4). The secret is exchanged server-to-server for an ID
   * token; nothing here is ever inlined into a client bundle, and
   * `npm run verify:isolation` proves it.
   */
  get googleOAuthClientId(): string {
    return required('GOOGLE_OAUTH_CLIENT_ID')
  },
  get googleOAuthClientSecret(): string {
    return required('GOOGLE_OAUTH_CLIENT_SECRET')
  },

  /** Signs the console session cookie. 32 random bytes as 64 hex characters. */
  get authSessionSecret(): string {
    return validatedSessionSecret(process.env.AUTH_SESSION_SECRET)
  },

  /**
   * The origin the console is actually served from, without a trailing slash.
   *
   * Configured, never derived from the request's Host header. The redirect URI
   * has to match what is registered on the OAuth client exactly, so guessing it
   * from a header both breaks sign-in on a proxy and turns a forged Host into a
   * way to point the redirect somewhere else.
   */
  get authBaseUrl(): string {
    return required('AUTH_BASE_URL').replace(/\/+$/, '')
  },
} as const
