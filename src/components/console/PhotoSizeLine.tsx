'use client'

import { useState } from 'react'

import type { ActionResult } from '@/app/(shell)/console/actions'
import type { PhotoSize } from '@/lib/console/types'
import { imageUrl } from '@/lib/images/url'
import { SIZE_TEXT_MAX } from '@/lib/sizes/text'

import type { LightboxImage } from './ImageLightbox'
import { Chip } from './primitives'

/**
 * D241: the size read from the ruler in this photograph, with the picture that shows what was measured. Nobody has
 * to touch it. A change is saved at once, on its own: it belongs to the photograph, not to the product's form.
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
  const [draft, setDraft] = useState<string | null>(null)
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
        setDraft(null)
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
          title="See what was measured"
          onClick={() => onOpen({ url, thumbUrl: null, alt: `Size of ${filename}`, caption: `${size.measured ?? ''} · measured from the ruler` })}
          className="shrink-0 cursor-zoom-in overflow-hidden rounded-lg focus:outline-none focus-visible:shadow-[0_0_0_2px_var(--ink)]"
        >
          {/* eslint-disable-next-line @next/next/no-img-element -- Loupe's own authenticated image route (D165). */}
          <img src={url} alt="" loading="lazy" decoding="async" className="size-12 object-cover" />
        </button>
      ) : null}
      <div className="min-w-0 flex-1 text-[11.5px] leading-relaxed">
        {draft === null ? (
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
            <span className="text-ink">
              <span className="text-muted-foreground">Size </span>
              {size.text || 'none'}
            </span>
            {onSave ? (
              <button type="button" onClick={() => setDraft(size.text)} className="text-[11px] text-muted-foreground underline underline-offset-2 hover:text-ink">
                Edit
              </button>
            ) : null}
          </div>
        ) : (
          <div className="flex flex-wrap items-center gap-1">
            <input
              autoFocus
              value={draft}
              maxLength={SIZE_TEXT_MAX}
              disabled={busy}
              aria-label={`Size of ${filename}`}
              placeholder="Empty shows no size"
              onChange={(event) => setDraft(event.target.value)}
              onKeyDown={(event) => {
                // Inside the publish <form>: Enter saves the size and must never publish the product.
                if (event.key === 'Enter') { event.preventDefault(); void save(draft) }
                if (event.key === 'Escape') { event.preventDefault(); setDraft(null) }
              }}
              className="min-w-0 flex-1 basis-48 rounded-lg border border-border bg-background px-2 py-1 text-[12px]"
            />
            <Chip disabled={busy} onClick={() => void save(draft)}>Save size</Chip>
            {size.edited && size.measured ? <Chip ghost disabled={busy} onClick={() => void save(null)}>Use measured</Chip> : null}
            <Chip ghost disabled={busy} onClick={() => setDraft(null)}>Cancel</Chip>
          </div>
        )}
        {size.problem && !size.edited ? <p className="text-amber">Not measured: {size.problem}</p> : null}
        <p className="text-[10.5px] text-muted-foreground">
          {size.edited ? 'Typed by hand. ' : size.measured ? 'Measured from the ruler. ' : ''}Customers do not see sizes yet.
        </p>
        {error ? <p role="alert" className="text-amber">{error}</p> : null}
      </div>
    </div>
  )
}
