/** D234: a series (sizes, numbers, S/M/L, initials) always runs in ascending order, however it was picked. */
import { describe, expect, it } from 'vitest'
import { ascending, ascendingVariants } from '@/lib/publish/variant-order'
import { buildInput, type ProductSetArgs } from '@/lib/shopify/product-set'

const sort = (...values: string[]) => ascending(values, (value) => value)

describe('ascending', () => {
  it('orders by number, not by text or by the order picked', () => {
    expect(sort('8', '6', '7', '9')).toEqual(['6', '7', '8', '9'])
    expect(sort('10', '9', '4.5', '4.25', '4')).toEqual(['4', '4.25', '4.5', '9', '10'])
    expect(sort('US 10', 'US 7')).toEqual(['US 7', 'US 10'])
    expect(sort('10mm', '7mm', '8mm')).toEqual(['7mm', '8mm', '10mm'])
    expect(sort('21st', '3rd', '1st')).toEqual(['1st', '3rd', '21st'])
  })
  it('reads bangle sizes as sixteenths: 2.10 comes after 2.8', () => {
    expect(sort('2.10', '2.8', '2.4', '2.12', '2.6')).toEqual(['2.4', '2.6', '2.8', '2.10', '2.12'])
  })
  it('knows size words and initials', () => {
    expect(sort('Big', 'Small', 'Regular')).toEqual(['Small', 'Regular', 'Big'])
    expect(sort('XL', 'S', 'L', 'M')).toEqual(['S', 'M', 'L', 'XL'])
    expect(sort('Large (8 x 10 in)', 'Small (5 x 6 in)', 'Medium (6 x 8 in)')).toEqual(['Small (5 x 6 in)', 'Medium (6 x 8 in)', 'Large (8 x 10 in)'])
    expect(sort('N', 'R', 'M', 'D')).toEqual(['D', 'M', 'N', 'R'])
  })
  it('puts a name that is no series last, and leaves plain names as they were', () => {
    expect(sort('Adjustable', '8', '6')).toEqual(['6', '8', 'Adjustable'])
    expect(sort('Silver', 'Gold', 'Heart')).toEqual(['Silver', 'Gold', 'Heart'])
  })
})

describe('ascendingVariants', () => {
  const v = (value: string, sizeValue: string | null = null, stock = 1) => ({ value, sizeValue, stock })
  it('moves each size with its own stock', () => {
    expect(ascendingVariants('size', [v('8', null, 80), v('6', null, 60)])).toEqual([v('6', null, 60), v('8', null, 80)])
  })
  it('keeps the colour order and sorts the sizes inside each colour', () => {
    expect(ascendingVariants('colour_size', [v('Silver', '8'), v('Gold', '9'), v('Silver', '6'), v('Gold', '7')]))
      .toEqual([v('Silver', '6'), v('Silver', '8'), v('Gold', '7'), v('Gold', '9')])
    expect(ascendingVariants('colour', [v('Silver'), v('Gold')])).toEqual([v('Silver'), v('Gold')])
  })
})

it('sends the Size choices ascending even when the first colour lacks the smallest', () => {
  const row = (optionValue: string, sizeValue: string) => ({ sku: 'x', price: '1.00', weightG: 0, stock: 1, locationId: 'l', optionValue, sizeValue, linkedMetafieldValue: optionValue })
  const args: ProductSetArgs = { handle: 'h', title: 't', productType: 'Jewellery', tags: [], descriptionHtml: '', material: null, categoryId: 'c', optionName: 'Color', secondaryOptionName: 'Size', variants: [row('Gold', '8'), row('Silver', '6'), row('Silver', '10')] }
  expect((buildInput(args).productOptions as unknown[])[1]).toEqual({ name: 'Size', values: [{ name: '6' }, { name: '8' }, { name: '10' }] })
})
