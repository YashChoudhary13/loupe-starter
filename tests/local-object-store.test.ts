import { chmod, link, mkdir, mkdtemp, realpath, readFile, readdir, rm, symlink, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { LocalObjectStore } from '@/lib/images/local-storage'
import { sha256 } from '@/lib/images/storage'

const roots: string[] = []
async function fixture() {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'loupe-store-')))
  roots.push(root)
  return { root, store: new LocalObjectStore({ root, publicBaseUrl: 'https://loupe.qimati-eng.site', signingSecret: 'ab'.repeat(32) }) }
}
afterEach(async () => { await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true }))) })
describe('private local object storage', () => {
  it('keeps exact bytes and metadata, permits identical retries and refuses replacement', async () => {
    const { root, store } = await fixture()
    const body = Buffer.from([0, 1, 255, 10])
    expect((await store.putImmutable('originals/a.jpg', body, 'image/jpeg', { source: 'phone' })).created).toBe(true)
    expect(await store.get('originals/a.jpg')).toEqual(body)
    expect(await store.head('originals/a.jpg')).toMatchObject({ bytes: 4, contentType: 'image/jpeg', metadata: { source: 'phone' } })
    expect((await store.putImmutable('originals/a.jpg', body, 'image/jpeg')).created).toBe(false)
    await expect(store.putImmutable('originals/a.jpg', Buffer.from('other'), 'image/jpeg')).rejects.toThrow(/immutable/i)
    expect(await store.get('originals/a.jpg')).toEqual(body)
    expect(await readdir(join(root, 'tmp'))).toEqual([])
    const files = await readdir(join(root, 'objects'))
    expect(files).toHaveLength(1)
    expect((await readFile(join(root, 'objects', files[0]))).subarray(-4)).toEqual(body)
    await store.delete('originals/a.jpg')
    expect(await store.head('originals/a.jpg')).toBeNull()
    await store.delete('originals/a.jpg')
  })
  it('has one immutable winner under concurrent different-byte writes', async () => {
    const { store } = await fixture()
    const outcomes = await Promise.allSettled(Array.from({ length: 12 }, (_, i) => store.putImmutable('versions/shared.png', Buffer.from(String(i)), 'image/png')))
    expect(outcomes.filter(result => result.status === 'fulfilled')).toHaveLength(1)
    expect(outcomes.filter(result => result.status === 'rejected')).toHaveLength(11)
    expect(Number((await store.get('versions/shared.png')).toString())).toBeGreaterThanOrEqual(0)
  })
  it('never exposes a partial upload and preserves the previous object after stream failure', async () => {
    const { root, store } = await fixture()
    await store.putImmutable('manual/upload.jpg', Buffer.from('old'), 'image/jpeg')
    let controller!: ReadableStreamDefaultController<Uint8Array>
    const stream = new ReadableStream<Uint8Array>({ start(value) { controller = value } })
    const pending = store.putUpload('manual/upload.jpg', stream, 'image/jpeg', { maxBytes: 100 })
    controller.enqueue(Buffer.from('unfinished'))
    expect((await store.get('manual/upload.jpg')).toString()).toBe('old')
    controller.error(new Error('connection lost'))
    await expect(pending).rejects.toThrow('connection lost')
    expect((await store.get('manual/upload.jpg')).toString()).toBe('old')
    expect(await readdir(join(root, 'tmp'))).toEqual([])
  })
  it('upload retries atomically replace bytes while hardlinked backups and open reads keep old bytes', async () => {
    const { root, store } = await fixture()
    await store.putImmutable('manual/upload.jpg', Buffer.from('before'), 'image/jpeg')
    const source = join(root, 'objects', `${sha256('manual/upload.jpg')}.obj`)
    await link(source, join(root, 'backup.obj'))
    const reading = await store.readStream('manual/upload.jpg')
    await store.putUpload('manual/upload.jpg', new Blob(['after']).stream(), 'image/jpeg', { maxBytes: 8, expectedBytes: 5 })
    expect(await new Response(reading.body).text()).toBe('before')
    expect((await store.get('manual/upload.jpg')).toString()).toBe('after')
    expect((await readFile(join(root, 'backup.obj'))).subarray(-6).toString()).toBe('before')
  })
  it.each(['../outside', '/absolute', 'a/../b', 'a//b', 'a\\b', 'a\u0000b', '.'])('rejects unsafe key %s', async key => {
    const { store } = await fixture()
    await expect(store.putImmutable(key, Buffer.from('a'), 'image/png')).rejects.toThrow('Invalid object key')
  })
  it('rejects symlink objects, symlink directories, and symlink ancestors before creating files', async () => {
    const { root, store } = await fixture()
    await store.putImmutable('safe.jpg', Buffer.from('safe'), 'image/jpeg')
    await writeFile(join(root, 'victim'), 'private', { mode: 0o600 })
    await symlink(join(root, 'victim'), join(root, 'objects', `${sha256('linked.jpg')}.obj`))
    await expect(store.get('linked.jpg')).rejects.toThrow()
    await expect(store.putUpload('linked.jpg', new Blob(['bad']).stream(), 'image/jpeg', { maxBytes: 10 })).rejects.toThrow()
    expect(await readFile(join(root, 'victim'), 'utf8')).toBe('private')
    const other = await fixture()
    await mkdir(join(other.root, 'elsewhere'))
    await symlink(join(other.root, 'elsewhere'), join(other.root, 'alias'))
    const nested = new LocalObjectStore({ root: join(other.root, 'alias', 'new'), publicBaseUrl: 'https://loupe.qimati-eng.site', signingSecret: 'ab'.repeat(32) })
    await expect(nested.head('safe.jpg')).rejects.toThrow(/symlink/)
    expect(await readdir(join(other.root, 'elsewhere'))).toEqual([])
    await symlink(join(root, 'objects'), join(other.root, 'objects'))
    await expect(other.store.head('safe.jpg')).rejects.toThrow()
  })
  it('fails closed on public permissions and malformed or truncated envelopes', async () => {
    const { root, store } = await fixture()
    await chmod(root, 0o755)
    await expect(store.head('x')).rejects.toThrow(/private/)
    await chmod(root, 0o700)
    await store.putImmutable('x', Buffer.from('bytes'), 'image/png')
    await writeFile(join(root, 'objects', `${sha256('x')}.obj`), 'truncated')
    await expect(store.get('x')).rejects.toThrow(/header/)
  })
  it('removes expired scratch files without touching active, unrelated or durable files', async () => {
    const { root, store } = await fixture()
    await store.putImmutable('x', Buffer.from('bytes'), 'image/png')
    const stale = join(root, 'tmp', '00000000-0000-0000-0000-000000000000.tmp')
    const fresh = join(root, 'tmp', '11111111-1111-1111-1111-111111111111.tmp')
    await writeFile(stale, 'stale'); await writeFile(fresh, 'fresh'); await writeFile(join(root, 'tmp', 'unrelated'), 'keep')
    await utimes(stale, new Date(0), new Date(0))
    await store.cleanupTemporaryFiles()
    expect((await readdir(join(root, 'tmp'))).sort()).toEqual(['11111111-1111-1111-1111-111111111111.tmp', 'unrelated'])
    expect((await store.get('x')).toString()).toBe('bytes')
  })
})
