import { constants } from 'node:fs'
import { link, open, rename, unlink, type FileHandle } from 'node:fs/promises'
import { createHash, randomUUID } from 'node:crypto'
import { join } from 'node:path'
import { sha256, type ImageObjectStore, type ImmutablePutResult, type StoredObject, type UploadLimits } from './storage'
import { ObjectStoreError, OBJECT_MAX_BYTES, StorageCapabilities, UPLOAD_MAX_BYTES, validateKey, validateLimits } from './storage-capability'
import { HEADER_BYTES, MAGIC, hasCode, openObject, privateDirectories, sweepTemporary, syncDirectory, uploadChunks } from './local-files'

export interface LocalStorageConfig {
  readonly root: string
  readonly publicBaseUrl: string
  readonly signingSecret: string
}
interface Envelope {
  version: 1
  key: string
  bytes: number
  contentType: string
  sha256: string
  metadata: Record<string, string>
}
const activeUploads = new Map<string, number>()

/** One file = 16KiB envelope header (magic, uint32 JSON length, JSON, padding) + exact bytes. */
export class LocalObjectStore implements ImageObjectStore {
  readonly capabilities: StorageCapabilities
  private sweptAt = 0
  constructor(private readonly config: LocalStorageConfig) {
    this.capabilities = new StorageCapabilities(config.publicBaseUrl, config.signingSecret)
  }
  private path(key: string): string { validateKey(key); return join(this.config.root, 'objects', `${sha256(key)}.obj`) }
  private async ready(): Promise<void> {
    await privateDirectories(this.config.root)
    if (Date.now() - this.sweptAt > 60_000) { await sweepTemporary(this.config.root); this.sweptAt = Date.now() }
  }
  async cleanupTemporaryFiles(): Promise<void> { await this.ready(); await sweepTemporary(this.config.root) }
  private async opened(key: string): Promise<{ file: FileHandle; envelope: Envelope }> {
    const path = this.path(key)
    await this.ready()
    const file = await openObject(path)
    try {
      const header = Buffer.alloc(HEADER_BYTES)
      const { bytesRead } = await file.read(header, 0, HEADER_BYTES, 0)
      const length = header.readUInt32BE(MAGIC.length)
      if (bytesRead !== HEADER_BYTES || !header.subarray(0, MAGIC.length).equals(MAGIC) || length < 2 || length > HEADER_BYTES - 12) throw new Error('Invalid image object header.')
      const envelope = JSON.parse(header.subarray(12, 12 + length).toString()) as Envelope
      const info = await file.stat()
      if (envelope.version !== 1 || envelope.key !== key || !Number.isSafeInteger(envelope.bytes) || envelope.bytes < 0 ||
          envelope.bytes > OBJECT_MAX_BYTES || info.size !== HEADER_BYTES + envelope.bytes || !/^[a-f0-9]{64}$/u.test(envelope.sha256) ||
          typeof envelope.contentType !== 'string' || !envelope.metadata || typeof envelope.metadata !== 'object' ||
          Object.values(envelope.metadata).some(value => typeof value !== 'string') || envelope.metadata.sha256 !== envelope.sha256) throw new Error('Invalid image object metadata.')
      return { file, envelope }
    } catch (error) { await file.close(); throw error }
  }
  private stored(row: Envelope): StoredObject {
    return { key: row.key, bytes: row.bytes, contentType: row.contentType, etag: row.sha256, metadata: row.metadata }
  }
  async head(key: string): Promise<StoredObject | null> {
    try {
      const { file, envelope } = await this.opened(key)
      await file.close()
      return this.stored(envelope)
    } catch (error) { if (hasCode(error, 'ENOENT')) return null; throw error }
  }
  async get(key: string): Promise<Buffer> {
    const { file, envelope } = await this.opened(key)
    try {
      const body = Buffer.alloc(envelope.bytes)
      let offset = 0
      while (offset < body.length) {
        const { bytesRead } = await file.read(body, offset, body.length - offset, HEADER_BYTES + offset)
        if (!bytesRead) throw new Error('Truncated image object.')
        offset += bytesRead
      }
      if (sha256(body) !== envelope.sha256) throw new Error('Image object checksum mismatch.')
      return body
    } finally { await file.close() }
  }
  /** Metadata and bytes come from the same open inode, even during an upload retry or delete. */
  async readStream(key: string, headOnly = false): Promise<{ object: StoredObject; body: ReadableStream<Uint8Array> | null }> {
    const { file, envelope } = await this.opened(key)
    if (headOnly) { await file.close(); return { object: this.stored(envelope), body: null } }
    let offset = 0, closed = false
    const close = async () => { if (!closed) { closed = true; await file.close() } }
    const body = new ReadableStream<Uint8Array>({
      async pull(controller) {
        try {
          if (offset === envelope.bytes) { await close(); controller.close(); return }
          const chunk = Buffer.alloc(Math.min(64 * 1024, envelope.bytes - offset))
          const { bytesRead } = await file.read(chunk, 0, chunk.length, HEADER_BYTES + offset)
          if (!bytesRead) throw new Error('Truncated image object.')
          offset += bytesRead
          controller.enqueue(chunk.subarray(0, bytesRead))
        } catch (error) { await close(); controller.error(error) }
      },
      cancel: close,
    })
    return { object: this.stored(envelope), body }
  }
  private async write(key: string, chunks: AsyncIterable<Uint8Array>, contentType: string, metadata: Readonly<Record<string, string>>, maxBytes: number, immutable: boolean, expectedBytes?: number): Promise<ImmutablePutResult> {
    const target = this.path(key)
    if (!contentType || contentType.length > 255 || /[\r\n\u0000]/u.test(contentType) || Object.values(metadata).some(value => typeof value !== 'string')) throw new ObjectStoreError('Invalid object metadata.', 400)
    await this.ready()
    const temporary = join(this.config.root, 'tmp', `${randomUUID()}.tmp`)
    const file = await open(temporary, constants.O_CREAT | constants.O_EXCL | constants.O_WRONLY | constants.O_NOFOLLOW, 0o600)
    let closed = false
    const close = async () => { if (!closed) { closed = true; await file.close() } }
    try {
      let bytes = 0
      const hash = createHash('sha256')
      for await (const chunk of chunks) {
        if (bytes + chunk.byteLength > maxBytes) throw new ObjectStoreError('Image upload exceeds its size limit.', 413)
        let offset = 0
        while (offset < chunk.byteLength) {
          const written = await file.write(chunk, offset, chunk.byteLength - offset, HEADER_BYTES + bytes + offset)
          if (!written.bytesWritten) throw new Error('Image storage write made no progress.')
          offset += written.bytesWritten
        }
        hash.update(chunk); bytes += chunk.byteLength
      }
      if (expectedBytes !== undefined && bytes !== expectedBytes) throw new ObjectStoreError('Image upload size does not match its ticket.', 400)
      if (!immutable && bytes === 0) throw new ObjectStoreError('Image upload is empty.', 400)
      const digest = hash.digest('hex')
      const envelope: Envelope = { version: 1, key, bytes, contentType, sha256: digest, metadata: { ...metadata, sha256: digest } }
      const json = Buffer.from(JSON.stringify(envelope))
      if (json.byteLength > HEADER_BYTES - 12) throw new ObjectStoreError('Object metadata is too large.', 400)
      const header = Buffer.alloc(HEADER_BYTES)
      MAGIC.copy(header); header.writeUInt32BE(json.length, 8); json.copy(header, 12)
      await file.writeFile(header) // positioned stream writes above do not advance this descriptor's offset
      await file.sync(); await close()
      // Recheck private directories before publishing. No destination object is ever edited in place.
      await privateDirectories(this.config.root)
      if (immutable) {
        try { await link(temporary, target) } catch (error) {
          if (!hasCode(error, 'EEXIST')) throw error
          const existing = await this.head(key)
          if (!existing || existing.bytes !== bytes || existing.metadata.sha256 !== digest) throw new ObjectStoreError('Cannot replace an immutable image with different bytes.', 409)
          return { ...existing, created: false, sha256: digest }
        }
      } else {
        // Reject a planted symlink/non-file even though rename would replace, rather than follow, it.
        const existing = await this.head(key)
        if (existing && existing.key !== key) throw new Error('Image key mismatch.')
        await rename(temporary, target)
      }
      await syncDirectory(join(this.config.root, 'objects'))
      return { ...this.stored(envelope), created: true, sha256: digest }
    } finally {
      await close()
      await unlink(temporary).catch(error => { if (!hasCode(error, 'ENOENT')) throw error })
    }
  }
  async putImmutable(key: string, body: Buffer, contentType: string, metadata: Readonly<Record<string, string>> = {}): Promise<ImmutablePutResult> {
    async function* chunks() { yield body }
    return this.write(key, chunks(), contentType, metadata, OBJECT_MAX_BYTES, true)
  }
  async putUpload(key: string, body: ReadableStream<Uint8Array>, contentType: string, limits: UploadLimits): Promise<StoredObject> {
    validateLimits(limits)
    const active = activeUploads.get(this.config.root) ?? 0
    if (active >= 8) throw new ObjectStoreError('Too many image uploads; retry shortly.', 429)
    activeUploads.set(this.config.root, active + 1)
    try { return await this.write(key, uploadChunks(body), contentType, {}, limits.maxBytes, false, limits.expectedBytes) }
    finally { activeUploads.set(this.config.root, (activeUploads.get(this.config.root) ?? 1) - 1) }
  }
  async delete(key: string): Promise<void> {
    const existing = await this.head(key)
    if (!existing) return
    await unlink(this.path(key)).catch(error => { if (!hasCode(error, 'ENOENT')) throw error })
    await syncDirectory(join(this.config.root, 'objects'))
  }
  async presignGet(key: string, ttl: number): Promise<string> { return this.capabilities.sign(key, ttl) }
  async presignPut(key: string, contentType: string, ttl: number, limits: UploadLimits = { maxBytes: UPLOAD_MAX_BYTES }): Promise<string> {
    return this.capabilities.sign(key, ttl, { contentType, limits })
  }
}
