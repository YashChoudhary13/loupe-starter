import { beforeEach, describe, expect, it, vi } from 'vitest'
const db = vi.hoisted(() => ({ calls: [] as { table: string; method: string; args: unknown[] }[], answer: { data: [] as unknown, error: null as unknown } }))
vi.mock('server-only', () => ({}))
vi.mock('@/lib/shopify/config', () => ({ shopifyConfig: () => ({ storeDomain: 'alerts-test.myshopify.com' }) }))
vi.mock('@/lib/supabase/server', () => ({ supabaseServer: () => ({ from: (table: string) => {
  const builder: Record<string, unknown> = {}
  for (const method of ['select', 'insert', 'upsert', 'update', 'eq', 'is', 'in', 'lte', 'order', 'limit']) builder[method] = (...args: unknown[]) => { db.calls.push({ table, method, args }); return builder }
  builder.maybeSingle = () => Promise.resolve(db.answer)
  builder.then = (resolve: (value: unknown) => unknown) => Promise.resolve(db.answer).then(resolve)
  return builder
} }) }))
import { clean, DOOR_WAIT_MS, LEASE_MS, raise, RESEND_LIMIT, RESEND_MINUTES, resendDue, resolve, settle, supabaseAlertStore, TELEGRAM_WAIT_MS, whatsappText, type AlertDeps, type AlertRow, type AlertStore } from '@/lib/flow/alerts'
import { telegramHtml } from '@/lib/flow/telegram'
import { ALERT_CHANNELS } from '@/lib/flow/types'

// --- fakes: an in-memory flow_alerts with the table's unique key and the claim's compare-and-set, a clock, the network ---

function memoryStore(): AlertStore & { rows: AlertRow[]; events: { id: string; event: string; detail: Record<string, unknown>; actor: string }[] } {
  const rows: AlertRow[] = [], events: { id: string; event: string; detail: Record<string, unknown>; actor: string }[] = []
  const copy = (row: AlertRow) => structuredClone(row)
  return {
    rows, events,
    async insert(alert) {
      if (rows.some(row => row.kind === alert.kind && row.key === alert.key)) return null
      const row: AlertRow = { ...structuredClone(alert), id: `00000000-0000-4000-8000-${String(rows.length + 1).padStart(12, '0')}`, sent: {}, created_at: new Date().toISOString(), sent_at: null, resolved_at: null, resolved_by: null, resolution: null, note: null }
      rows.push(row)
      return copy(row)
    },
    async claim(id, tries, now, leaseUntil) {
      await Promise.resolve() // let a second caller read the same row first
      const row = rows.find(r => r.id === id)
      if (!row || row.tries !== tries || !row.next_try_at || row.next_try_at > now || row.resolved_at) return false
      Object.assign(row, { tries: tries + 1, next_try_at: leaseUntil })
      return true
    },
    async save(id, tries, settled) { const row = rows.find(r => r.id === id); if (row && row.tries === tries) Object.assign(row, structuredClone(settled)) },
    async due(now, limit) { return rows.filter(row => !row.resolved_at && row.next_try_at && row.next_try_at <= now).slice(0, limit).map(copy) },
    async open(kinds) { return rows.filter(row => !row.resolved_at && kinds.includes(row.kind)).map(copy) },
    async get(id) { const row = rows.find(r => r.id === id); return row ? copy(row) : null },
    async resolve(id, resolution, by, note, at) {
      const row = rows.find(r => r.id === id)
      if (!row || row.resolved_at) return false
      Object.assign(row, { resolution, resolved_by: by, note, resolved_at: at, next_try_at: null })
      return true
    },
    async record(id, event, detail, actor) { events.push({ id, event, detail, actor }) },
  }
}

const TOKEN = '123456789:AAFakeTokenForTestsOnly_abcdefghijklmnop'
const ON = { ALERT_TELEGRAM_BOT_TOKEN: TOKEN, ALERT_TELEGRAM_CHAT_ID: '4242', BOT_WEBHOOK_SECRET: 'door-secret', BOT_MISSING_WEBHOOK_URL: 'https://bot.example.test/webhook/loupe-missing' }
const T0 = new Date('2026-12-07T10:00:00.000Z')
const later = (minutes: number) => new Date(T0.getTime() + minutes * 60_000)

let store: ReturnType<typeof memoryStore>, clock: Date, answers: Record<string, () => Response>, posts: { url: string; init: RequestInit }[]
const post = vi.fn(async (url: string, init: RequestInit) => {
  posts.push({ url, init })
  const host = new URL(url).host
  return (answers[host] ?? (() => new Response('{"ok":true,"sent":2}', { status: 200 })))()
})
const deps = (env: Record<string, string | undefined> = ON): AlertDeps => ({ store, env, post, now: () => clock })
const telegramPosts = () => posts.filter(p => p.url.startsWith('https://api.telegram.org/'))
const doorPosts = () => posts.filter(p => p.url.startsWith('https://bot.example.test/'))
const body = (p: { init: RequestInit }) => JSON.parse(String(p.init.body)) as Record<string, unknown>

beforeEach(() => { store = memoryStore(); clock = T0; answers = {}; posts = []; post.mockClear(); db.calls.length = 0; db.answer = { data: [], error: null } })

