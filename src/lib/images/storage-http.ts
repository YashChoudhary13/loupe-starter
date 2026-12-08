import { LocalObjectStore } from './local-storage'
import { hasCode } from './local-files'
import { IMAGE_TYPES, ObjectStoreError, STORAGE_ORIGINS } from './storage-capability'

const PRIVATE_HEADERS = {
  'Cache-Control': 'private, no-store, max-age=0',
  'X-Content-Type-Options': 'nosniff',
  'Content-Security-Policy': "default-src 'none'; sandbox",
  'Referrer-Policy': 'no-referrer',
  Vary: 'Origin',
}

/** No cookies, no list API: possession of an unexpired, operation-bound capability is required. */
export async function storageResponse(request: Request, store: LocalObjectStore): Promise<Response> {
  const headers = new Headers(PRIVATE_HEADERS)
  const origin = request.headers.get('origin')
  if (origin) {
    if (!(STORAGE_ORIGINS as readonly string[]).includes(origin)) return new Response(null, { status: 403, headers })
    headers.set('Access-Control-Allow-Origin', origin)
    headers.set('Access-Control-Expose-Headers', 'Content-Length, Content-Type, ETag')
  }
  try {
    if (request.method === 'OPTIONS') {
      const method = request.headers.get('access-control-request-method') ?? ''
      if (!origin || !['GET', 'HEAD', 'PUT'].includes(method)) throw new ObjectStoreError('Invalid preflight.', 403)
      const requested = (request.headers.get('access-control-request-headers') ?? '').split(',').map(value => value.trim().toLowerCase()).filter(Boolean)
      if (requested.some(value => value !== 'content-type')) throw new ObjectStoreError('Invalid preflight headers.', 403)
      store.capabilities.verify(new URL(request.url), method)
      headers.set('Access-Control-Allow-Methods', 'GET, HEAD, PUT')
      headers.set('Access-Control-Allow-Headers', 'Content-Type')
      headers.set('Access-Control-Max-Age', '300')
      return new Response(null, { status: 204, headers })
    }
    const cap = store.capabilities.verify(new URL(request.url), request.method)
    if (request.method === 'PUT') {
      if (request.headers.get('content-type') !== cap.contentType || request.headers.has('content-encoding')) throw new ObjectStoreError('Upload content type does not match its ticket.', 400)
      const length = request.headers.get('content-length')
      if (length !== null && (!/^\d+$/u.test(length) || !Number.isSafeInteger(Number(length)) || Number(length) > cap.maxBytes!)) throw new ObjectStoreError('Image upload exceeds its size limit.', 413)
      if (!request.body) throw new ObjectStoreError('Image upload is empty.', 400)
      const object = await store.putUpload(cap.key, request.body, cap.contentType!, { maxBytes: cap.maxBytes!, expectedBytes: cap.expectedBytes })
      headers.set('ETag', `"${object.etag}"`)
      return new Response(null, { status: 200, headers })
    }
    const result = await store.readStream(cap.key, request.method === 'HEAD')
    const mime = result.object.contentType ?? 'application/octet-stream'
    headers.set('Content-Type', IMAGE_TYPES.has(mime) ? mime : 'application/octet-stream')
    if (!IMAGE_TYPES.has(mime)) headers.set('Content-Disposition', 'attachment')
    headers.set('Content-Length', String(result.object.bytes))
    headers.set('ETag', `"${result.object.etag}"`)
    return new Response(result.body, { status: 200, headers })
  } catch (error) {
    const status = error instanceof ObjectStoreError ? error.status : hasCode(error, 'ENOENT') ? 404 : 503
    // Never return filesystem paths, image keys, tokens, secrets or internal error details.
    return new Response(null, { status, headers })
  }
}
