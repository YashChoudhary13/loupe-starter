import { createHmac, timingSafeEqual } from 'node:crypto'
import type { UploadLimits } from './storage'

export const UPLOAD_MAX_BYTES = 50_000_000
export const OBJECT_MAX_BYTES = 256 * 1024 * 1024
export const STORAGE_ROUTE = '/api/storage/object'
export const STORAGE_ORIGINS = [
  'https://qimati-eng.site', 'https://loupe.qimati-eng.site',
  'https://qc.qimati-eng.site', 'https://ship.qimati-eng.site',
] as const
export const IMAGE_TYPES = new Set(['image/jpeg', 'image/png', 'image/webp', 'image/gif', 'image/avif', 'image/heic', 'image/heif'])

export class ObjectStoreError extends Error {
  constructor(message: string, readonly status = 500) { super(message) }
}

export function validateKey(key: string): void {
  if (typeof key !== 'string' || !key || Buffer.byteLength(key) > 1024 || /[\\\u0000-\u001f\u007f]/u.test(key) ||
      key.split('/').some(part => !part || part === '.' || part === '..')) {
    throw new ObjectStoreError('Invalid object key.', 400)
  }
}

export function validateLimits(limits: UploadLimits): void {
  if (!Number.isSafeInteger(limits.maxBytes) || limits.maxBytes <= 0 || limits.maxBytes > UPLOAD_MAX_BYTES ||
      (limits.expectedBytes !== undefined && (!Number.isSafeInteger(limits.expectedBytes) || limits.expectedBytes <= 0 || limits.expectedBytes > limits.maxBytes))) {
    throw new ObjectStoreError('Invalid upload size limit.', 400)
  }
}

export interface Capability {
  v: 1
  method: 'GET,HEAD' | 'PUT'
  key: string
  expires: number
  contentType?: string
  maxBytes?: number
  expectedBytes?: number
}

export class StorageCapabilities {
  private readonly secret: Buffer
  readonly origin: string
  constructor(publicBaseUrl: string, signingSecret: string) {
    const url = new URL(publicBaseUrl)
    if (!(STORAGE_ORIGINS as readonly string[]).includes(url.origin) || url.pathname !== '/' || url.search || url.hash || url.username || url.password) {
      throw new Error('IMAGE_STORAGE_PUBLIC_URL must be one of the four trusted HTTPS Loupe origins.')
    }
    if (!/^[a-f0-9]{64}$/iu.test(signingSecret)) throw new Error('IMAGE_STORAGE_SIGNING_SECRET must be 32 random bytes as 64 hex characters.')
    this.origin = url.origin
    this.secret = Buffer.from(signingSecret, 'hex')
  }
  private signature(payload: string): Buffer { return createHmac('sha256', this.secret).update(payload).digest() }
  sign(key: string, ttl: number, upload?: { contentType: string; limits: UploadLimits }): string {
    validateKey(key)
    if (!Number.isSafeInteger(ttl) || ttl < 1 || ttl > (upload ? 3600 : 604800)) throw new ObjectStoreError('Invalid signed URL expiry.', 400)
    if (upload) {
      validateLimits(upload.limits)
      if (!IMAGE_TYPES.has(upload.contentType)) throw new ObjectStoreError('Unsupported upload content type.', 400)
    }
    const cap: Capability = {
      v: 1, method: upload ? 'PUT' : 'GET,HEAD', key, expires: Math.floor(Date.now() / 1000) + ttl,
      ...(upload ? { contentType: upload.contentType, ...upload.limits } : {}),
    }
    const payload = Buffer.from(JSON.stringify(cap)).toString('base64url')
    // Shopify compares the source URL's extension with the declared image filename.
    const path = upload ? STORAGE_ROUTE : `${STORAGE_ROUTE}/${encodeURIComponent(key.split('/').at(-1)!)}`
    return `${this.origin}${path}?token=${payload}.${this.signature(payload).toString('base64url')}`
  }
  verify(url: URL, method: string): Capability {
    const tokens = url.searchParams.getAll('token')
    if (tokens.length !== 1 || [...url.searchParams.keys()].some(key => key !== 'token') || tokens[0].length > 4096) {
      throw new ObjectStoreError('Invalid storage capability.', 403)
    }
    const [payload, signature, extra] = tokens[0].split('.')
    if (!payload || !signature || extra || !/^[A-Za-z0-9_-]+$/u.test(payload) || !/^[A-Za-z0-9_-]{43}$/u.test(signature)) throw new ObjectStoreError('Invalid storage capability.', 403)
    const supplied = Buffer.from(signature, 'base64url')
    if (supplied.length !== 32 || !timingSafeEqual(supplied, this.signature(payload))) throw new ObjectStoreError('Invalid storage capability.', 403)
    let cap: Capability
    try { cap = JSON.parse(Buffer.from(payload, 'base64url').toString()) as Capability } catch { throw new ObjectStoreError('Invalid storage capability.', 403) }
    if (!cap || cap.v !== 1 || !Number.isSafeInteger(cap.expires) || cap.expires <= Math.floor(Date.now() / 1000) ||
        !(cap.method === 'PUT' ? method === 'PUT' : cap.method === 'GET,HEAD' && (method === 'GET' || method === 'HEAD'))) {
      throw new ObjectStoreError('Expired or wrong-method storage capability.', 403)
    }
    validateKey(cap.key)
    const downloadPath = `${STORAGE_ROUTE}/${encodeURIComponent(cap.key.split('/').at(-1)!)}`
    if (url.pathname !== STORAGE_ROUTE && (cap.method === 'PUT' || url.pathname !== downloadPath)) {
      throw new ObjectStoreError('Storage filename does not match its capability.', 403)
    }
    if (cap.method === 'PUT') {
      validateLimits({ maxBytes: cap.maxBytes!, expectedBytes: cap.expectedBytes })
      if (!IMAGE_TYPES.has(cap.contentType!)) throw new ObjectStoreError('Invalid upload content type.', 403)
    }
    return cap
  }
}
