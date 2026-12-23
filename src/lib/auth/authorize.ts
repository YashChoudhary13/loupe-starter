import 'server-only'

import { cookies } from 'next/headers'
import { redirect } from 'next/navigation'
import { cache } from 'react'

import { RETURN_SITES } from '@/lib/faces/faces'
import { serverEnv } from '@/lib/env'
import { supabaseServer } from '@/lib/supabase/server'

import type { GoogleOAuthConfig } from './google'
import { readSession, SESSION_COOKIE, type SessionPayload } from './session'

/**
 * Who is allowed in, decided on the server, on every request.
 *
 * Two gates, and they are different things:
 *
 *   1. the signed cookie says which `app_users` row signed in;
 *   2. that row is READ BACK from the database and must still be active.
 *
 * The second gate is the one that matters. Trusting the cookie's own `role` and
 * `email` would mean a deactivated operator keeps working until their session
 * happens to expire, and it would make the cookie an authority rather than a
 * claim. `app_users` is the authorisation rule (CLAUDE.md), so `app_users` is
 * what gets asked.
 *
 * Note there is no `ALLOWED_EMAIL_DOMAIN` check anywhere. That is deliberate and
 * documented: the only admin is a gmail.com address, and a domain check would
 * lock them out.
 */

export interface Operator {
  readonly id: string
  readonly email: string
  readonly name: string | null
  readonly role: 'admin' | 'operator'
}

/** What the audit trail records as `events.actor` — never a browser-supplied name. */
export function actorFor(operator: Operator): string {
  return operator.email
}

export function googleOAuthConfig(): GoogleOAuthConfig {
  return {
    clientId: serverEnv.googleOAuthClientId,
    clientSecret: serverEnv.googleOAuthClientSecret,
    redirectUri: `${serverEnv.authBaseUrl}/api/auth/google/callback`,
  }
}

interface AppUserRow {
  id: string
  email: string
  name: string | null
  role: 'admin' | 'operator'
  active: boolean
}

/**
 * The allowlist lookup. Exact email match on an active row — not a domain, not a
 * prefix, not a pattern.
 */
export async function findActiveAppUser(email: string): Promise<Operator | null> {
  const normalised = email.trim().toLowerCase()
  if (!normalised) return null

  const { data, error } = await supabaseServer()
    .from('app_users')
    .select('id, email, name, role, active')
    .eq('email', normalised)
    .eq('active', true)
    .maybeSingle<AppUserRow>()

  if (error) throw new Error(`app_users lookup failed: ${error.message}`)
  if (!data) return null
  return { id: data.id, email: data.email, name: data.name, role: data.role }
}

export async function findActiveAppUserById(id: string): Promise<Operator | null> {
  const { data, error } = await supabaseServer()
    .from('app_users')
    .select('id, email, name, role, active')
    .eq('id', id)
    .eq('active', true)
    .maybeSingle<AppUserRow>()

  if (error) throw new Error(`app_users lookup failed: ${error.message}`)
  if (!data) return null
  return { id: data.id, email: data.email, name: data.name, role: data.role }
}

export async function touchLastSeen(id: string): Promise<void> {
  const { error } = await supabaseServer()
    .from('app_users')
    .update({ last_seen_at: new Date().toISOString() })
    .eq('id', id)
  // Best effort: a failed timestamp must not cost somebody their session.
  if (error) console.warn(`app_users.last_seen_at not updated for ${id}: ${error.message}`)
}

export function sessionFromCookie(raw: string | undefined): SessionPayload | null {
  return readSession(serverEnv.authSessionSecret, raw)
}

/**
 * The signed-in operator, or null. Never throws on a bad cookie — that is a
 * sign-out.
 *
 * Wrapped in React's `cache()`, which memoises **per server request**, not
 * across requests. One page render can authorise several times — the page
 * itself, then any server component or action it fans out to — and each of
 * those was a separate round trip to a database in another region. This
 * collapses them into one lookup per request.
 *
 * What it deliberately does NOT do is make authorisation stickier: the memo
 * dies with the request, so the `active = true` check still runs afresh on the
 * operator's very next request. Deactivating someone still takes effect
 * immediately (D44), which is the property that matters.
 */
export const currentOperator = cache(async function currentOperator(): Promise<Operator | null> {
  const jar = await cookies()
  const session = sessionFromCookie(jar.get(SESSION_COOKIE)?.value)
  if (!session) return null
  return findActiveAppUserById(session.uid)
})

/** Where to come back to after sign-in, or null: a path on this site (one leading slash, no scheme, host, backslash or
 * control character), or a full address on one of `RETURN_SITES` (D231), so `next` can never send anyone off the platform. */
export function safeNext(value: string | string[] | null | undefined): string | null {
  if (typeof value !== 'string' || !/^[\x21-\x5b\x5d-\x7e]+$/.test(value)) return null
  if (/^\/(?!\/)/.test(value)) return value
  return RETURN_SITES.some(site => value === site || value.startsWith(`${site}/`)) ? value : null
}

/** For pages. Sends an unauthenticated visitor to the sign-in screen, and back to `next` afterwards. */
export async function requireOperator(next?: string): Promise<Operator> {
  const operator = await currentOperator()
  if (!operator) redirect(safeNext(next) ? `/login?next=${encodeURIComponent(next!)}` : '/login')
  return operator
}

/**
 * For pages: the sign-in check and the page's reads, side by side (D174).
 *
 * `await requireOperator()` followed by the reads put one database round trip in front of every screen. Here the
 * signed cookie is checked first, which needs no network: without a good one this redirects and `load` never runs.
 * With one, the `app_users` row check and `load` go out together.
 *
 * What does not change (D44): the row check runs on every request, and its answer comes first. Whatever `load`
 * returned or threw, a deactivated operator is redirected on this very request and sees none of it. The one new
 * thing such a person can cause is the reads themselves, which answer to nobody.
 */
export async function requireOperatorWith<T>(load: () => Promise<T>, next?: string): Promise<T> {
  const jar = await cookies()
  if (!sessionFromCookie(jar.get(SESSION_COOKIE)?.value)) await requireOperator(next)
  const reads = load()
  reads.catch(() => {}) // reported below, and only to an operator
  await requireOperator(next)
  return reads
}

export class NotAuthorisedError extends Error {
  constructor() {
    super('Your session has ended. Sign in again to continue.')
    this.name = 'NotAuthorisedError'
  }
}

/**
 * For server actions and route handlers.
 *
 * Every mutation calls this. A server action is a public POST endpoint with a
 * generated name — it is not protected by the page that renders its button, so
 * "the console checked already" is not a check.
 */
export async function requireOperatorForAction(): Promise<Operator> {
  const operator = await currentOperator()
  if (!operator) throw new NotAuthorisedError()
  return operator
}

/**
 * The signed-in operator's id from the signed cookie alone — no app_users round trip.
 * ONLY for callers whose next step is a database routine that itself refuses an inactive
 * actor (qc_command raises 42501 unless app_users.active). Deactivation therefore still
 * takes effect on the very next request (D44); this just stops paying for the same check twice.
 */
export async function requireOperatorIdForAction(): Promise<{ readonly id: string }> {
  const jar = await cookies()
  const session = sessionFromCookie(jar.get(SESSION_COOKIE)?.value)
  if (!session) throw new NotAuthorisedError()
  return { id: session.uid }
}
