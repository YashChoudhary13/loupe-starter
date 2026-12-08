import { describe, expect, it } from 'vitest'
import { ACK_LIMIT_MS, autoWork, noteFor, PRINT_LIMIT_MS, PRINTED_NOT_RECORDED, printer, ROUNDS, type PrinterIO } from '@/components/slips/printer'

/** The Print slips page's own printing (design 2.4 points 36 and 37, the lead's single-flight rule after review-g), run
 * with a pretend server and print. */
/** 'hang': no answer at all (a stalled connection; only the abort ends it); 'stall': headers, then a body that never ends. */
type Answer = { status?: number; body?: string; batch?: string; left?: number } | 'down' | 'hang' | 'stall'
/** The page's timer, driven by hand: `fire(ms)` runs every live timer of that length. */
function clock() {
  const timers: { then: () => void; ms: number; live: boolean }[] = []
  return {
    timer: (then: () => void, ms: number) => { const t = { then, ms, live: true }; timers.push(t); return () => { t.live = false } },
    fire: (ms: number) => { for (const t of timers.filter(t => t.live && t.ms === ms)) { t.live = false; t.then() } },
    live: () => timers.filter(t => t.live).length,
  }
}
function page(answers: Record<string, Answer[]>, options: { handed?: boolean } = {}) {
  const posts: string[] = [], prints: string[] = [], notes: (string | null)[] = [], lefts: number[] = [], slept: number[] = [], kept: string[][] = []
  let refreshes = 0
  const time = clock()
  const io: PrinterIO = {
    fetch: async (path, init) => {
      posts.push(`${init?.method ?? 'GET'} ${path}`)
      await Promise.resolve()
      const answer = answers[path]?.shift() ?? { status: path.endsWith('/ack') ? 204 : 404 }
      if (answer === 'down') throw new TypeError('fetch failed')
      if (answer === 'hang') return new Promise<Response>((_, reject) => init?.signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError'))))
      if (answer === 'stall') return new Response(new ReadableStream({ start() {} }), { status: 200, headers: { 'x-loupe-batch': 'b9', 'x-loupe-left': '0' } })
      return new Response(answer.status === 204 ? null : answer.body ?? '', { status: answer.status ?? 200, headers: { ...(answer.batch ? { 'x-loupe-batch': answer.batch } : {}), 'x-loupe-left': String(answer.left ?? 0) } })
    },
    printDocument: async (html, handed) => { if (options.handed !== false) { handed?.(); prints.push(html) } },
    stage: () => {}, note: note => { notes.push(note) }, left: left => { lefts.push(left) }, refresh: () => { refreshes++ }, sleep: async ms => { slept.push(ms) },
    unrecorded: ids => { kept.push(ids) }, timer: time.timer,
  }
  return { run: printer(io), io, time, posts, prints, notes, lefts, slept, kept, refreshes: () => refreshes }
}
const doc = (batch: string, left = 0): Answer => ({ body: `<html>${batch}</html>`, batch, left })

describe('Print one never expands into bulk printing', () => {
  it('sends the exact target once and acknowledges only that response, even if a response incorrectly reports other pages left', async () => {
    const p = page({ '/api/slips': [doc('one', 5), doc('other')] })
    const original = p.io.fetch, bodies: string[] = []
    p.io.fetch = async (path, init) => { if (init?.body) bodies.push(String(init.body)); return original(path, init) }
    await p.run.printOne('20')
    expect(bodies).toEqual(['one=20'])
    expect(p.posts).toEqual(['POST /api/slips', 'POST /api/slips/one/ack'])
    expect(p.prints).toEqual(['<html>one</html>']); expect(p.refreshes()).toBe(1)
    await p.run.read({ batches: [], fresh: true }, '') // its own refresh must not turn one click into Print all
    expect(p.prints).toEqual(['<html>one</html>'])
    await p.run.read({ batches: [], fresh: true }, '') // the next independent scheduled read retains normal auto behavior
    expect(p.prints).toEqual(['<html>one</html>', '<html>other</html>'])
  })
  it('shows a refusal and does not print or acknowledge another order', async () => {
    const p = page({ '/api/slips': [{ status: 409, body: 'Qimati20 is linked to another order. Use Print all.' }] })
    await p.run.printOne('20')
    expect(p.posts).toEqual(['POST /api/slips']); expect(p.prints).toEqual([])
    expect(p.notes.at(-1)).toMatch(/linked to another order/)
  })
})

describe('one print at a time', () => {
  it('two prints started in the same tick make one document and one acknowledgement; the second claims nothing and says so', async () => {
    const p = page({ '/api/slips': [doc('b1')], '/api/slips/b1/ack': [{ status: 204 }] })
    const [first, second] = await Promise.all([p.run.printFrom('/api/slips', { method: 'POST' }), p.run.printFrom('/api/slips', { method: 'POST' })])
    expect([first, second]).toEqual([0, 0])
    expect(p.posts).toEqual(['POST /api/slips', 'POST /api/slips/b1/ack']); expect(p.prints).toEqual(['<html>b1</html>'])
    expect(p.notes).toContain('One print at a time: another print was already on its way. Try again in a moment.')
  })
  it('a print may start again once the one before has finished', async () => {
    const p = page({ '/api/slips/b1': [doc('b1')], '/api/slips/b2': [doc('b2')] })
    await p.run.printFrom('/api/slips/b1'); await p.run.printFrom('/api/slips/b2')
    expect(p.prints).toEqual(['<html>b1</html>', '<html>b2</html>'])
  })
})

describe('the acknowledgement (point 37)', () => {
  it('is awaited before the print returns, tried three times in all, so the next read never prints the batch twice', async () => {
    const p = page({ '/api/slips': [doc('b1')], '/api/slips/b1/ack': ['down', { status: 503 }, { status: 204 }] })
    await p.run.printFrom('/api/slips', { method: 'POST' })
    expect(p.posts.filter(post => post.endsWith('/ack'))).toHaveLength(3); expect(p.slept).toEqual([1000, 2000])
    const lost = page({ '/api/slips': [doc('b2')], '/api/slips/b2/ack': ['down', 'down', 'down'] })
    await expect(lost.run.printFrom('/api/slips', { method: 'POST' })).resolves.toBe(0)
    expect(lost.posts.filter(post => post.endsWith('/ack'))).toHaveLength(3) // then the office PC prints it once, two minutes on
  })
  it('is never sent for a document whose frame was gone before it printed: the batch is offered again at the next read', async () => {
    const p = page({ '/api/slips': [doc('b1')] }, { handed: false })
    await p.run.printFrom('/api/slips', { method: 'POST' })
    expect(p.posts).toEqual(['POST /api/slips'])
    expect(autoWork({ auto: { due: false }, truncated: false, rows: 0, due: 0, unacked: [{ id: 'b1' }] })).toEqual({ batches: ['b1'], fresh: false })
  })
})

describe('the page posts again while pages are left (point 36)', () => {
  it('each answer is printed as it comes, until none are left', async () => {
    const p = page({ '/api/slips': [doc('b1', 2), doc('b2', 1), doc('b3', 0)] })
    await p.run.printAll('')
    expect(p.prints).toEqual(['<html>b1</html>', '<html>b2</html>', '<html>b3</html>']); expect(p.lefts).toEqual([2, 1, 0, 0]); expect(p.refreshes()).toBe(1)
  })
  it('an answer that printed nothing but leaves pages posts again too; never more than the rounds allowed', async () => {
    const p = page({ '/api/slips': [{ status: 409, body: 'Nothing printed. 3 pages left for the next print.', left: 3 }, doc('b1', 0)] })
    await p.run.printAll('')
    expect(p.posts).toEqual(['POST /api/slips', 'POST /api/slips', 'POST /api/slips/b1/ack']); expect(p.prints).toEqual(['<html>b1</html>'])
    const endless = page({ '/api/slips': Array.from({ length: ROUNDS + 5 }, () => ({ status: 409, body: 'Nothing printed.', left: 1 })) })
    await endless.run.printAll('')
    expect(endless.posts).toHaveLength(ROUNDS)
  })
  it('a request Cloudflare cut is said in one plain sentence, never its HTML page', () => {
    expect(noteFor(524, '<!DOCTYPE html><html><title>loupe.qimati-eng.site | 524: A timeout occurred</title>')).toBe('Loupe took too long to answer. Nothing is lost: the slips it made print by themselves on the office PC within 5 minutes, or press Print now under Not on paper.')
    expect(noteFor(409, 'Nothing new to print.')).toBe('Nothing new to print.')
    expect(noteFor(500, '')).toBe('Loupe could not print. Try the click again, or wait: the office PC tries again by itself at its next read.')
  })
  it('no answer that printed nothing tells anyone to reload: the page keeps what it printed and could not record (flow-c, 7 Dec)', () => {
    for (const [status, body] of [[503, '<html><title>503 Service Temporarily Unavailable</title></html>'], [500, ''], [502, '<html>'], [524, '<html>']] as const) expect(noteFor(status, body)).not.toMatch(/reload/i)
  })
})

describe('a refused print never loops (flow-g on the twin: 515 posts in 97 s)', () => {
  it('the office PC\'s print reads the list again only when something printed; a refusal waits for the 3-minute read', async () => {
    const refused = page({ '/api/slips': Array.from({ length: 5 }, () => ({ status: 403, body: 'Open Print slips in Loupe before printing.' })) })
    const work = autoWork({ auto: { due: true }, truncated: false, rows: 3, due: 0, unacked: [] })!
    for (let read = 0; read < 3 && refused.refreshes() === read; read++) await refused.run.autoRun(work, '') // what the page's effect does on each read
    expect(refused.posts).toEqual(['POST /api/slips']); expect(refused.refreshes()).toBe(0)
    const printed = page({ '/api/slips': [doc('b1')] })
    await printed.run.autoRun(work, '')
    expect(printed.refreshes()).toBe(1)
    const recovered = page({ '/api/slips/b0': [doc('b0')] }) // a batch not on paper printed, nothing new: read again once
    await recovered.run.autoRun({ batches: ['b0'], fresh: false }, '')
    expect(recovered.refreshes()).toBe(1)
  })
  it('a click reads the list again whatever came back, so its notes and red pages show', async () => {
    const p = page({ '/api/slips': [{ status: 409, body: 'Nothing printed. Waiting red, tried again in 5 minutes: Qimati1 (DTDC is down).' }] })
    await p.run.printAll('')
    expect(p.refreshes()).toBe(1); expect(p.notes).toContain('Nothing printed. Waiting red, tried again in 5 minutes: Qimati1 (DTDC is down).')
  })
})

describe('the acknowledgement is tried again, never the paper (the lead\'s ruling after review-b)', () => {
  const work = { batches: ['b0'], fresh: false }
  const acks = (p: ReturnType<typeof page>) => p.posts.filter(post => post === 'POST /api/slips/b0/ack').length
  it('acknowledgement down for five reads: one copy, its acknowledgement tried at every read, the batch shown as printed here and not recorded', async () => {
    const p = page({ '/api/slips/b0': [doc('b0'), doc('b0')], '/api/slips/b0/ack': Array.from({ length: 8 }, () => ({ status: 400, body: 'The print could not be acknowledged.' })) })
    for (let read = 0; read < 5; read++) await p.run.autoRun(work, '')
    expect(p.prints).toEqual(['<html>b0</html>'])
    expect(acks(p)).toBe(3 + 4) // three tries as the paper came out, then one at each of the four reads after it
    expect(p.kept).toEqual([['b0']]); expect(p.refreshes()).toBe(1) // one read after the print, none from the failed tries
    expect(PRINTED_NOT_RECORDED).toBe('Printed here, not recorded. Press Print now only if the paper did not come out.')
  })
  it('the acknowledgement back at the third read clears the line, with no second copy', async () => {
    const p = page({ '/api/slips/b0': [doc('b0'), doc('b0')], '/api/slips/b0/ack': [...Array.from({ length: 4 }, () => ({ status: 503 })), { status: 204 }] })
    for (let read = 0; read < 3; read++) await p.run.autoRun(work, '')
    expect(p.prints).toEqual(['<html>b0</html>']); expect(p.kept).toEqual([['b0'], []]); expect(acks(p)).toBe(5)
    expect(p.refreshes()).toBe(2) // after the paper, and after the acknowledgement went through
  })
  it('a page reload is the one way the same batch prints by itself again; a person\'s Print now always prints', async () => {
    const answers = { '/api/slips/b0': [doc('b0'), doc('b0'), doc('b0')], '/api/slips/b0/ack': Array.from({ length: 9 }, () => ({ status: 503 })) }
    const p = page(answers)
    await p.run.autoRun(work, ''); await p.run.autoRun(work, '')
    expect(p.prints).toHaveLength(1)
    await p.run.printBatch('b0') // Print now
    expect(p.prints).toHaveLength(2)
    const reloaded = { ...p, run: printer(p.io) } // the same page, reloaded: the printer starts empty
    await reloaded.run.autoRun(work, '')
    expect(p.prints).toHaveLength(3)
  })
  it('a print that never ran (its frame gone) is no paper: nothing is acknowledged or kept, and the next read prints it', async () => {
    const p = page({ '/api/slips/b0': [doc('b0'), doc('b0')] }, { handed: false })
    await p.run.autoRun(work, ''); await p.run.autoRun(work, '')
    expect(p.posts).toEqual(['GET /api/slips/b0', 'GET /api/slips/b0']); expect(p.kept).toEqual([]); expect(p.refreshes()).toBe(0)
  })
})

describe('the office PC never stops printing by itself (the lead\'s final rule)', () => {
  const work = { batches: ['b0'], fresh: true }
  it('an hour of failing reads, then one good read prints everything once, with no click', async () => {
    const down: Answer[] = Array.from({ length: 20 }, () => 'down')
    const p = page({ '/api/slips/b0': [...down, doc('b0')], '/api/slips': [...down, doc('b1')] })
    for (let read = 0; read < 20; read++) await p.run.read(work, '') // twenty scheduled reads with the office network down
    expect(p.posts).toEqual(Array.from({ length: 20 }, () => ['GET /api/slips/b0', 'POST /api/slips']).flat()) // one try per item per read
    expect(p.notes.at(-1)).toBe('Loupe could not be reached. Try again.')
    await p.run.read(work, '') // the network is back
    expect(p.prints).toEqual(['<html>b0</html>', '<html>b1</html>']); expect(p.refreshes()).toBe(1)
  })
  it('a batch that fails every read never holds up the other batches or the new orders of the same read', async () => {
    const p = page({ '/api/slips/b0': Array.from({ length: 3 }, () => ({ status: 400, body: 'Shopify could not return Qimati7.' })), '/api/slips/b9': [doc('b9')], '/api/slips': [doc('b1'), doc('b2')] })
    const two = { batches: ['b0', 'b9'], fresh: true }
    await p.run.read(two, '')
    expect(p.posts).toEqual(['GET /api/slips/b0', 'GET /api/slips/b9', 'POST /api/slips/b9/ack', 'POST /api/slips', 'POST /api/slips/b1/ack']); expect(p.prints).toEqual(['<html>b9</html>', '<html>b1</html>'])
    await p.run.read(work, '') // the read its own refresh brought: shown, nothing printed
    await p.run.read(work, '') // the next scheduled read: the stuck batch is tried once more, and the new work prints
    expect(p.posts.slice(5)).toEqual(['GET /api/slips/b0', 'POST /api/slips', 'POST /api/slips/b2/ack'])
  })
  it('a read landing while another read still works (here on a slow acknowledgement retry) does nothing, so no batch prints twice', async () => {
    let open!: () => void
    const gate = new Promise<void>(resolve => { open = resolve })
    const posts: string[] = [], prints: string[] = []
    const io: PrinterIO = {
      fetch: async (path, init) => {
        posts.push(`${init?.method ?? 'GET'} ${path}`)
        if (path === '/api/slips/u/ack') { if (posts.filter(post => post.endsWith('/u/ack')).length === 4) await gate; return new Response('down', { status: 400 }) }
        if (path.endsWith('/ack')) return new Response(null, { status: 204 })
        return new Response(`<html>${path}</html>`, { status: 200, headers: { 'x-loupe-batch': path.split('/').pop()!, 'x-loupe-left': '0' } })
      },
      printDocument: async (html, handed) => { handed?.(); prints.push(html) },
      stage: () => {}, note: () => {}, left: () => {}, refresh: () => {}, sleep: async () => {}, unrecorded: () => {}, timer: () => () => {},
    }
    const run = printer(io)
    await run.printFrom('/api/slips/u') // printed here; its acknowledgement failed three times: kept
    const first = run.read({ batches: ['u', 'b0'], fresh: false }, '') // u's acknowledgement retry hangs
    await new Promise(resolve => setTimeout(resolve, 5))
    await run.read({ batches: ['u', 'b0'], fresh: false }, '') // the timer's read lands meanwhile, and finishes first
    open()
    await first
    expect(prints.filter(html => html.includes('/api/slips/b0'))).toHaveLength(1)
  })
  it('a click landing while a read works between its prints is told to wait and prints nothing', async () => {
    let open!: () => void
    const gate = new Promise<void>(resolve => { open = resolve })
    const prints: string[] = [], notes: (string | null)[] = []
    const io: PrinterIO = {
      fetch: async path => {
        if (path === '/api/slips/u/ack') { await gate; return new Response('down', { status: 400 }) }
        if (path.endsWith('/ack')) return new Response(null, { status: 204 })
        return new Response(`<html>${path}</html>`, { status: 200, headers: { 'x-loupe-batch': path.split('/').pop()!, 'x-loupe-left': '0' } })
      },
      printDocument: async (html, handed) => { handed?.(); prints.push(html) },
      stage: () => {}, note: note => { notes.push(note) }, left: () => {}, refresh: () => {}, sleep: async () => {}, unrecorded: () => {}, timer: () => () => {},
    }
    const run = printer(io)
    const kept = run.printFrom('/api/slips/u') // its acknowledgement hangs
    await new Promise(resolve => setTimeout(resolve, 5))
    open(); await kept // kept as printed here, not recorded
    let reopen!: () => void
    const regate = new Promise<void>(resolve => { reopen = resolve })
    io.fetch = async path => { if (path === '/api/slips/u/ack') { await regate; return new Response('down', { status: 400 }) } return new Response(`<html>${path}</html>`, { status: 200, headers: { 'x-loupe-batch': path.split('/').pop()!, 'x-loupe-left': '0' } }) }
    const reading = run.read({ batches: ['u', 'b0'], fresh: false }, '') // waits on u's acknowledgement retry
    await new Promise(resolve => setTimeout(resolve, 5))
    await run.printBatch('b0') // a person's Print now in that moment
    expect(notes.at(-1)).toBe('One print at a time: another print was already on its way. Try again in a moment.')
    reopen(); await reading
    expect(prints.filter(html => html.includes('/api/slips/b0'))).toHaveLength(1)
  })
  it('the read the page\'s own refresh brings prints nothing, whatever it lists; the next scheduled read does', async () => {
    const p = page({ '/api/slips': [doc('b1'), doc('b2')] })
    await p.run.read({ batches: [], fresh: true }, '')
    expect(p.refreshes()).toBe(1)
    await p.run.read({ batches: [], fresh: true }, '') // brought by that refresh
    expect(p.posts).toEqual(['POST /api/slips', 'POST /api/slips/b1/ack'])
    await p.run.read(null, '') // a scheduled read with nothing to do
    await p.run.read({ batches: [], fresh: true }, '') // the next with work
    expect(p.prints).toEqual(['<html>b1</html>', '<html>b2</html>'])
  })
})

describe('a call that never answers runs out (the lead\'s named limits)', () => {
  const LATE = 'Loupe did not answer in time. Nothing is lost: the print is tried again by itself at the next read.'
  const turn = () => new Promise(resolve => setTimeout(resolve, 0))
  /** Fires the limit of `ms` until `work` is over (each try of an acknowledgement waits on its own limit). */
  async function runOut<T>(p: ReturnType<typeof page>, work: Promise<T>, ms: number): Promise<T> {
    let over = false
    void work.finally(() => { over = true })
    for (let i = 0; i < 20 && !over; i++) { await turn(); p.time.fire(ms) }
    return work
  }
  it('a print that never answers releases the page after the limit, says so, and a click straight after prints', async () => {
    const p = page({ '/api/slips': ['hang', doc('b1')] })
    await runOut(p, p.run.printAll(''), PRINT_LIMIT_MS)
    expect(p.notes).toContain(LATE); expect(p.prints).toEqual([])
    await p.run.printAll('') // a person's click right after: the guard is free
    expect(p.prints).toEqual(['<html>b1</html>']); expect(p.time.live()).toBe(0)
  })
  it('a scheduled read after a hung read prints, and the hung read caused no read of its own', async () => {
    const p = page({ '/api/slips': ['hang', doc('b1')] })
    const work = { batches: [], fresh: true }
    await runOut(p, p.run.read(work, ''), PRINT_LIMIT_MS)
    expect(p.refreshes()).toBe(0)
    await p.run.read(work, '')
    expect(p.prints).toEqual(['<html>b1</html>'])
  })
  it('an answer whose body never ends runs out too, as a failure', async () => {
    const p = page({ '/api/slips/b9': ['stall'] })
    await runOut(p, p.run.read({ batches: ['b9'], fresh: false }, ''), PRINT_LIMIT_MS)
    expect(p.notes).toContain(LATE); expect(p.prints).toEqual([]); expect(p.refreshes()).toBe(0)
  })
  it('an acknowledgement that never answers gives one copy: the batch is kept, only its acknowledgement is tried again', async () => {
    const p = page({ '/api/slips/b0': [doc('b0'), doc('b0')], '/api/slips/b0/ack': ['hang', 'hang', 'hang', 'hang'] })
    const work = { batches: ['b0'], fresh: false }
    await runOut(p, p.run.read(work, ''), ACK_LIMIT_MS)
    await p.run.read(work, '') // the read its own refresh brought
    await runOut(p, p.run.read(work, ''), ACK_LIMIT_MS) // the next scheduled read: one acknowledgement try, no paper
    expect(p.prints).toEqual(['<html>b0</html>']); expect(p.kept).toEqual([['b0']])
    expect(p.posts.filter(post => post.endsWith('/b0/ack'))).toHaveLength(4)
  })
})

describe('the office PC\'s read', () => {
  it('prints every batch not on paper first, at any hour, then what is new before the cutoff', async () => {
    expect(autoWork({ auto: null, truncated: false, rows: 3, due: 0, unacked: [{ id: 'b0' }] })).toBeNull() // a person's page never prints by itself
    expect(autoWork({ auto: { due: true }, error: 'Shopify is down', truncated: false, rows: 3, due: 0, unacked: [] })).toBeNull()
    expect(autoWork({ auto: { due: false }, truncated: false, rows: 3, due: 2, unacked: [] })).toBeNull() // after 4:30 pm nothing new
    expect(autoWork({ auto: { due: true }, truncated: true, rows: 3, due: 0, unacked: [] })).toBeNull()
    const p = page({ '/api/slips/b0': [doc('b0')], '/api/slips': [doc('b1')] })
    await p.run.autoRun(autoWork({ auto: { due: true }, truncated: false, rows: 3, due: 0, unacked: [{ id: 'b0' }] })!, '')
    expect(p.posts).toEqual(['GET /api/slips/b0', 'POST /api/slips/b0/ack', 'POST /api/slips', 'POST /api/slips/b1/ack'])
  })
})
