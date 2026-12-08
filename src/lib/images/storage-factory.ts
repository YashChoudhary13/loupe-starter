import { LocalObjectStore } from './local-storage'
import { R2ObjectStore, type ImageObjectStore } from './storage'

/** Also used by maintenance scripts: no server-only import or eager secret access. */
export function createImageObjectStore(env: Readonly<Record<string, string | undefined>> = process.env): ImageObjectStore {
  const required = (key: string): string => {
    const value = env[key]?.trim()
    if (!value) throw new Error(`Missing required environment variable: ${key}`)
    return value
  }
  const driver = env.IMAGE_STORAGE_DRIVER?.trim() || 'r2'
  if (driver === 'local') return new LocalObjectStore({
    root: required('IMAGE_STORAGE_ROOT'),
    publicBaseUrl: required('IMAGE_STORAGE_PUBLIC_URL'),
    signingSecret: required('IMAGE_STORAGE_SIGNING_SECRET'),
  })
  if (driver !== 'r2') throw new Error('IMAGE_STORAGE_DRIVER must be r2 or local.')
  return new R2ObjectStore({
    endpoint: required('R2_ENDPOINT'), accessKeyId: required('R2_ACCESS_KEY_ID'),
    secretAccessKey: required('R2_SECRET_ACCESS_KEY'), bucket: required('R2_BUCKET'),
  })
}
