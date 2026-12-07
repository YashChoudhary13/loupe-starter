/**
 * A USB scanner types like a keyboard into whatever has focus. After a click on Start, Stop, Type or Lens the focus sits
 * on that button, so the next parcel's characters would be lost and its Enter would press the button (D191, the desk
 * PC). While the scan screen is open, a scan typed outside any text field is routed to the scan field instead: each
 * character is handed over, and the Enter that ends it submits the scan and presses nothing else. Taps raise no key
 * events, so nothing changes on a phone; a text field, a select and an open dialog keep their own keys.
 */
export interface KeyLike {
  key: string; ctrlKey: boolean; altKey: boolean; metaKey: boolean; shiftKey?: boolean; isComposing?: boolean
  target: EventTarget | null; preventDefault(): void
}
/** Keys pressed inside these keep their own meaning. */
const OWN_KEYS = 'input, textarea, select, [contenteditable=""], [contenteditable="true"], dialog[open], [role="dialog"]'
/** A scanner types a whole number in a burst; an Enter this long after the last character is a person's, not the scanner's. */
export const BURST_MS = 1000

function ownsKeys(target: EventTarget | null): boolean {
  const element = target as { closest?: (selector: string) => unknown } | null
  return !!element && typeof element.closest === 'function' && !!element.closest(OWN_KEYS)
}
/** One printable character, no modifier, not a space (a space presses a focused button on purpose). */
export function scanCharacter(event: KeyLike): boolean {
  return !event.ctrlKey && !event.altKey && !event.metaKey && !event.isComposing && event.key.length === 1 && event.key.trim() !== ''
}

/** A scanner ends every scan with Enter, some with Tab. */
const endKey = (event: Pick<KeyLike, 'key' | 'ctrlKey' | 'altKey' | 'metaKey' | 'shiftKey'>) => (event.key === 'Enter' || event.key === 'Tab') && !event.ctrlKey && !event.altKey && !event.metaKey && !event.shiftKey
/** In the scan field, a Tab after a number ends the scan the way Enter does (a scanner set to end with Tab), instead of
 * moving focus on and leaving the number unsent. */
export const tabEndsScan = (event: Pick<KeyLike, 'key' | 'ctrlKey' | 'altKey' | 'metaKey' | 'shiftKey'>, value: string): boolean => event.key === 'Tab' && endKey(event) && value.trim() !== ''
/** A send is confirmed only by a tap or a mouse click, never by a key: a scanner's Enter or Tab must never press it.
 * A click made from the keyboard (Enter or Space on a focused button) has `detail` 0. */
export const pointerOnly = (handler: () => void) => (event: { detail: number }) => { if (event.detail > 0) handler() }

/** Listens on the document (capture) while the scan screen is open; returns the detach. `take` receives a character that
 * belongs in the scan field; `submit` is called for the Enter that ends a routed burst. */
export function routeScannerKeys(doc: Pick<Document, 'addEventListener' | 'removeEventListener'>, take: (character: string) => void, submit: () => void, now: () => number = () => Date.now()): () => void {
  let lastRouted = -Infinity
  const onKey = (raw: Event) => {
    const event = raw as unknown as KeyLike
    if (ownsKeys(event.target)) { if (endKey(event)) lastRouted = -Infinity; return } // the burst ended in a field
    if (scanCharacter(event)) { event.preventDefault(); lastRouted = now(); take(event.key); return }
    if (endKey(event) && now() - lastRouted < BURST_MS) { event.preventDefault(); lastRouted = -Infinity; submit() }
  }
  doc.addEventListener('keydown', onKey, true)
  return () => doc.removeEventListener('keydown', onKey, true)
}
