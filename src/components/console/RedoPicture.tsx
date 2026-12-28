'use client'

import { RotateCcw } from 'lucide-react'
import { useState } from 'react'

import type { PhotoSummary } from '@/lib/console/types'

import { Chip } from './primitives'
import { redoAnswer } from './redo'

/** D242: solid, not a ghost chip. The ghost "Re-enhance" of D145 was pressed once in eleven weeks. */
export function RedoButton({ open, onClick }: { open: boolean; onClick: () => void }) {
  return (
    <button
      type="button"
      aria-expanded={open}
      title="Tell Claude what is wrong with this picture. Claude compares it with the phone photograph and corrects it."
      onClick={onClick}
      className="inline-flex items-center gap-1 rounded-pill border border-ink bg-white px-3 py-[6px] text-[11.5px] font-medium text-ink transition-colors hover:bg-ink hover:text-white"
    >
      <RotateCcw className="size-3" aria-hidden />
      Redo
    </button>
  )
}

/** Under the picture's chips: the question while it is asked, the wait while Claude works, and then what Claude did. */
export function RedoPanel({
  photo,
  open,
  onSend,
  onClose,
}: {
  photo: PhotoSummary
  open: boolean
  /** Resolves false when the request was refused; the words then stay in the box. */
  onSend: (note: string) => Promise<boolean>
  onClose: () => void
}) {
  const [text, setText] = useState('')
  const [sending, setSending] = useState(false)

  if (photo.reenhanceJobId) {
    return (
      <div role="status" className="mt-2 rounded-[10px] bg-[#efe8fb] px-2.5 py-2 text-[11.5px] leading-relaxed text-[#5b3fa6]">
        <span className="font-medium">Claude is fixing this picture.</span> Usually about 5 minutes, up to 20 when a batch is running. Go on
        with other products, and publish this one when it is done.
        {photo.reenhanceNote ? <span className="mt-0.5 block text-[#5b3fa6]/80">You wrote: {photo.reenhanceNote}</span> : null}
      </div>
    )
  }

  if (!open) {
    const answer = redoAnswer(photo)
    return answer ? <p className="mt-2 text-[11.5px] leading-relaxed text-ink-soft">{answer}</p> : null
  }

  const note = text.trim()
  async function send() {
    setSending(true)
    const sent = await onSend(note)
    setSending(false)
    if (!sent) return
    setText('')
    onClose()
  }

  return (
    <div className="mt-2 flex flex-col gap-1.5">
      <label className="flex flex-col gap-1 text-[11.5px] font-medium text-ink">
        What is wrong with this picture?
        <textarea
          autoFocus
          rows={3}
          maxLength={500}
          value={text}
          disabled={sending}
          placeholder="Write it your way, Hindi or English. e.g. isme 3 stone hai, 4 bana diya"
          onChange={(event) => setText(event.target.value)}
          className="w-full rounded-[10px] border border-border bg-background px-2.5 py-2 text-[13px] font-normal"
        />
      </label>
      <div className="flex gap-1">
        <Chip selected={note.length > 0} disabled={sending || note.length === 0} onClick={() => void send()}>
          {sending ? 'Sending…' : 'Send to Claude'}
        </Chip>
        <Chip ghost disabled={sending} onClick={onClose}>
          Cancel
        </Chip>
      </div>
    </div>
  )
}