const mismatch = { kind: 'mismatch' as const, key: 'mismatch:gid://shopify/Fulfillment/77', headline: 'Qimati9801 left with a different number', lines: ['Assigned: X10000001', 'Fulfilled with: X10000002'], orders: [9801] }
const walletLow = { kind: 'wallet_low' as const, key: 'wallet_low:2026-12-07', headline: 'Delhivery wallet is Rs 840, below Rs 1,000' }
const courierDown = { kind: 'courier_down' as const, key: 'courier_down:DTDC:NO_SERIES_AVAILABLE:2026-12-07', headline: 'DTDC refuses bookings: no X numbers left', orders: [9801, 9802] }

describe('raiseAlert', () => {
  it('stores and sends at once; the same key again does nothing', async () => {
    expect(await raise(courierDown, deps())).toBe('raised')
    expect(await raise({ ...courierDown, headline: 'Said again' }, deps())).toBe('already')
    expect(store.rows).toHaveLength(1)
    expect(telegramPosts()).toHaveLength(1)
    expect(store.rows[0]).toMatchObject({ tries: 1, next_try_at: null, sent_at: T0.toISOString(), sent: { owner: { state: 'sent', at: T0.toISOString() } } })
    expect(store.events.map(e => e.event)).toEqual(['flow.alert_raised', 'flow.alert_attempt'])
  })
  it('sends the owner to Telegram and the wallet list to the bot door, each once', async () => {
    await raise(walletLow, deps())
    expect(telegramPosts()).toHaveLength(1)
    expect(doorPosts().map(body)).toEqual([{ list: 'wallet', text: 'Delhivery wallet is Rs 840, below Rs 1,000', key: 'wallet_low:wallet_low:2026-12-07' }])
  })
  it('a channel that is not set up is off and says so; the alert is still stored and nothing is sent', async () => {
    expect(await raise(walletLow, deps({}))).toBe('raised')
    expect(posts).toHaveLength(0)
    expect(store.rows[0]).toMatchObject({ next_try_at: null, sent_at: null, sent: { owner: { state: 'off', note: expect.stringMatching(/Telegram is not set up/) }, wallet: { state: 'off', note: expect.stringMatching(/WhatsApp is not set up/) } } })
    expect(await resendDue(deps({}))).toMatchObject({ due: 0 })
  })
  it('one channel off does not stop the other', async () => {
    await raise(walletLow, deps({ ...ON, ALERT_TELEGRAM_BOT_TOKEN: '' }))
    expect(store.rows[0].sent).toMatchObject({ owner: { state: 'off' }, wallet: { state: 'sent' } })
    expect(store.rows[0].sent_at).toBe(T0.toISOString())
  })
  it('a bad call or a database failure answers failed and never throws', async () => {
    expect(await raise({ ...courierDown, key: '  ' }, deps())).toBe('failed')
    expect(await raise({ ...courierDown, kind: 'nonsense' as never }, deps())).toBe('failed')
    store.insert = async () => { throw new Error('connection refused') }
    expect(await raise(courierDown, deps())).toBe('failed')
    expect(posts).toHaveLength(0)
  })
})

describe('resending (hard rule 4)', () => {
  it('sends again after 1, 2 and 5 minutes, then it is failed and shown', async () => {
    answers['api.telegram.org'] = () => new Response('{"ok":false,"description":"Bad Gateway"}', { status: 502 })
    await raise(courierDown, deps())
    expect(store.rows[0]).toMatchObject({ tries: 1, next_try_at: later(1).toISOString(), sent: { owner: { state: 'waiting', note: 'Telegram answered 502: Bad Gateway' } } })
    clock = later(0.5); expect(await resendDue(deps())).toMatchObject({ due: 0 })
    clock = later(1); await resendDue(deps())
    expect(store.rows[0]).toMatchObject({ tries: 2, next_try_at: later(3).toISOString() })
    clock = later(3); await resendDue(deps())
    expect(store.rows[0]).toMatchObject({ tries: 3, next_try_at: later(8).toISOString() })
    clock = later(8); expect(await resendDue(deps())).toEqual({ due: 1, tried: 1, sent: 0, failed: 1 })
    expect(store.rows[0]).toMatchObject({ tries: 4, next_try_at: null, sent_at: null, sent: { owner: { state: 'failed' } } })
    clock = later(60); expect(await resendDue(deps())).toMatchObject({ due: 0 })
    expect(telegramPosts()).toHaveLength(4)
    expect(store.events.filter(e => e.event === 'flow.alert_attempt').map(e => e.detail.tries)).toEqual([1, 2, 3, 4])
  })
  it('goes as soon as the channel answers again', async () => {
    answers['api.telegram.org'] = () => new Response('', { status: 429 })
    await raise(courierDown, deps())
    delete answers['api.telegram.org']
    clock = later(1); expect(await resendDue(deps())).toEqual({ due: 1, tried: 1, sent: 1, failed: 0 })
    expect(store.rows[0]).toMatchObject({ tries: 2, next_try_at: null, sent_at: later(1).toISOString() })
  })
  it('a permanent refusal is failed at once, without resends', async () => {
    answers['api.telegram.org'] = () => new Response('{"ok":false,"description":"Bad Request: chat not found"}', { status: 400 })
    await raise(courierDown, deps())
    expect(store.rows[0]).toMatchObject({ next_try_at: null, sent: { owner: { state: 'failed', note: 'Telegram answered 400: Bad Request: chat not found' } } })
  })
  it('a resend sends only the channel still waiting', async () => {
    answers['bot.example.test'] = () => new Response('', { status: 503 })
    await raise(walletLow, deps())
    delete answers['bot.example.test']
    clock = later(1); await resendDue(deps())
    expect(telegramPosts()).toHaveLength(1); expect(doorPosts()).toHaveLength(2)
    expect(store.rows[0].sent).toMatchObject({ owner: { state: 'sent', at: T0.toISOString() }, wallet: { state: 'sent', at: later(1).toISOString() } })
  })
  it('two cron calls at once try each alert once', async () => {
    answers['api.telegram.org'] = () => new Response('', { status: 500 })
    await raise(courierDown, deps())
    clock = later(1)
    const [a, b] = await Promise.all([resendDue(deps()), resendDue(deps())])
    expect(a.tried + b.tried).toBe(1); expect(telegramPosts()).toHaveLength(2)
  })
  it('a sender that died is taken over once its lease passes, and the last try is never a fifth', async () => {
    answers['api.telegram.org'] = () => new Response('', { status: 500 })
    await raise(courierDown, deps())
    Object.assign(store.rows[0], { tries: 2, next_try_at: later(3).toISOString() }) // claimed at 1 min, then the process died
    clock = later(2); expect(await resendDue(deps())).toMatchObject({ due: 0 })
    clock = later(3); await resendDue(deps())
    expect(store.rows[0].tries).toBe(3)
    Object.assign(store.rows[0], { tries: 4, next_try_at: later(10).toISOString(), sent: {} }) // the fourth try died too
    clock = later(10); expect(await resendDue(deps())).toEqual({ due: 1, tried: 0, sent: 0, failed: 1 })
    expect(store.rows[0]).toMatchObject({ tries: 4, next_try_at: null, sent: { owner: { state: 'failed', note: 'The sender stopped before it answered.' } } })
    expect(telegramPosts()).toHaveLength(2)
  })
  it('settle: what waits after the fourth try fails; off alone is not sent', () => {
    expect(settle({ owner: { state: 'waiting', at: 'x' } }, 4, T0)).toEqual({ sent: { owner: { state: 'failed', at: 'x' } }, next_try_at: null, sent_at: null })
    expect(settle({ owner: { state: 'off', at: 'x' } }, 1, T0).sent_at).toBeNull()
  })
})

