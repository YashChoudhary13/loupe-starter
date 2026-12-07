import { describe, expect, it } from 'vitest'
import { BURST_MS, routeScannerKeys } from '@/components/dispatch/scannerKeys'

/** Just enough of a browser to replay a scanner: keys go to the focused element; a character the page did not take is
 * typed into a focused field; Enter in the field submits its form, Enter on a button presses it. */
function desk(withRouter: boolean) {
  const own = (tags: string[]) => (selector: string) => (tags.some(tag => selector.split(',').map(part => part.trim()).includes(tag)) ? {} : null)
  const field = { name: 'field', value: '', closest: own(['input']) }
  const stop = { name: 'Stop', closest: own([]) }
  const typeBox = { name: 'Type field', value: '', closest: own(['input']) }
  const dialog = { name: 'dialog button', closest: own(['dialog[open]']) }
  const log = { submitted: [] as string[], pressed: [] as string[] }
  let focused: { name: string; value?: string; closest: (selector: string) => unknown } = stop
  let clock = 0
  const listeners: ((event: Event) => void)[] = []
  const doc = { addEventListener: (_: string, fn: (event: Event) => void) => listeners.push(fn), removeEventListener: () => {} } as unknown as Document
  if (withRouter) routeScannerKeys(doc, character => { field.value += character; focused = field }, () => { log.submitted.push(field.value); field.value = '' }, () => clock)
  const key = (k: string, mods: Partial<{ ctrlKey: boolean; altKey: boolean; metaKey: boolean }> = {}) => {
    let prevented = false
    const event = { key: k, ctrlKey: false, altKey: false, metaKey: false, ...mods, target: focused, preventDefault: () => { prevented = true } }
    for (const listener of listeners) listener(event as unknown as Event)
    clock += 5
    if (prevented) return
    if (k === 'Enter') { if (focused === field) { log.submitted.push(field.value); field.value = '' } else log.pressed.push(focused.name); return }
    if (k.length === 1 && 'value' in focused) focused.value += k
  }
  const scan = (code: string) => { for (const k of code) key(k); key('Enter') }
  return { field, stop, typeBox, dialog, log, key, scan, focus: (element: typeof focused) => { focused = element }, wait: (ms: number) => { clock += ms } }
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
