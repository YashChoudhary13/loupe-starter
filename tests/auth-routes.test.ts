import { NextRequest } from 'next/server'
import { describe, expect, it, vi } from 'vitest'
const SECRET = 'a'.repeat(64)
const jar = vi.hoisted(() => new Map<string, { value: string }>()) // the cookies the browser sends; empty unless a test fills it
vi.mock('server-only', () => ({}))
vi.mock('next/headers', () => ({ cookies: async () => jar }))
vi.mock('@/lib/env', () => ({ serverEnv: { authSessionSecret: 'a'.repeat(64), authBaseUrl: 'https://qimati-eng.site' } }))
vi.mock('@/lib/auth/authorize', async importOriginal => ({
  ...(await importOriginal<typeof import('@/lib/auth/authorize')>()),
  currentOperator: async () => null,
  findActiveAppUser: async (email: string) => ({ id: 'u1', email, name: null, role: 'admin' }),
  touchLastSeen: async () => {},
  googleOAuthConfig: () => ({ clientId: 'x.apps.googleusercontent.com', clientSecret: 's', redirectUri: 'https://qimati-eng.site/api/auth/google/callback' }),
}))
vi.mock('@/lib/auth/google', async importOriginal => ({ ...(await importOriginal<typeof import('@/lib/auth/google')>()), exchangeCodeForIdentity: async () => ({ email: 'owner@example.com' }) }))
vi.mock('@/lib/supabase/server', () => ({ supabaseServer: () => ({ from: () => ({ insert: async () => ({ error: null }) }) }) }))
import { GET as callback } from '@/app/api/auth/google/callback/route'
import { GET as start } from '@/app/api/auth/google/start/route'
import { POST as signout } from '@/app/api/auth/signout/route'
import { decodeSignedValue, OAUTH_COOKIE, SESSION_COOKIE } from '@/lib/auth/session'

const startOn = (host: string) => start(new NextRequest(`https://${host}/api/auth/google/start`, { headers: { host } }))
describe('sign-in start', () => {
  it('records the face whose host started the sign-in, in a domain cookie', async () => {
    const response = await startOn('qc.qimati-eng.site')
    expect(response.headers.get('location')).toContain('accounts.google.com')
    const cookie = response.cookies.get(OAUTH_COOKIE)
    expect(cookie?.domain).toBe('.qimati-eng.site')
    expect(decodeSignedValue<{ face?: string }>(SECRET, cookie?.value)?.face).toBe('qc')
  })
  it('records no face for a host outside the platform', async () => {
    const cookie = (await startOn('evil.example')).cookies.get(OAUTH_COOKIE)
    expect(decodeSignedValue<{ face?: string }>(SECRET, cookie?.value)?.face).toBeUndefined()
  })
  it('carries a same-site next path in the cookie and drops anything else', async () => {
    const next = async (value: string) => {
      const host = 'ship.qimati-eng.site'
      const response = await start(new NextRequest(`https://${host}/api/auth/google/start?next=${encodeURIComponent(value)}`, { headers: { host } }))
      return decodeSignedValue<{ next?: string }>(SECRET, response.cookies.get(OAUTH_COOKIE)?.value)?.next
    }
    expect(await next('/dispatch/print?auto')).toBe('/dispatch/print?auto')
    expect(await next('//evil.example/x')).toBeUndefined()
    expect(await next('https://evil.example')).toBeUndefined()
    expect(await next('/x\\evil')).toBeUndefined()
  })
})
describe('sign-in for the SEO page', () => {
  const faceOf = async (query: string) => {
    const host = 'loupe.qimati-eng.site'
    const response = await start(new NextRequest(`https://${host}/api/auth/google/start${query}`, { headers: { host } }))
    return decodeSignedValue<{ face?: string }>(SECRET, response.cookies.get(OAUTH_COOKIE)?.value)?.face
  }
  it('is remembered when the SEO page asks for it, and nothing else can be asked for', async () => {
    expect(await faceOf('?for=seo')).toBe('seo')
    expect(await faceOf('')).toBe('loupe')
    expect(await faceOf('?for=evil.example')).toBe('loupe')
    expect(await faceOf('?for=https%3A%2F%2Fevil.example')).toBe('loupe')
  })
})
describe('sign-in for Visits (D245)', () => {
  /** The whole way round: the button's link on Loupe's host, Google's yes, and the answer that sends the browser on. */
  const signIn = async (query: string) => {
    const host = 'loupe.qimati-eng.site'
    const started = await start(new NextRequest(`https://${host}/api/auth/google/start${query}`, { headers: { host } }))
    jar.set(OAUTH_COOKIE, { value: started.cookies.get(OAUTH_COOKIE)!.value })
    const state = new URL(started.headers.get('location')!).searchParams.get('state')
    const back = await callback(new NextRequest(`https://${host}/api/auth/google/callback?code=once&state=${state}`, { headers: { host } }))
    return { name: decodeSignedValue<{ face?: string }>(SECRET, jar.get(OAUTH_COOKIE)!.value)?.face, to: back.headers.get('location'), session: back.cookies.get(SESSION_COOKIE) }
  }
  it('ends on Visits, with a session that counts there too', async () => {
    const { name, to, session } = await signIn('?for=visits')
    expect(name).toBe('visits'); expect(to).toBe('https://visits.qimati-eng.site/')
    expect(session?.value).toBeTruthy(); expect(session?.domain).toBe('.qimati-eng.site')
  })
  it('leaves the SEO page and a plain sign-in where they were', async () => {
    expect(await signIn('?for=seo')).toMatchObject({ name: 'seo', to: 'https://seo.qimati-eng.site/' })
    expect(await signIn('')).toMatchObject({ name: 'loupe', to: 'https://loupe.qimati-eng.site/' })
  })
  it.each(['https://evil.example', 'https%3A%2F%2Fevil.example', '//evil.example', 'visits.evil.example', '__proto__', 'constructor', 'VISITS', '', 'visits&for=visits', 'visits&for=https://evil.example', 'https://evil.example&for=visits', 'seo&for=visits'])('for=%s is not a name of ours: the sign-in ends on the face it started from', async asked => {
    expect(await signIn(`?for=${asked}`)).toMatchObject({ name: 'loupe', to: 'https://loupe.qimati-eng.site/' })
  })
  it.each([
    ['//evil.example', '/'], ['/\\evil.example', '/'], ['/\\\\evil.example', '/'], ['/%5Cevil.example', '/'], ['https://evil.example', '/'], ['%2F%2Fevil.example', '/'], ['/%09/evil.example', '/'],
    ['/%255Cevil.example', '/%5Cevil.example'], ['/.//evil.example', '//evil.example'], ['/@evil.example', '/@evil.example'], // odd, but paths on Visits all the same
  ])('next=%s cannot leave Visits', async (next, path) => {
    expect((await signIn(`?for=visits&next=${next}`)).to).toBe(`https://visits.qimati-eng.site${path}`)
  })
})
describe('sign-out', () => {
  it('clears the domain cookie and the old host-only cookie, then returns to the home sign-in', async () => {
    const response = await signout()
    expect(response.status).toBe(303); expect(response.headers.get('location')).toBe('https://qimati-eng.site/login')
    const cookies = response.headers.getSetCookie()
    expect(cookies.some(c => c.startsWith('loupe_session=') && /domain=\.qimati-eng\.site/i.test(c) && /max-age=0/i.test(c))).toBe(true)
    expect(cookies.some(c => c.startsWith('loupe_session=') && !/domain=/i.test(c) && /max-age=0/i.test(c))).toBe(true)
  })
})