describe('what leaves Loupe', () => {
  it('WhatsApp: only the bot door, bearer, body { list, text, key }, one line, no phone or email', async () => {
    await raise({ ...mismatch, headline: 'Qimati9801 left with a different number\nCustomer +91 98290 12345 asked', lines: [...mismatch.lines, 'Note: mail a.b@example.test or 09829012345'] }, deps())
    expect(posts.every(p => /^https:\/\/(api\.telegram\.org|bot\.example\.test)\//.test(p.url))).toBe(true)
    const [door] = doorPosts()
    expect(door.url).toBe('https://bot.example.test/webhook/loupe-alert')
    expect(new Headers(door.init.headers).get('authorization')).toBe('Bearer door-secret')
    expect(Object.keys(body(door))).toEqual(['list', 'text', 'key'])
    expect(body(door).key).toBe(`mismatch:${store.rows[0].key}`)
    const text = String(body(door).text)
    expect(body(door).list).toBe('team')
    expect(text).not.toMatch(/[\n\r\t]/); expect(text).not.toMatch(/ {2}/)
    expect(text).not.toMatch(/98290|9829012345|@/)
    expect(text).toContain('Qimati9801'); expect(text).toContain('X10000001'); expect(text).toContain('X10000002')
    expect(text).toBe('Qimati9801 left with a different number Customer [phone removed] asked; Assigned: X10000001; Fulfilled with: X10000002; Note: mail [email removed] or [phone removed]')
    expect(JSON.stringify(store.rows[0])).not.toMatch(/98290|example\.test/) // the stored row is clean too
    expect(telegramPosts()).toHaveLength(0) // mismatch goes to the team only
  })
  it('a Delhivery waybill or an order number is not taken for a phone number', () => {
    expect(whatsappText({ headline: 'Qimati9801 still in the office', lines: ['Delhivery: 12345678901234', 'DTDC: X98765432', 'Orders: 9801 9802 9803'] }))
      .toBe('Qimati9801 still in the office; Delhivery: 12345678901234; DTDC: X98765432; Orders: 9801 9802 9803')
  })
  it('the door address can be set on its own, and only https with a secret is on', async () => {
    await raise(walletLow, deps({ BOT_ALERT_WEBHOOK_URL: 'https://door.example.test/alert', BOT_WEBHOOK_SECRET: 's' }))
    expect(posts.map(p => p.url)).toEqual(['https://door.example.test/alert'])
    await raise({ ...walletLow, key: 'b' }, deps({ BOT_ALERT_WEBHOOK_URL: 'http://door.example.test/alert', BOT_WEBHOOK_SECRET: 's' }))
    await raise({ ...walletLow, key: 'c' }, deps({ BOT_ALERT_WEBHOOK_URL: 'https://door.example.test/alert' }))
    expect(await raise({ ...walletLow, key: 'd' }, deps({ BOT_MISSING_WEBHOOK_URL: 'https://', BOT_WEBHOOK_SECRET: 's' }))).toBe('raised')
    expect(posts).toHaveLength(1)
    expect(store.rows[2].sent.wallet).toMatchObject({ state: 'off' })
    expect(store.rows[3].sent.wallet).toMatchObject({ state: 'off' })
  })
  it('the door\'s long text is cut to one line of at most 400 characters', () => {
    const text = whatsappText({ headline: 'a'.repeat(300), lines: ['b'.repeat(300)] })
    expect(text.length).toBe(400); expect(text.endsWith('…')).toBe(true)
  })
  it('the door\'s text: non-empty, no line break, tab or other control character, no run of spaces, within 500', async () => {
    await raise({ ...walletLow, headline: 'Delhivery\twallet\r\nlow\u0007\u001b[31m  Rs 840\u2028now\u0000', lines: ['   ', 'Check\u0085today'] }, deps())
    const text = String(body(doorPosts()[0]).text)
    expect(text).toBe('Delhivery wallet low [31m Rs 840 now; Check today')
    expect(text).not.toMatch(/[\p{Cc}\u2028\u2029]/u); expect(text).not.toMatch(/ {2}/)
    expect(text.length).toBeGreaterThan(0); expect(text.length).toBeLessThanOrEqual(500)
  })
  it('the door address replaces loupe-missing with loupe-alert, trailing slash kept; any other missing-door address is off', async () => {
    await raise(walletLow, deps({ BOT_MISSING_WEBHOOK_URL: 'https://bot.example.test/webhook/loupe-missing/', BOT_WEBHOOK_SECRET: 's' }))
    expect(posts.map(p => p.url)).toEqual(['https://bot.example.test/webhook/loupe-alert/'])
    await raise({ ...walletLow, key: 'b' }, deps({ BOT_MISSING_WEBHOOK_URL: 'https://bot.example.test/webhook/other', BOT_WEBHOOK_SECRET: 's' }))
    expect(posts).toHaveLength(1); expect(store.rows[1].sent.wallet).toMatchObject({ state: 'off' })
  })
  it('Telegram: the house note, HTML escaped, sent with parse_mode HTML to the owner\'s chat', async () => {
    await raise({ kind: 'cancel_failed', key: 'cancel_failed:X10000001', headline: 'DTDC <refused> the cancel of X10000001 & more', lines: ['Order: Qimati9801 <b>', 'tried 24 times in 2 h'], orders: [9801] }, deps())
    const [message] = telegramPosts()
    expect(message.url).toBe(`https://api.telegram.org/bot${TOKEN}/sendMessage`)
    expect(body(message)).toEqual({ chat_id: '4242', parse_mode: 'HTML', text: [
      '<b>DTDC &lt;refused&gt; the cancel of X10000001 &amp; more</b>',
      '• <b>Order</b>: Qimati9801 &lt;b&gt;',
      '• tried 24 times in 2 h',
      '• <b>Orders</b>: Qimati9801',
    ].join('\n') })
  })
  it('Telegram: a long list is cut on a line, never inside a tag', () => {
    const html = telegramHtml({ headline: 'Many', lines: Array.from({ length: 200 }, (_, i) => `Line ${i}: ${'x'.repeat(40)}`) })
    expect(html.length).toBeLessThan(4096)
    expect(html).toMatch(/\n• …and \d+ more$/)
    expect(html.match(/<b>/g)?.length).toBe(html.match(/<\/b>/g)?.length)
  })
  it('the token never reaches a stored note, an event or a log', async () => {
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {})
    answers['api.telegram.org'] = () => { throw new TypeError(`fetch failed for https://api.telegram.org/bot${TOKEN}/sendMessage`) }
    await raise(courierDown, deps())
    expect(store.rows[0].sent.owner).toMatchObject({ state: 'waiting', note: 'Telegram did not answer.' })
    expect(JSON.stringify([store.rows, store.events, logged.mock.calls])).not.toContain('AAFakeToken')
    logged.mockRestore()
  })
})

describe('the bot door\'s answers', () => {
  const door = (status: number, answer: unknown) => { answers['bot.example.test'] = () => new Response(answer === undefined ? '' : JSON.stringify(answer), { status }) }
  const after = async () => { clock = later(1); await resendDue(deps()); clock = later(3); await resendDue(deps()) }
  it('200 sent: delivered, the count recorded, never resent', async () => {
    door(200, { ok: true, sent: 2, held: false, failed: 0 })
    await raise(walletLow, deps()); await after()
    expect(doorPosts()).toHaveLength(1)
    expect(store.rows[0]).toMatchObject({ next_try_at: null, sent_at: T0.toISOString(), sent: { wallet: { state: 'sent', note: 'WhatsApp accepted both messages.' } } })
  })
  it.each([{ok:true, sent:0, held:true}, {ok:true, sent:0}, {ok:true, sent:1}, {ok:true, sent:2, failed:1}, {}])('incomplete WhatsApp receipt %j stays pending', async answer => {
    door(200, answer)
    await raise(walletLow, deps()); await after()
    expect(doorPosts()).toHaveLength(3)
    expect(store.rows[0]).toMatchObject({ next_try_at: later(8).toISOString(), sent_at: null, sent: { wallet: { state: 'waiting' } } })
    expect(store.events.find(e => e.event === 'flow.alert_attempt')?.detail.channels).toEqual({ owner: 'sent', wallet: 'waiting' })
  })
  it('400: refused for good with the door\'s error; 403: the secret, refused for good', async () => {
    door(400, { ok: false, error: 'text has a line break' })
    await raise(walletLow, deps())
    door(403, undefined)
    await raise({ ...walletLow, key: 'second' }, deps()); await after()
    expect(doorPosts()).toHaveLength(2)
    expect(store.rows[0]).toMatchObject({ next_try_at: null, sent_at: null, sent: { wallet: { state: 'failed', note: 'The WhatsApp bot answered 400: text has a line break.' } } })
    expect(store.rows[1].sent.wallet).toEqual({ state: 'failed', note: 'The WhatsApp bot refused Loupe\'s secret (403).', at: T0.toISOString() })
  })
  it('502, 503, no answer and a timeout are resent on the bounded schedule', async () => {
    for (const [key, answer] of [['a', () => new Response('{"ok":false}', { status: 502 })], ['b', () => new Response('', { status: 503 })], ['c', () => { throw new TypeError('fetch failed') }], ['d', () => { throw new DOMException('The operation timed out.', 'TimeoutError') }]] as const) {
      answers['bot.example.test'] = answer
      await raise({ ...walletLow, key }, deps())
    }
    expect(store.rows.map(row => [row.sent.wallet?.state, row.next_try_at])).toEqual(Array(4).fill(['waiting', later(1).toISOString()]))
    delete answers['bot.example.test']
    clock = later(1); expect(await resendDue(deps())).toEqual({ due: 4, tried: 4, sent: 4, failed: 0 })
  })
  it('a 200 that says ok: false needs another attempt', async () => {
    door(200, { ok: false, error: 'no list' })
    await raise(walletLow, deps()); await after()
    expect(doorPosts()).toHaveLength(3); expect(store.rows[0].sent.wallet).toMatchObject({ state: 'waiting' })
  })
})

describe('resolving (R6.6) and the red lists', () => {
  it('marks once, records who, stops resends and leaves the open list', async () => {
    answers['api.telegram.org'] = () => new Response('', { status: 500 })
    await raise({ kind: 'still_in_office', key: 'still_in_office:9801', headline: 'Qimati9801 booked 2 days ago and still in the office', orders: [9801] }, deps())
    const id = store.rows[0].id
    expect(await store.open(['still_in_office'])).toHaveLength(1)
    clock = later(0.5)
    expect(await resolve({ id, resolved: false, by: 'owner@example.test', note: 'customer collects', admin: true }, deps())).toBe('resolved')
    expect(await resolve({ id, resolved: true, by: 'owner@example.test', note: null, admin: true }, deps())).toBe('already')
    expect(store.rows[0]).toMatchObject({ resolution: 'not_resolved', resolved_by: 'owner@example.test', resolved_at: later(0.5).toISOString(), note: 'customer collects', next_try_at: null })
    expect(store.events.at(-1)).toMatchObject({ event: 'flow.alert_resolved', actor: 'owner@example.test', detail: { resolution: 'not_resolved' } })
    expect(await store.open(['still_in_office'])).toHaveLength(0)
    clock = later(5); expect(await resendDue(deps())).toMatchObject({ due: 0 })
  })
  it('a still-in-office alert is the owner\'s to mark; others any operator may mark', async () => {
    await raise({ kind: 'still_in_office', key: 's', headline: 'Qimati9801 still in the office' }, deps())
    await raise(mismatch, deps())
    await expect(resolve({ id: store.rows[0].id, resolved: true, by: 'staff@example.test', note: null, admin: false }, deps())).rejects.toThrow('Only the owner marks this one.')
    expect(await resolve({ id: store.rows[1].id, resolved: true, by: 'staff@example.test', note: null, admin: false }, deps())).toBe('resolved')
    await expect(resolve({ id: '00000000-0000-4000-8000-999999999999', resolved: true, by: 'x', note: null, admin: true }, deps())).rejects.toThrow(/not found/)
  })
  it('a database failure reaches the screen as a sentence, not the database\'s words', async () => {
    store.get = async () => { throw new Error('flow_alerts read: permission denied for table flow_alerts') }
    vi.spyOn(console, 'error').mockImplementation(() => {})
    await expect(resolve({ id: 'x', resolved: true, by: 'x', note: null, admin: true }, deps())).rejects.toThrow('The alert could not be marked. Try again.')
  })
})

describe('the Supabase store', () => {
  const did = (method: string) => db.calls.filter(call => call.method === method)
  it('insert is a no-op on an existing key of this shop', async () => {
    expect(await supabaseAlertStore().insert({ kind: 'mismatch', key: 'k', headline: 'h', lines: [], orders: [], channels: ['team'], tries: 1, next_try_at: null })).toBeNull()
    expect(did('upsert')[0].args).toEqual([expect.objectContaining({ key: 'k', shop_domain: 'alerts-test.myshopify.com' }), { onConflict: 'shop_domain,kind,key', ignoreDuplicates: true }])
  })
  it('claim is a compare-and-set on tries, due and unresolved only', async () => {
    db.answer = { data: [{ id: 'a' }], error: null }
    expect(await supabaseAlertStore().claim('a', 2, '2026-12-07T10:00:00Z', '2026-12-07T10:02:00Z')).toBe(true)
    expect(did('update')[0].args[0]).toEqual({ tries: 3, next_try_at: '2026-12-07T10:02:00Z' })
    expect(did('eq').map(c => c.args)).toEqual(expect.arrayContaining([['id', 'a'], ['tries', 2], ['shop_domain', 'alerts-test.myshopify.com']]))
    expect(did('lte')[0].args).toEqual(['next_try_at', '2026-12-07T10:00:00Z']); expect(did('is')[0].args).toEqual(['resolved_at', null])
    db.answer = { data: [], error: null }
    expect(await supabaseAlertStore().claim('a', 2, 'n', 'l')).toBe(false)
  })
  it('save only lands on the attempt that claimed it; resolve only on an open alert', async () => {
    await supabaseAlertStore().save('a', 3, { sent: {}, next_try_at: null, sent_at: null })
    expect(did('eq').map(c => c.args)).toContainEqual(['tries', 3])
    db.calls.length = 0
    db.answer = { data: [{ id: 'a' }], error: null }
    expect(await supabaseAlertStore().resolve('a', 'resolved', 'op', null, 't')).toBe(true)
    expect(did('is')[0].args).toEqual(['resolved_at', null])
  })
  it('a database error throws, with no row data in it', async () => {
    db.answer = { data: null, error: { message: 'relation "flow_alerts" does not exist' } }
    await expect(supabaseAlertStore().due('n', 10)).rejects.toThrow('flow_alerts due: relation "flow_alerts" does not exist')
  })
})

describe('review round 1', () => {
  it('one key under two kinds is two alerts', async () => {
    expect(await raise({ kind: 'cancel_failed', key: 'X1011849386', headline: 'DTDC refused the cancel of X1011849386' }, deps())).toBe('raised')
    expect(await raise({ kind: 'picked_up_while_cancelling', key: 'X1011849386', headline: 'DTDC shows X1011849386 picked up' }, deps())).toBe('raised')
    expect(store.rows).toHaveLength(2); expect(telegramPosts()).toHaveLength(2)
  })
  it('a phone number is removed whatever the spacing: a non-breaking space, two spaces, dots, dashes', () => {
    for (const phone of ['98765 43210', '98765  43210', '98765.43210', '98765-43210', '+91 98765 43210', '+91-98765-43210', '91 9876543210', '0 98765 43210'])
      expect(clean(`Customer ${phone} called`, 300)).toBe('Customer [phone removed] called')
  })
  it('the separator before a bare phone number is kept', () => {
    expect(clean('Delhivery: 7012345678', 300)).toBe('Delhivery: [phone removed]')
    expect(clean('C: 9876 543 210', 300)).toBe('C: [phone removed]')
    expect(clean('call +91-98765-43210.', 300)).toBe('call [phone removed].')
  })
  it('a courier number with a letter in front, or an order number then a pincode, is kept', () => {
    const kept = 'DTDC: D9876543210; X7011864824; X1011825439; D1025854651; Tirupati 241600498120; Delhivery 22205865001257; Qimati9801 302012'
    expect(clean(kept, 400)).toBe(kept)
  })
  it('the key is cleaned like the text, and a refused key is never logged', async () => {
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {})
    await raise({ kind: 'still_in_office', key: 'still_in_office:9801:+91 98765 43210', headline: 'Qimati9801 still in the office' }, deps())
    expect(store.rows[0].key).toBe('still_in_office:9801:[phone removed]')
    expect(JSON.stringify(store.events)).not.toMatch(/98765/)
    expect(await raise({ kind: 'still_in_office', key: `${'k'.repeat(200)} 98765 43210 a.b@example.test`, headline: 'h' }, deps())).toBe('failed')
    expect(JSON.stringify(logged.mock.calls)).not.toMatch(/98765|example\.test|kkk/)
    logged.mockRestore()
  })
  it('the resolve note is one clean line: no phone, no email, at most 300 characters', async () => {
    await raise(mismatch, deps())
    await resolve({ id: store.rows[0].id, resolved: true, by: 'staff@example.test', note: 'called customer on 98765 43210\nmail x@y.example.test ' + 'z'.repeat(400), admin: false }, deps())
    expect(store.rows[0].note).toMatch(/^called customer on \[phone removed\] mail \[email removed\] z+…$/)
    expect(store.rows[0].note?.length).toBe(300)
  })
  it('anything that is not an AlertInput answers failed and never throws', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    expect(await raise({ ...courierDown, kind: 'toString' as never }, deps())).toBe('failed')
    expect(await raise(null as never, deps())).toBe('failed')
    expect(await raise({ ...courierDown, lines: 'not a list' as never, orders: 'nor this' as never }, deps())).toBe('raised')
    expect(store.rows[0]).toMatchObject({ lines: [], orders: [] })
  })
  it('a cut never leaves half an emoji', () => {
    const cut = clean(`${'a'.repeat(298)}\u{1F600}b`, 300)
    expect(cut).toBe(`${'a'.repeat(298)}…`)
    expect(clean(`${'a'.repeat(297)}\u{1F600}bb`, 300)).toBe(`${'a'.repeat(297)}\u{1F600}…`)
  })
  it('a long headline is cut first, so the numbers in the lines still reach WhatsApp', () => {
    const text = whatsappText({ headline: `Qimati9801 ${'left with a different number '.repeat(13)}`, lines: ['Assigned: X1011849386', 'Fulfilled with: X1011849387'] })
    expect(text.length).toBeLessThanOrEqual(400)
    expect(text).toMatch(/^Qimati9801 left/); expect(text).toMatch(/…; Assigned: X1011849386; Fulfilled with: X1011849387$/)
  })
  it('the door beyond its contract: 500 and 404 retry; 504, Cloudflare 52x, 408 and 429 are resent like a timeout', async () => {
    for (const [key, status] of [['a', 500], ['b', 404], ['c', 504], ['d', 524], ['e', 408], ['f', 429]] as const) {
      answers['bot.example.test'] = () => new Response('', { status })
      await raise({ ...walletLow, key }, deps())
    }
    expect(store.rows.map(row => row.sent.wallet?.state)).toEqual(Array(6).fill('waiting'))
    expect(store.rows[0].sent.wallet?.note).toBe('The WhatsApp bot answered 500.')
  })
  it('a channel off or failed is said in the server log, by channel, never with the token', async () => {
    const warned = vi.spyOn(console, 'warn').mockImplementation(() => {})
    await raise(walletLow, deps({ ...ON, BOT_WEBHOOK_SECRET: '' }))
    answers['api.telegram.org'] = () => new Response('{"ok":false,"description":"Unauthorized"}', { status: 401 })
    await raise({ ...walletLow, key: 'b' }, deps())
    expect(warned.mock.calls.map(call => String(call[0]))).toEqual([
      expect.stringMatching(/^flow alert wallet_low:2026-12-07: wallet off: WhatsApp is not set up/),
      'flow alert b: owner failed: Telegram answered 401: Unauthorized',
    ])
    expect(JSON.stringify(warned.mock.calls)).not.toContain('AAFakeToken')
    warned.mockRestore()
  })
})

