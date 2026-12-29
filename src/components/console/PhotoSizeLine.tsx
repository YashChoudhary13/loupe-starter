'use client'

import { useState } from 'react'

import type { ActionResult } from '@/app/(shell)/console/actions'
import type { PhotoSize } from '@/lib/console/types'
import { imageUrl } from '@/lib/images/url'

import type { LightboxImage } from './ImageLightbox'

/**
 * D241: the size read from the ruler in this photograph, with the picture that goes on the product. Nobody has to touch
 * it; a wrong one is left off with one press. That is saved at once: it belongs to the photograph, not to the product's form.
 * The parent gives it a key made of the size, so a new measurement from the server starts it afresh.
 */
export function PhotoSizeLine({ photoId, filename, size: given, onSave, onOpen }: {
  photoId: string
  filename: string
  size: PhotoSize
  /** Null: only to look at. */
  onSave: ((photoId: string, text: string | null) => Promise<ActionResult<PhotoSize>>) | null
  onOpen: (image: LightboxImage) => void
}) {
  const [size, setSize] = useState(given)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const url = size.picture ? `${imageUrl(photoId, 'full', 'size')}&v=${size.picture}` : null

  async function save(text: string | null) {
    if (!onSave) return
    setBusy(true)
    setError(null)
    try {
      const result = await onSave(photoId, text)
      if (result.ok) {
        setSize(result.data)
      } else setError(result.error.message)
    } catch {
      setError('The size could not be saved. Try again.')
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="mt-2 flex items-start gap-2.5">
      {url ? (
        <button
          type="button"
          title="See the size picture"
          onClick={() => onOpen({ url, thumbUrl: null, alt: `Size of ${filename}`, caption: `${size.measured ?? ''} · measured from the ruler` })}
          className="shrink-0 cursor-zoom-in overflow-hidden rounded-lg focus:outline-none focus-visible:shadow-[0_0_0_2px_var(--ink)]"
        >
          {/* eslint-disable-next-line @next/next/no-img-element -- Loupe's own authenticated image route (D165). */}
          <img src={url} alt="" loading="lazy" decoding="async" className="size-12 object-cover" />
        </button>
      ) : null}
      <div className="min-w-0 flex-1 text-[11.5px] leading-relaxed">
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
          <span className="text-ink">
            <span className="text-muted-foreground">Size </span>
            {size.text || 'none'}
          </span>
          {onSave && size.picture ? (
            <button
              type="button"
              disabled={busy}
              onClick={() => void save(size.edited ? null : '')}
              className="text-[11px] text-muted-foreground underline underline-offset-2 hover:text-ink disabled:opacity-50"
            >
              {size.edited ? 'Put it back' : 'Leave it off'}
            </button>
          ) : null}
        </div>
        {size.problem && !size.edited ? <p className="text-amber">Not measured: {size.problem}</p> : null}
        {size.picture ? (
          <p className="text-[10.5px] text-muted-foreground">
            {size.edited ? 'The size picture is left off the product.' : 'The size picture goes on the product as its second picture.'}
          </p>
        ) : size.text && !size.edited ? (
          <p className="text-[10.5px] text-muted-foreground">No size picture came out for this one, so the product has none.</p>
        ) : null}
        {error ? <p role="alert" className="text-amber">{error}</p> : null}
      </div>
    </div>
  )
}
