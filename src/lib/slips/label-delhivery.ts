import bwipjs from 'bwip-js/node'
import { contents, MODE } from '@/lib/couriers/delhivery'
import type { CourierLabel } from '@/lib/couriers/types'
import { ORIGIN } from './dtdc'
import { MISSING } from './plan'
import { esc, orderBarcode } from './render'
import type { SlipOrder } from './types'

export type DelhiveryLabelBlock = (label: Extract<CourierLabel, { courier: 'Delhivery' }>, number: string, order: SlipOrder) => string
/** Delhivery's label on the slip (R1.5, D194), drawn like DTDC's (D190) in the same boxes of the slip's stylesheet:
 * receiver and big pincode, the waybill as a Code 128 barcode and in type, the sort code Delhivery routes by, prepaid,
 * the mode, pieces, weight and contents (D216: the words the booking sent, kept in the label's `desc`; a label without them reads
 * this order's pieces), the return address, ship and invoice lines, and the order barcode for the QC gun
 * (D180) beside the reference. '' without a sort code or a waybill that reads as one: the slip then prints its header
 * with the number, barcode and courier name. */
export const delhiveryLabelBlock: DelhiveryLabelBlock = (label, number, order) => {
  const { sort_code: sort, pt, weight, cd, desc } = label.fields
  if (!sort || !/^\d{10,16}$/.test(number)) return ''
  const svg = bwipjs.toSVG({ bcid: 'code128', text: number, scale: 1, height: 10, includetext: false })
  const modules = Number(/viewBox="0 0 (\d+) /.exec(svg)?.[1])
  if (!modules) return ''
  const a = order.shippingAddress, pin = (a?.zip ?? '').replace(/\D/g, '')
  const to = [a?.address1, a?.address2, [a?.city, a?.provinceCode, a?.country].filter(Boolean).join(', '), a?.phone ?? order.phone].filter(Boolean).map(row => `<div>${esc(row)}</div>`).join('')
  const prepaid = !pt || /pre-?paid/i.test(pt)
  const shipped = /^\d{4}-\d{2}-\d{2}/.test(cd ?? '') ? cd!.slice(0, 10).split('-').reverse().join('-') : ''
  return `<div class=dl><div class=dl-main>
<div class=dl-to><h6>To</h6><b>${esc(a?.name || MISSING)}</b>${to}<strong>${esc(pin)}</strong></div>
<div class=dl-no><small>DELHIVERY</small>${svg.replace('<svg ', `<svg class=tbar preserveAspectRatio="none" style="width:${(modules * 0.4).toFixed(1)}mm" `)}<b>${esc(number)}</b></div>
<div class=dl-codes><div><small>SORT</small><b>${esc(sort)}</b></div><div class=dl-pp>${prepaid ? 'Pre-paid<b>Don&#39;t collect money</b>' : esc(pt)}</div></div>
</div><div class=dl-line><b>${esc(MODE)}</b><span>Pcs: <b>1</b></span>${weight ? `<span>Weight: <b>${esc(weight)} g</b></span>` : ''}<span>${esc(desc || contents([order]).desc)}</span></div>
<div class=dl-foot><div><h6>Return to</h6>${esc(ORIGIN.name)}, ${esc(ORIGIN.address_line_1)}, ${esc(ORIGIN.address_line_2)}<br>${esc(ORIGIN.city.toUpperCase())}, PIN:${esc(ORIGIN.pincode)}, ${esc(ORIGIN.state.toUpperCase())}, IN</div>
<div>${shipped ? `Ship Date: ${esc(shipped)}<br>` : ''}Ship value: ${esc(order.total.toFixed(2))}<br>Inv Date: ${esc(order.createdAt.slice(0, 10))}</div>
<div class=dl-ref>${orderBarcode(order.name)}<b>Ref. No: ${esc(order.name)}</b></div></div></div>`
}