describe('the key at the door, the waits and the lease (lead, 2026-12-07)', () => {
  it('a duplicate answer is delivered, noted and never resent', async () => {
    answers['bot.example.test'] = () => new Response(JSON.stringify({ ok: true, sent: 0, held: false, duplicate: true }), { status: 200 })
    await raise(walletLow, deps())
    clock = later(1); await resendDue(deps()); clock = later(10); await resendDue(deps())
    expect(doorPosts()).toHaveLength(1)
    expect(store.rows[0]).toMatchObject({ next_try_at: null, sent_at: T0.toISOString(), sent: { wallet: { state: 'sent', note: expect.stringMatching(/^Duplicate: /) } } })
  })
  it('the same key goes on every try, so the door can drop a repeat', async () => {
    answers['bot.example.test'] = () => new Response('', { status: 503 })
    await raise(walletLow, deps())
    clock = later(1); await resendDue(deps())
    expect(doorPosts().map(p => body(p).key)).toEqual(['wallet_low:wallet_low:2026-12-07', 'wallet_low:wallet_low:2026-12-07'])
  })
  it('a door key (kind:key) longer than 200 characters is refused, never cut and sent', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    expect(await raise({ ...walletLow, key: 'x'.repeat(190) }, deps())).toBe('failed') // 'wallet_low:' + 190 = 201
    expect(await raise({ ...walletLow, key: 'x'.repeat(189) }, deps())).toBe('raised')
    expect(body(doorPosts()[0]).key).toBe(`wallet_low:${'x'.repeat(189)}`)
    expect(body(doorPosts()[0]).key).toHaveLength(200)
  })
  it('two kinds with one key on one list are two messages at a door that dedupes on (list, key)', async () => {
    const seen = new Set<string>()
    answers['bot.example.test'] = () => { // the real door's memory: a repeat of (list, key) is a duplicate, not sent
      const { list, key } = body(posts.at(-1)!) as { list: string; key: string }
      const duplicate = seen.has(`${list}|${key}`); seen.add(`${list}|${key}`)
      return new Response(JSON.stringify({ ok: true, sent: duplicate ? 0 : 2, held: false, duplicate }), { status: 200 })
    }
    const routes = ALERT_CHANNELS as Record<string, readonly string[]>
    const before = routes.cancel_failed
    routes.cancel_failed = ['team'] // a second kind routed to the team list, which today only mismatch uses
    try {
      await raise({ kind: 'mismatch', key: 'X1011849386', headline: 'Qimati9801 left with X1011849386, not its number' }, deps())
      await raise({ kind: 'cancel_failed', key: 'X1011849386', headline: 'DTDC refused the cancel of X1011849386' }, deps())
    } finally { routes.cancel_failed = before }
    expect(doorPosts().map(p => body(p).key)).toEqual(['mismatch:X1011849386', 'cancel_failed:X1011849386'])
    expect(store.rows.map(row => row.sent.team?.note)).toEqual(['WhatsApp accepted both messages.', 'WhatsApp accepted both messages.'])
  })
  it('waits 20 s for the door and 8 s for Telegram', async () => {
    const timeout = vi.spyOn(AbortSignal, 'timeout')
    await raise(walletLow, deps())
    expect(timeout.mock.calls.map(call => call[0]).sort((a, b) => a - b)).toEqual([8000, 20_000])
    expect([TELEGRAM_WAIT_MS, DOOR_WAIT_MS]).toEqual([8000, 20_000])
    timeout.mockRestore()
  })
  it('the lease outlasts a whole cron run at full waits, and the first try\'s resend time outlasts one send', () => {
    const run = RESEND_LIMIT * (TELEGRAM_WAIT_MS + DOOR_WAIT_MS) // channels one after another: the worst case
    expect(run).toBe(280_000)
    expect(LEASE_MS).toBeGreaterThanOrEqual(run + 20_000) // room for the database
    expect(RESEND_MINUTES[0] * 60_000).toBeGreaterThan(Math.max(TELEGRAM_WAIT_MS, DOOR_WAIT_MS) * 2)
  })
  it('each alert in a run is leased from its own claim, so the last one keeps a full lease after a slow run', async () => {
    answers['api.telegram.org'] = () => new Response('', { status: 500 })
    for (const key of ['a', 'b', 'c']) await raise({ ...courierDown, key }, deps())
    clock = later(1)
    const slow = vi.fn(async (url: string, init: RequestInit) => { clock = new Date(clock.getTime() + DOOR_WAIT_MS); return post(url, init) })
    const claims: { at: string; until: string }[] = []
    const claim = store.claim.bind(store)
    store.claim = async (id, tries, at, until) => { claims.push({ at, until }); return claim(id, tries, at, until) }
    await resendDue({ ...deps(), post: slow })
    expect(claims.map(c => Date.parse(c.at) - later(1).getTime())).toEqual([0, 20_000, 40_000])
    expect(claims.every(c => Date.parse(c.until) - Date.parse(c.at) === LEASE_MS)).toBe(true)
  })
  it('a claimed alert is not taken by a run that starts while the slow send is still on', async () => {
    answers['api.telegram.org'] = () => new Response('', { status: 500 })
    await raise(courierDown, deps())
    clock = later(1)
    const row = store.rows[0]
    expect(await store.claim(row.id, row.tries, clock.toISOString(), new Date(clock.getTime() + LEASE_MS).toISOString())).toBe(true)
    clock = new Date(later(1).getTime() + RESEND_LIMIT * (TELEGRAM_WAIT_MS + DOOR_WAIT_MS)) // the first run is still sending
    expect(await resendDue(deps())).toMatchObject({ due: 0, tried: 0 })
  })
})

