'use client'

import { useCallback, useEffect, useRef, useState } from 'react'

/** One tab's read from `GET /api/dispatch/view` (D196). It reads each time `shown` turns true (the tab is opened), at
 * once as well when `early` (a badge needs it), and on `reload`; the last answer stays on screen while a new one comes, so a tab never blanks. An older answer that arrives
 * after a newer request is dropped. */
export function useView<T>(query: string, shown: boolean, early = false): { data: T | null; error: string; loading: boolean; reload: () => void } {
  const [data, setData] = useState<T | null>(null)
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(false)
  const latest = useRef(0)
  const reload = useCallback(() => {
    const ask = ++latest.current
    setLoading(true)
    fetch(`/api/dispatch/view?${query}`, { cache: 'no-store' })
      .then(async response => { const body = await response.json(); if (!response.ok) throw new Error(body?.error ?? 'Dispatch could not be read. Reload and try again.'); return body as T })
      .then(body => { if (ask === latest.current) { setData(body); setError('') } })
      .catch(cause => { if (ask === latest.current) setError(cause instanceof Error && cause.message !== 'Failed to fetch' ? cause.message : 'Loupe could not be reached. Check the network, then try again.') })
      .finally(() => { if (ask === latest.current) setLoading(false) })
  }, [query])
  // A read starts after the render that asked for it, never inside it.
  useEffect(() => { if (shown) void Promise.resolve().then(reload) }, [shown, reload])
  useEffect(() => { if (early) void Promise.resolve().then(reload) }, [early, reload])
  return { data, error, loading, reload }
}
