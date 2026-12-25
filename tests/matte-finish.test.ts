/**
 * D240 — "Matte" is an optional chip that writes the title ending "(Matte Finish)". It shares that field
 * with the size and sub-category chips, so each must leave the other's words alone.
 */
import { describe, expect, it } from 'vitest'

import { categorySwitch, type EditorForm } from '@/components/console/DraftEditor'
import type { CategoryOption } from '@/lib/console/types'
import { isMatte, renderTitle, withFinish, withoutFinish } from '@/lib/publish/identity'

describe('the title ending', () => {
  it.each([
    ['', '(Matte Finish)'],
    ['(Small)', '(Small) (Matte Finish)'],
    [' (Light Rose gold) ', '(Light Rose gold) (Matte Finish)'],
    ['(Matte Finish)', '(Matte Finish)'], // never twice
    ['(matte finish) (Small)', '(Small) (Matte Finish)'],
  ])('%j with Matte on is %j', (before, after) => expect(withFinish(before, true)).toBe(after))

  it('goes back to what it was when Matte is taken off', () => {
    for (const ending of ['', '(Small)', '(Matte Polish)']) {
      expect(withFinish(withFinish(ending, true), false)).toBe(ending)
    }
  })

  it('is read back from the saved words, also when somebody typed them', () => {
    expect(isMatte('(Adjustable) (matte finish)')).toBe(true)
    expect(isMatte('(Adjustable)')).toBe(false)
    expect(withoutFinish('(Small) (Matte Finish)')).toBe('(Small)')
  })

  it('reaches the product name', () => {
    expect(renderTitle('Bracelet Kada {n}', 830, withFinish('(Small)', true))).toBe('Bracelet Kada 830 (Small) (Matte Finish)')
  })
})

describe('changing the category', () => {
  const option = (patch: Partial<CategoryOption>): CategoryOption =>
    ({ subcategories: [], materialChoices: null, defaultMaterial: null, ...patch }) as CategoryOption
  const kadas = option({
    id: 'bk', subcategories: [{ id: 'small', name: 'Small', titleLabel: 'Small', bySizes: false, defaultDescription: null }],
  })
  const form = (titleSuffix: string) => ({ titleSuffix, materialId: 'mat', customMaterial: '' }) as EditorForm

  it('drops the size and keeps the finish, which belongs to the piece', () => {
    expect(categorySwitch(form('(Small) (Matte Finish)'), kadas, option({ id: 'nk' })).titleSuffix).toBe('(Matte Finish)')
    expect(categorySwitch(form('(Small)'), kadas, option({ id: 'nk' })).titleSuffix).toBe('')
  })

  it('leaves typed words alone', () => {
    expect(categorySwitch(form('(Huggies) (Matte Finish)'), kadas, option({ id: 'nk' }))).not.toHaveProperty('titleSuffix')
  })
})
