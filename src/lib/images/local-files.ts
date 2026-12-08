import { constants } from 'node:fs'
import { lstat, mkdir, open, readdir, realpath, unlink, type FileHandle } from 'node:fs/promises'
import { isAbsolute, join, resolve } from 'node:path'
import { ObjectStoreError } from './storage-capability'

export const HEADER_BYTES = 16 * 1024
export const MAGIC = Buffer.from('LOUPE01\n')
export const UPLOAD_TIMEOUT_MS = 5 * 60_000
const TEMP_MAX_AGE_MS = 2 * UPLOAD_TIMEOUT_MS
const TEMP_NAME = /^[a-f0-9-]{36}\.tmp$/u

/** Trusted service-owned directories; object names are hashes, never user paths. */
export async function privateDirectories(root: string): Promise<void> {
  if (!isAbsolute(root) || resolve(root) !== root) throw new Error('IMAGE_STORAGE_ROOT must be an absolute, normalized path.')
  // Check existing ancestors before recursive mkdir, which otherwise follows a configured symlink.
  let ancestor = '/'
  for (const part of root.split('/').filter(Boolean)) {
    ancestor = join(/* turbopackIgnore: true */ ancestor, part)
    try {
      const info = await lstat(ancestor)
      if (!info.isDirectory() || info.isSymbolicLink()) throw new Error('Image storage path contains a symlink or non-directory.')
    } catch (error) { if (hasCode(error, 'ENOENT')) break; throw error }
  }
  for (const path of [root, join(root, 'objects'), join(root, 'tmp')]) {
    await mkdir(path, { recursive: true, mode: 0o700 })
    const info = await lstat(path)
    if (!info.isDirectory() || info.isSymbolicLink() || await realpath(/* turbopackIgnore: true */ path) !== path ||
        (info.mode & 0o077) !== 0 || (process.getuid && info.uid !== process.getuid())) {
      throw new Error('Image storage directories must be private, owned by the service user, and free of symlinks.')
    }
  }
}

export async function openObject(path: string): Promise<FileHandle> {
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  try {
    const info = await file.stat()
    if (!info.isFile() || (info.mode & 0o077) !== 0 || (process.getuid && info.uid !== process.getuid())) throw new Error('Unsafe object file.')
    return file
  } catch (error) { await file.close(); throw error }
}

export async function syncDirectory(path: string): Promise<void> {
  const directory = await open(path, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW)
  try { await directory.sync() } finally { await directory.close() }
}

export function hasCode(error: unknown, code: string): boolean {
  return typeof error === 'object' && error !== null && 'code' in error && error.code === code
}

/** Only our expired scratch files; never object files, unrelated files or active uploads. */
export async function sweepTemporary(root: string): Promise<void> {
  for (const name of await readdir(join(root, 'tmp'))) {
    if (!TEMP_NAME.test(name)) continue
    const path = join(root, 'tmp', name)
    try {
      const info = await lstat(path)
      if (Date.now() - info.mtimeMs > TEMP_MAX_AGE_MS) await unlink(path)
    } catch (error) { if (!hasCode(error, 'ENOENT')) throw error }
  }
}

export async function* uploadChunks(body: ReadableStream<Uint8Array>): AsyncGenerator<Uint8Array> {
  const reader = body.getReader()
  let timer: ReturnType<typeof setTimeout> | undefined
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => { reject(new ObjectStoreError('Upload timed out.', 408)); void reader.cancel().catch(() => {}) }, UPLOAD_TIMEOUT_MS)
    timer.unref?.()
  })
  try {
    while (true) {
      const result = await Promise.race([reader.read(), timeout])
      if (result.done) break
      yield result.value
    }
  } finally {
    clearTimeout(timer)
    await reader.cancel().catch(() => {})
    reader.releaseLock()
  }
}
