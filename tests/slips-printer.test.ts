import { describe, expect, it } from 'vitest'
import { autoWork, BATCH_TRIES, noteFor, printer, ROUNDS, STOP_AFTER, type PrinterIO } from '@/components/slips/printer'

/** The Print slips page's own printing (design 2.4 points 36 and 37, the lead's single-flight rule after review-g), run
 * with a pretend server and print. */
type Answer = { status?: number; body?: string; batch?: string; left?: number } | 'down'
function page(answers: Record<string, Answer[]>, options: { handed?: boolean } = {}) {
  const posts: string[] = [], prints: string[] = [], notes: (string | null)[] = [], lefts: number[] = [], slept: number[] = []
  let refreshes = 0
  const io: PrinterIO = {
    fetch: async (path, init) => {
      posts.push(`${init?.method ?? 'GET'} ${path}`)
      await Promise.resolve()
      const answer = answers[path]?.shift() ?? { status: path.endsWith('/ack') ? 204 : 404 }
      if (answer === 'down') throw new TypeError('fetch failed')
      return new Response(answer.status === 204 ? null : answer.body ?? '', { status: answer.status ?? 200, headers: { ...(answer.batch ? { 'x-loupe-batch': answer.batch } : {}), 'x-loupe-left': String(answer.left ?? 0) } })
    },
    printDocument: async (html, handed) => { if (options.handed !== false) { handed?.(); prints.push(html) } },
    stage: () => {}, note: note => { notes.push(note) }, left: left => { lefts.push(left) }, refresh: () => { refreshes++ }, sleep: async ms => { slept.push(ms) },
  }
  return { run: printer(io), posts, prints, notes, lefts, slept, refreshes: () => refreshes }
}
const doc = (batch: string, left = 0): Answer => ({ body: `<html>${batch}</html>`, batch, left })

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
    expect(noteFor(500, '')).toBe('Loupe could not print. Reload and try again.')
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
  it('after a failure in a read the page prints nothing more until the next scheduled read; a batch failing again and again is left to a person', async () => {
    const p = page({ '/api/slips/b0': Array.from({ length: BATCH_TRIES }, () => ({ status: 400, body: 'Shopify could not return Qimati7.' })), '/api/slips/b9': [doc('b9')], '/api/slips': [doc('b1')] })
    const work = { batches: ['b0', 'b9'], fresh: true }
    for (let read = 0; read < BATCH_TRIES; read++) await p.run.autoRun(work, '') // three scheduled reads: b0 fails, nothing after it is tried
    expect(p.posts).toEqual(Array.from({ length: BATCH_TRIES }, () => 'GET /api/slips/b0'))
    await p.run.autoRun(work, '') // the fourth: b0 waits for Print now; the other batch and the new work print
    expect(p.posts.slice(BATCH_TRIES)).toEqual(['GET /api/slips/b9', 'POST /api/slips/b9/ack', 'POST /api/slips', 'POST /api/slips/b1/ack']); expect(p.notes.at(-1)).toBeNull()
  })
  it('after STOP_AFTER failing reads in a row the page stops and says so with the last answer; a click starts it again', async () => {
    const refusal = { status: 403, body: 'Open Print slips in Loupe before printing.' }
    const p = page({ '/api/slips': [...Array.from({ length: STOP_AFTER }, () => refusal), doc('b1'), doc('b2')] })
    const work = { batches: [], fresh: true }
    for (let read = 0; read < STOP_AFTER + 2; read++) await p.run.autoRun(work, '')
    expect(p.posts).toHaveLength(STOP_AFTER)
    expect(p.notes.at(-1)).toBe(`Automatic printing has stopped: ${STOP_AFTER} reads in a row printed nothing. The last answer: Open Print slips in Loupe before printing. Press Print to start it again.`)
    await p.run.printAll('') // a person's click
    await p.run.autoRun(work, '')
    expect(p.prints).toEqual(['<html>b1</html>', '<html>b2</html>'])
  })
  it('a click reads the list again whatever came back, so its notes and red pages show', async () => {
    const p = page({ '/api/slips': [{ status: 409, body: 'Nothing printed. Waiting red, tried again in 5 minutes: Qimati1 (DTDC is down).' }] })
    await p.run.printAll('')
    expect(p.refreshes()).toBe(1); expect(p.notes).toContain('Nothing printed. Waiting red, tried again in 5 minutes: Qimati1 (DTDC is down).')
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
