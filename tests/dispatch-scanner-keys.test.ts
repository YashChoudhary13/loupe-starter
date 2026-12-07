import { describe, expect, it } from 'vitest'
import { BURST_MS, pointerOnly, routeScannerKeys, tabEndsScan } from '@/components/dispatch/scannerKeys'

/** Just enough of a browser to replay a scanner: keys go to the focused element; a character the page did not take is
 * typed into a focused field; in the scan field Enter submits and Tab runs its handler (tabEndsScan) or moves on; Enter or
 * Space on a button clicks it with detail 0, as a browser does for a key, and a tap clicks it with detail 1. */
function desk(withRouter: boolean) {
  const own = (tags: string[]) => (selector: string) => (tags.some(tag => selector.split(',').map(part => part.trim()).includes(tag)) ? {} : null)
  const log = { submitted: [] as string[], pressed: [] as string[], sent: 0 }
  type Element = { name: string; value?: string; closest: (selector: string) => unknown; click?: (event: { detail: number }) => void }
  const field: Element = { name: 'field', value: '', closest: own(['input']) }
  const stop: Element = { name: 'Stop', closest: own([]), click: () => log.pressed.push('Stop') }
  const send: Element = { name: 'Send 2 orders', closest: own([]), click: pointerOnly(() => { log.sent++ }) }
  const typeBox: Element = { name: 'Type field', value: '', closest: own(['input']) }
  const dialog: Element = { name: 'dialog button', closest: own(['dialog[open]']), click: () => log.pressed.push('dialog button') }
  let focused: Element = stop
  let clock = 0
  const listeners: ((event: Event) => void)[] = []
  const doc = { addEventListener: (_: string, fn: (event: Event) => void) => listeners.push(fn), removeEventListener: () => {} } as unknown as Document
  const submit = () => { log.submitted.push(field.value!); field.value = '' }
  if (withRouter) routeScannerKeys(doc, character => { field.value += character; focused = field }, submit, () => clock)
  const key = (k: string, mods: Partial<{ ctrlKey: boolean; altKey: boolean; metaKey: boolean; shiftKey: boolean }> = {}) => {
    let prevented = false
    const event = { key: k, ctrlKey: false, altKey: false, metaKey: false, shiftKey: false, ...mods, target: focused, preventDefault: () => { prevented = true } }
    for (const listener of listeners) listener(event as unknown as Event)
    clock += 5
    if (prevented) return
    if (focused === field && tabEndsScan(event, field.value!)) { submit(); return } // the scan field's own onKeyDown
    if (k === 'Enter') { if (focused === field) submit(); else focused.click?.({ detail: 0 }); return }
    if (k === 'Tab') { focused = stop; return } // focus moves on
    if (k.length === 1 && 'value' in focused) focused.value += k
  }
  const scan = (code: string, end = 'Enter') => { for (const k of code) key(k); key(end) }
  return { field, stop, send, typeBox, dialog, log, key, scan, focus: (element: Element) => { focused = element }, tap: (element: Element) => element.click?.({ detail: 1 }), wait: (ms: number) => { clock += ms } }
}

describe('a USB scanner at the desk (D191)', () => {
  it('a scan typed while the Stop button has focus lands in the scan field whole, and its Enter presses nothing', () => {
    const page = desk(true)
    page.scan('X40000731601')
    expect(page.log.submitted).toEqual(['X40000731601'])
    expect(page.log.pressed).toEqual([])
  })
  it('without the routing the same keys are lost and Enter presses Stop (the failure this guards)', () => {
    const page = desk(false)
    page.scan('X40000731601')
    expect(page.log.submitted).toEqual([]); expect(page.log.pressed).toEqual(['Stop'])
  })
  it('the next scan right after lands too, once each', () => {
    const page = desk(true)
    page.scan('X40000731601'); page.scan('X40000731701')
    expect(page.log.submitted).toEqual(['X40000731601', 'X40000731701'])
  })
  it('leaves a field\'s own typing, an open dialog, modified keys, a space and a lone Enter alone', () => {
    const page = desk(true)
    page.focus(page.typeBox); page.key('A'); page.key('B'); expect(page.typeBox.value).toBe('AB'); expect(page.field.value).toBe('')
    page.focus(page.dialog); page.key('Q'); page.key('Enter'); expect(page.log.pressed).toEqual(['dialog button']); expect(page.field.value).toBe('')
    page.focus(page.stop); page.key('c', { ctrlKey: true }); page.key(' '); expect(page.field.value).toBe('')
    page.key('Enter'); expect(page.log.pressed).toEqual(['dialog button', 'Stop']); expect(page.log.submitted).toEqual([])
  })
  it('once a scan has ended in the field, a person\'s Enter on a button presses it, however soon', () => {
    const page = desk(true)
    page.scan('X40000731601'); page.focus(page.stop); page.key('Enter')
    expect(page.log.submitted).toEqual(['X40000731601']); expect(page.log.pressed).toEqual(['Stop'])
  })
  it('an Enter long after a routed character is a person\'s, not the scanner\'s', () => {
    const page = desk(true)
    page.key('X'); page.focus(page.stop); page.wait(BURST_MS + 1); page.key('Enter')
    expect(page.log.pressed).toEqual(['Stop']); expect(page.log.submitted).toEqual([])
  })
})

describe('a club waiting for its tap: only a tap or click sends it (D191)', () => {
  it('a scan while Send has focus sends nothing and is submitted as its own scan, ended by Enter', () => {
    const page = desk(true)
    page.focus(page.send); page.scan('X40000731701')
    expect(page.log.sent).toBe(0); expect(page.log.submitted).toEqual(['X40000731701'])
  })
  it('the same with a scanner that ends with Tab', () => {
    const page = desk(true)
    page.focus(page.send); page.scan('X40000731701', 'Tab')
    expect(page.log.sent).toBe(0); expect(page.log.submitted).toEqual(['X40000731701'])
  })
  it('a lone Enter or Space on a focused Send sends nothing; a real tap sends once', () => {
    const page = desk(true)
    page.focus(page.send); page.key('Enter'); expect(page.log.sent).toBe(0)
    page.tap(page.send); expect(page.log.sent).toBe(1)
  })
  it('Shift+Tab in the scan field still moves focus back, never sends', () => {
    expect(tabEndsScan({ key: 'Tab', ctrlKey: false, altKey: false, metaKey: false, shiftKey: true }, 'X1')).toBe(false)
    expect(tabEndsScan({ key: 'Tab', ctrlKey: false, altKey: false, metaKey: false, shiftKey: false }, '')).toBe(false)
  })
})
