import { describe, expect, it } from 'vitest'

import { parseSize, parseSizeEdit, sizeText, sizeToJson } from '@/lib/sizes/text'

const text = (raw: unknown) => sizeText(parseSize(raw))

describe('sizes read from the ruler (D241)', () => {
  it('writes a single piece as height × width, to the half millimetre only under a centimetre', () => {
    expect(text({ parts: [{ name: 'earring', h: 7.7, w: 5.9 }] })).toBe('7.5 × 6 mm (height × width)')
    expect(text({ parts: [{ name: 'earring', h: 52.4, w: 9.96 }] })).toBe('52 × 10 mm (height × width)')
  })

  it('names a pendant whose chain was not measured', () => {
    expect(text({ parts: [{ name: 'pendant', h: 19.8, w: 12.8 }] })).toBe('Pendant 20 × 13 mm (height × width)')
  })

  it('writes a necklace with its pendant, its length in cm and inches, and the extender', () => {
    const necklace = { v: 1, parts: [{ name: 'pendant', h: 19.8, w: 12.8 }], length: { name: 'chain', mm: 387, extender_mm: 47 }, error_mm: 0.17, marks: 42 }
    expect(text(necklace)).toBe('Pendant 20 × 13 mm, chain 39 cm (15 in) + 5 cm extender')
    expect(parseSize(sizeToJson(parseSize(necklace)))).toEqual(parseSize(necklace))
  })

  it('keeps half inches where they matter, and names the parts of a set', () => {
    expect(text({ parts: [], length: { name: 'bracelet', mm: 165 } })).toBe('Bracelet 17 cm (6.5 in)')
    expect(text({ parts: [{ name: 'pendant', h: 30, w: 25 }, { name: 'earring', h: 12, w: 8.2 }] })).toBe('Pendant 30 × 25 mm, earring 12 × 8 mm (height × width)')
  })

  it('refuses what cannot be a piece of jewellery', () => {
    for (const raw of [null, {}, { parts: [] }, { parts: [{ name: 'x<b>', h: 5, w: 5 }] }, { parts: [{ name: 'pendant', h: 0, w: 5 }] }, { parts: [{ name: 'pendant', h: '20', w: 5 }] },
      { parts: [{ name: 'pendant', h: 900, w: 5 }] }, { length: { name: 'chain', mm: 20 } }, { length: { name: 'rope', mm: 400 } }, { length: { name: 'chain', mm: 400, extender_mm: 1000 } }]) {
      expect(() => parseSize(raw), JSON.stringify(raw)).toThrow()
    }
  })

  it('takes a person’s words, an empty size, and the way back to the measured one', () => {
    expect(parseSizeEdit('  20 × 13   mm ')).toBe('20 × 13 mm')
    expect(parseSizeEdit('')).toBe('')
    expect(parseSizeEdit(null)).toBeNull()
    expect(() => parseSizeEdit('<b>big</b>')).toThrow()
    expect(() => parseSizeEdit('x'.repeat(161))).toThrow()
  })
})