describe('review round 1 addendum', () => {
  it('no half emoji ever reaches the door: a cut, the 400 cut, or a lone surrogate in the input', async () => {
    const lone = /\p{Cs}/u
    expect(clean(`${'a'.repeat(298)}\u{1F600}${'b'.repeat(10)}`, 300)).not.toMatch(lone)
    expect(whatsappText({ headline: 'h', lines: [`${'a'.repeat(395)}\u{1F600}${'b'.repeat(10)}`] })).not.toMatch(lone)
    await raise({ ...walletLow, headline: 'Wallet low \uD83D here', lines: ['tail \uDE00'] }, deps())
    expect(String(body(doorPosts()[0]).text)).toBe('Wallet low here; tail')
  })
  it('a headline with nothing visible is refused, as the door would refuse it', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    expect(await raise({ ...walletLow, headline: '​‍⁠ ﻿' }, deps())).toBe('failed')
    expect(posts).toHaveLength(0)
  })
})

describe('D215: the late-hold alert reaches the team with AUTO_FULFIL=on', () => {
  const lateHold = { kind: 'hold_after_cutoff' as const, key: 'hold_after_cutoff:9801:2026-12-08', headline: 'Qimati9801 was put on hold after 4:30 pm.', lines: ['If the parcel is still in the office, take it out.', 'Its DTDC number X1011849386 is cancelled tomorrow morning if the courier never scans it.'], orders: [9801] }
  it('on: the owner on Telegram and the team list at the door; off reaches the same pair', async () => {
    vi.stubEnv('AUTO_FULFIL', ' on ') // read as P3's serverEnv.autoFulfil reads it: trimmed
    try { await raise(lateHold, deps()) } finally { vi.unstubAllEnvs() }
    expect(store.rows[0]!.channels).toEqual(['owner', 'team'])
    expect([telegramPosts().length, doorPosts().map(body)]).toEqual([1, [{ list: 'team', text: `${lateHold.headline}; ${lateHold.lines.join('; ')}`, key: `hold_after_cutoff:${lateHold.key}` }]])
    await raise({ ...lateHold, key: 'hold_after_cutoff:9802:2026-12-08' }, deps())
    expect(store.rows[1]!.channels).toEqual(['owner','team'])
    expect(doorPosts()).toHaveLength(2)
  })
  it('re-check 4, defect 3: a cancel the courier could not be read for is told to the team too with AUTO_FULFIL on; off reaches both too', async () => {
    const unread = { kind: 'cancel_failed' as const, key: 'cancel_failed:DTDC:X1011849386:unread:2026-12-08', headline: 'Qimati9801\'s DTDC number X1011849386 could not be read from DTDC; nothing was cancelled.', lines: ['It was to be cancelled: it was cancelled in Shopify.', 'Loupe asks again by itself.'], orders: [9801], team: true as const }
    vi.stubEnv('AUTO_FULFIL', 'on')
    try { await raise(unread, deps()); await raise({ ...unread, key: 'cancel_failed:DTDC:X1011849386', team: undefined }, deps()) } finally { vi.unstubAllEnvs() }
    await raise({ ...unread, key: 'cancel_failed:DTDC:X1011849387:unread:2026-12-08' }, deps())
    expect(store.rows.map(row => row.channels)).toEqual([['owner', 'team'], ['owner','team'], ['owner','team']]) // R4.3's own give-up stays the owner's
  })
  it('review, defect 1b: a late hold\'s parcel found with the courier is told to the team too with AUTO_FULFIL on; off reaches both too', async () => {
    const found = { kind: 'picked_up_while_cancelling' as const, key: 'picked_up_while_cancelling:DTDC:X1011849386', headline: 'Qimati9801 was put on hold after the pickup time, but DTDC has the parcel (pickup_completed, 5:10 pm on 7 Dec).', lines: ['Its number X1011849386 is not cancelled.', 'Ask the owner.'], orders: [9801] }
    vi.stubEnv('AUTO_FULFIL', 'on')
    try { await raise(found, deps()) } finally { vi.unstubAllEnvs() }
    await raise({ ...found, key: 'picked_up_while_cancelling:DTDC:X1011849387' }, deps())
    expect(store.rows.map(row => row.channels)).toEqual([['owner', 'team'], ['owner','team']])
  })
})
