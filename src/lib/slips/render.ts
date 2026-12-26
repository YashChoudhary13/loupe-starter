import { retryableMark } from './progress'
import { guardStops, pickupWords } from '@/lib/flow/owner-stop'
import bwipjs from 'bwip-js/node'
import type { CourierId, CourierLabel } from '@/lib/couriers/types'
import { TOP_LINE } from '@/lib/flow/types'
import { ORIGIN } from './dtdc'
import { delhiveryLabelBlock } from './label-delhivery'
import { MISSING, fmtWhen, lines, num } from './plan'
import { NEED_ADDRESS, type DocumentPage, type SlipAddress, type SlipCarrier, type SlipDocumentRow, type SlipLabel, type SlipLine, type SlipOrder, type SlipStrip } from './types'

/** The slip document: one packing slip per order in the layout of Shopify's own slip, a slim mark strip on top, designed
 * for a black-and-white printer. The Print slips page loads it into a hidden frame and opens the print dialog there (D152);
 * opened on its own it has a Print button. No file is written anywhere.
 * `@page { margin: 0 }` with the margins as padding on each slip: Chrome draws its date/title/URL/page-number lines inside
 * the page margin, so a zero margin is the only way to keep them off the paper whatever the dialog says (seen 2026-10-10). */
const CLS: Record<string, string> = { PACK: 'PACK', HOLD: 'HOLD', CLUB: 'CLUB', 'CLUB + HOLD': 'CLUBHOLD' }
/** The courier line in the middle of the strip (D162), as the packer reads it. DTDC X is the default and says nothing;
 * every other parcel is named (owner, 2026-10-29). Never CHECK COURIER (R1.9, owner): a parcel without a courier waits red. */
export const CARRIER_LABEL: Record<SlipCarrier, string> = { DTDC: '', Delhivery: 'DELHIVERY', 'Speed Post': 'INDIA POST', Tirupati: 'TIRUPATI', International: 'INTERNATIONAL' }
/** A Delhi, NCR or Rajasthan parcel: not booked by Loupe, the desk gives it a D-series number (owner, 2026-12-03, D186). */
export const D_TRACKING = 'D tracking - DTDC'
/** R2.4: printed without a number at the owner's word; the desk uses a sticker from the roll. */
export const ROLL_STICKER = 'ROLL STICKER'
const COURIER_NAME: Record<CourierId, string> = { DTDC: 'DTDC', Delhivery: 'DELHIVERY' }
/** Pages after the first slip print at most this many item lines (design §5, risk 12). */
export const PAGE_LINES = 8
export const esc = (value: unknown): string => String(value ?? '').replace(/[&<>"']/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[ch]!)
const ist = (iso: string) => new Date(iso)
const fmtDate = (iso: string) => ist(iso).toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric', timeZone: 'Asia/Kolkata' })
/** The order's name as a Code 128 barcode, 0.33 mm a bar, for the QC gun: scanned on any Order QC screen it opens the
 * order (D180). An order name the barcode cannot carry prints no barcode; the typed search still opens it. */
export function orderBarcode(name: string): string {
  if (!/^[A-Za-z0-9#-]{1,24}$/.test(name)) return ''
  const svg = bwipjs.toSVG({ bcid: 'code128', text: name, scale: 1, height: 10, includetext: false })
  const modules = Number(/viewBox="0 0 (\d+) /.exec(svg)?.[1])
  return modules ? svg.replace('<svg ', `<svg class=bar preserveAspectRatio="none" style="width:${(modules * 0.33).toFixed(1)}mm" `) : ''
}

/** Strip on the slip, three cells: left PACK, HOLD, CLUB or CLUB + HOLD (CLUB kinds add → and the orders to club with,
 * status under each); middle the courier (D162): DELHIVERY, INDIA POST, TIRUPATI, INTERNATIONAL, D tracking - DTDC,
 * ROLL STICKER, nothing for DTDC X or a slip without a courier; right Need Address. Every other flag stays off the strip
 * (owner, 2026-10-05 and 2026-10-07). CLUB never prints without an order number beside it (D228, owner, 2026-12-22): a slip that
 * names nobody prints PACK or HOLD, and its words say who stays out. Under them, across the strip, the club words written at print (`paper.ts`). */
export function strip(mark: string, strip: SlipStrip, roll = false, orderNumber?: number): string {
  if (guardStops() && strip.ownerCancel?.pickedUp) return `<div class=l><b>STOP</b></div><div class=say>${pickupWords(strip.ownerCancel.parcel ?? orderNumber ?? strip.ownerMembers![0])}</div>`
  if (guardStops() && strip.ownerCancel) return `<div class=l><b>STOP</b></div><div class=say>DTDC booking cancelled (${esc(strip.ownerCancel.note)}). Do not book.</div>`
  const named = strip.with.length ? strip.with : strip.others ?? []
  const word = named.length ? mark : mark === 'CLUB' ? 'PACK' : mark === 'CLUB + HOLD' ? 'HOLD' : mark
  const orders = named.map(other => `<div class=w><b>${other.number}</b><small>${esc(other.status)}</small></div>`).join('')
  const flag = strip.flags.includes(NEED_ADDRESS) ? `<em>${NEED_ADDRESS}</em>` : ''
  const courier = roll || strip.roll ? ROLL_STICKER : !strip.carrier ? '' : strip.carrier === 'DTDC' && strip.dTracking ? D_TRACKING : CARRIER_LABEL[strip.carrier]
  return `<div class=l><b>${esc(word)}</b>${orders ? `<i>→</i>${orders}` : ''}</div><div class=c>${esc(courier)}</div><div class=r>${flag}</div>${strip.words ? `<div class=say>${esc(strip.words)}</div>` : ''}`
}
function address(a: SlipAddress | null, phone = true): string {
  const place = [a?.zip, a?.city, a?.provinceCode].filter(Boolean).join(' ')
  const rows = [a?.name, a?.address1, a?.address2, place, a?.country, ...(phone ? [a?.phone] : [])].filter(Boolean)
  return rows.map(row => `<div>${esc(row)}</div>`).join('') || `<div>${MISSING}</div>`
}
/** The number a page prints and its courier and label (D192): a box or re-send page its own number, a rider the number of
 * the order it travels with (in type only, and none while its words say it waits in a held carrier's parcel, F1), any
 * other page the order's live number. */
export interface PrintedNumber { number: string; courier: CourierId; label: SlipLabel | CourierLabel | undefined; rides: number | null }
export function printedNumber(strip: SlipStrip, page?: DocumentPage): PrintedNumber | null {
  if (guardStops() && strip.ownerCancel) return null
  const tracking = strip.tracking, courier = tracking?.courier ?? 'DTDC'
  if (page?.kind === 'box' || page?.kind === 'resend') {
    const sent = page.kind === 'resend' ? tracking?.resent?.find(item => item.number === page.number) : undefined, own = sent ?? tracking?.boxes?.find(box => box.number === page.number)
    return own ? { number: own.number, courier: sent?.courier ?? courier, label: own.label, rides: null } : null
  }
  if (tracking?.number) return { number: tracking.number, courier, label: tracking.label, rides: null }
  return strip.ridesOn && !strip.waits ? { number: strip.ridesOn.number, courier: strip.ridesOn.courier, label: undefined, rides: strip.ridesOn.order } : null
}
/** The number booked for the slip, in the middle of the header (D184): the courier, the number as a Code 128 barcode the
 * courier's gun reads, and the number in type. A rider prints the order and number it travels with, in type only: never
 * another order's barcode (§2.3). Nothing when the slip has no number. */
export function trackingBlock(printed: PrintedNumber | null): string {
  if (!printed || !/^[A-Z0-9]{8,16}$/.test(printed.number)) return ''
  if (printed.rides !== null) return `<div class=track><small>Travels with</small><b>Qimati${printed.rides}</b><span>${COURIER_NAME[printed.courier]} ${esc(printed.number)}</span></div>`
  const svg = bwipjs.toSVG({ bcid: 'code128', text: printed.number, scale: 1, height: 10, includetext: false })
  const modules = Number(/viewBox="0 0 (\d+) /.exec(svg)?.[1])
  if (!modules) return ''
  return `<div class=track><small>${COURIER_NAME[printed.courier]}</small>${svg.replace('<svg ', `<svg class=tbar preserveAspectRatio="none" style="width:${(modules * 0.4).toFixed(1)}mm" `)}<b>${esc(printed.number)}</b></div>`
}
/** DTDC's own label, redrawn across the slip in the room the shop name, the order block and the two addresses took
 * (D190; owner, 2026-12-07: the slip carries the label's content, not only the number). Everything DTDC prints on its
 * 4x6 label is here: receiver and big pincode, the number as a barcode and in type with its series letter, the ORG and
 * DST branch codes, prepaid, service, mode, pieces, weight, contents, sender, ship and invoice lines, and the reference.
 * The order barcode for the QC gun (D180) stays, beside the reference. Nothing without a live number and its label:
 * the slip then prints the old header. */
export function labelBlock(printed: PrintedNumber | null, order: SlipOrder): string {
  if (!printed || printed.rides !== null) return ''
  const { number, label } = printed
  if (printed.courier === 'Delhivery') return label && 'fields' in label ? delhiveryLabelBlock(label, number, order) : ''
  if (!label || !('org' in label) || !/^[A-Z0-9]{8,16}$/.test(number)) return ''
  const svg = bwipjs.toSVG({ bcid: 'code128', text: number, scale: 1, height: 10, includetext: false })
  const modules = Number(/viewBox="0 0 (\d+) /.exec(svg)?.[1])
  if (!modules) return ''
  const a = order.shippingAddress, pin = (a?.zip ?? '').replace(/\D/g, '')
  const to = [a?.address1, a?.address2, [a?.city, a?.provinceCode, a?.country].filter(Boolean).join(', '), a?.phone ?? order.phone].filter(Boolean).map(row => `<div>${esc(row)}</div>`).join('')
  const cell = (name: string, value: string) => `<span>${name} <b>${esc(value)}</b></span>`
  return `<div class=dl><div class=dl-main>
<div class=dl-to><h6>To</h6><b>${esc(a?.name || MISSING)}</b>${to}<strong>${esc(pin)}</strong></div>
<div class=dl-no><small>DTDC</small>${svg.replace('<svg ', `<svg class=tbar preserveAspectRatio="none" style="width:${(modules * 0.4).toFixed(1)}mm" `)}<b>${esc(number)}</b><i>${esc(number[0])}</i></div>
<div class=dl-codes><div><small>ORG</small><b>${esc(label.org)}</b></div><div><small>DST</small><b>${esc(label.dst)}</b></div><div class=dl-pp>Prepaid<b>Don&#39;t collect money</b></div></div>
</div><div class=dl-line><b>${esc(label.service)}</b>${cell('Mode:', label.mode)}${cell('Pcs:', '001 OF 001')}${cell('Weight:', label.weight)}<span>Artificial Jewellery</span></div>
<div class=dl-foot><div><h6>From</h6>${esc(ORIGIN.name)}, ${esc(ORIGIN.address_line_1)}, ${esc(ORIGIN.address_line_2)}<br>${esc(ORIGIN.city.toUpperCase())}, PIN:${esc(ORIGIN.pincode)}, ${esc(ORIGIN.state.toUpperCase())}, IN</div>
<div>${label.date ? `Ship Date: ${esc(label.date)}<br>` : ''}Ship value: ${esc(order.total.toFixed(2))}<br>Inv Date: ${esc(order.createdAt.slice(0, 10))}</div>
<div class=dl-ref>${orderBarcode(order.name)}<b>Ref. No: ${esc(order.name)}</b></div></div></div>`
}
const itemRow = (line: SlipLine): string => {
  const variant = line.variantTitle && line.variantTitle !== 'Default Title' ? `<div>${esc(line.variantTitle)}</div>` : ''
  return `<tr><td class=pic>${line.imageUrl ? `<img src="${esc(line.imageUrl)}" alt="" loading="eager">` : '<i></i>'}</td><td><div>${esc(line.title)}</div>${variant}<div>${esc(line.sku || MISSING)}</div></td><td class=q>${line.unfulfilledQuantity} of ${line.quantity}</td></tr>`
}
const pageLine = (line: { title: string; sku: string | null; quantity: number }, removed = false): string =>
  `<tr${removed ? ' class=gone' : ''}><td class=pic><i></i></td><td><div>${esc(line.title)}</div><div>${esc(line.sku || MISSING)}</div>${removed ? '<b>Removed, do not pack</b>' : ''}</td><td class=q>${line.quantity}</td></tr>`
/** The items of a page: the whole list on a first slip; only the added and removed lines on an "Order edited" page (R5.3);
 * at most 8 lines on any other page, then how many more are on the slip printed before. */
function items(order: SlipOrder, page: DocumentPage | undefined): string {
  if (page?.kind === 'added') return [...(page.detail.added ?? []).map(line => pageLine(line)), ...(page.detail.removed ?? []).map(line => pageLine(line, true))].join('')
  const all = lines(order)
  if (!page || page.kind === 'slip' || !page.firstPrinted || all.length <= PAGE_LINES) return all.map(itemRow).join('')
  const more = all.length - PAGE_LINES
  return all.slice(0, PAGE_LINES).map(itemRow).join('') + `<tr><td></td><td colspan=2 class=more>${more} more line${more === 1 ? '' : 's'} on the slip printed ${esc(fmtDate(page.firstPrinted))}</td></tr>`
}
/** D215 (R4.5 as the owner changed it on 16 Dec 2026): a released page that settled bare (`RELEASE_STRIP=on` when it printed,
 * `print.ts`) is the order and "Hold -> In progress" on top, the strip and the label (the old header for a courier without
 * one), no items: the desk takes the parcel from the hold section and labels it, and never packs it again. */
export function slip(row: SlipDocumentRow, order: SlipOrder | undefined): string {
  if (guardStops() && row.strip.ownerCancel) return `<section class="slip PACK" data-order="${esc(row.order_name)}"><div class=topline>${esc(row.order_name)}</div><div class=mark>${strip(row.mark, row.strip, false, row.order_number)}</div></section>`
  const kind = row.page?.kind ?? 'slip', roll = !!row.page?.detail.roll, bare = kind === 'released' && !!row.page?.detail.bare
  // Design 2.4 point 11: an edit that only took pieces out says so on top.
  const removedOnly = kind === 'added' && !row.page?.detail.added?.length && !!row.page?.detail.removed?.length
  const top = kind === 'slip' ? '' : `<div class=topline>${bare ? `Order ID: ${esc(row.order_name)}&nbsp;&nbsp;&nbsp;` : ''}${esc(removedOnly ? 'Order edited, removed items' : TOP_LINE[kind])}</div>`
  if (!order) return `<section class="slip PACK" data-order="${esc(row.order_name)}">${top}<div class=mark>${strip(row.mark, row.strip, roll)}</div><header><div class=shop>QIMATI</div><div class=right>${orderBarcode(row.order_name)}<div>Order ${esc(row.order_name)}</div></div></header><p>Shopify could not return this order, so its slip could not be rendered. Open it in Shopify.</p></section>`
  // The customer's own standing note first (D230), then what they wrote on this order.
  const notes = [order.customerNote, order.note].map(note => (note ?? '').split(/\s+/).filter(Boolean).join(' ')).filter(Boolean)
  const printed = roll ? null : printedNumber(row.strip, row.page)
  const head = labelBlock(printed, order) || `<header><div class=shop>QIMATI</div>${trackingBlock(printed)}<div class=right>${orderBarcode(order.name)}<div>Order ${esc(order.name)}</div><div>${esc(fmtDate(order.createdAt))}</div></div></header>
<div class=cols><div><h6>Ship to</h6>${address(order.shippingAddress)}</div><div><h6>Bill to</h6>${address(order.billingAddress, false)}</div></div>`
  // D215: the order's last label on paper is dead (`detail.dead`, written when the page settled): a page with a number of its own
  // covers it, any other (a rider, D tracking, Tirupati, India Post, International, a roll sticker) has it taken off.
  const paste = bare && row.page?.detail.dead ? `<div class=paste>${printed?.rides === null ? 'Paste this label over the old one.' : 'Take the old label off.'}</div>` : ''
  return `<section class="slip ${CLS[row.mark] ?? 'PACK'}" data-order="${esc(order.name)}">${top}${paste}<div class=mark>${strip(row.mark, row.strip, roll)}</div>
${head}
${bare ? '' : `<table><thead><tr><th colspan=2>Items</th><th class=q>Quantity</th></tr></thead><tbody>${items(order, row.page)}</tbody></table>${notes.length ? `<div class=notes><h6>Notes</h6>${notes.map(note => `<div>${esc(note)}</div>`).join('')}</div>` : ''}`}
</section>`
}

export const SLIP_DOCUMENT_HEADERS = { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', 'X-Frame-Options': 'SAMEORIGIN', 'Referrer-Policy': 'no-referrer' } as const
/** `notes`: what the toolbar must also say (a reprint's left-out orders, point 37). */
export interface SlipDocument { rows: readonly SlipDocumentRow[]; orders: readonly SlipOrder[]; title: string; printedBy: string; printedAt: string; backHref: string; notes?: readonly string[] }
export function renderSlipDocument(doc: SlipDocument): string {
  const byId = new Map(doc.orders.map(order => [order.id, order]))
  const rows = doc.rows.filter(row => row.mark !== 'BASELINE').sort((a, b) => a.order_number - b.order_number)
  const slips = rows.map(row => slip(row, byId.get(row.order_id))).join('')
  const missing = rows.filter(row => !byId.has(row.order_id)).map(row => row.order_name)
  const failed = rows.filter(row => retryableMark(row)).map(row => row.order_name)
  // A slip printed before D192 may carry D184's warning: it has no number and needs a sticker from the roll.
  const unbooked = rows.filter(row => row.strip.tracking?.error && !row.strip.tracking.number).map(row => `${row.order_name} (${row.strip.tracking!.error})`)
  const first = rows[0] ? num(rows[0].order_name) : 0, last = rows.length ? num(rows[rows.length - 1].order_name) : 0
  const summary = `${rows.length} slip${rows.length === 1 ? '' : 's'}${rows.length ? ` · Qimati${first} to Qimati${last}` : ''} · printed ${esc(fmtWhen(doc.printedAt))} IST by ${esc(doc.printedBy)}`
  const warnings = [
    ...(failed.length ? [`Not marked In progress in Shopify (mark by hand or use Retry on the Print slips page): ${failed.join(', ')}`] : []),
    ...(missing.length ? [`Could not be read from Shopify: ${missing.join(', ')}`] : []),
    ...(unbooked.length ? [`No tracking number on these slips, printed before the print queue: use a sticker from the roll. ${unbooked.join('; ')}`] : []),
    ...(doc.notes ?? []),
  ].map(text => `<p class=warn>${esc(text)}</p>`).join('')
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(doc.title)}</title><style>
@page{size:A4;margin:0}
body{font:10px/1.45 "Helvetica Neue",Helvetica,Arial,sans-serif;color:#000;margin:0;background:#fff}
.toolbar{font-size:14px;line-height:1.5;padding:16px 20px;max-width:760px;margin:auto}.toolbar h1{font-size:18px;margin:0 0 6px}.toolbar button{background:#111;color:#fff;border:0;border-radius:999px;padding:10px 22px;cursor:pointer;font:inherit}.toolbar a{color:#111;margin-left:14px}.warn{color:#a8302a;font-weight:600}
.slip{break-after:page}.slip:last-child{break-after:auto}
.topline{border:2px solid #000;background:#000;color:#fff;font-size:15px;font-weight:700;letter-spacing:.04em;text-align:center;padding:5px 10px;margin-bottom:3mm;-webkit-print-color-adjust:exact;print-color-adjust:exact}
.paste{border:2px solid #000;font-size:13px;font-weight:700;text-align:center;padding:4px 10px;margin-bottom:3mm}
td.more{font-size:10px;font-style:italic;padding-top:8px}tr.gone td{text-decoration:line-through}tr.gone b{display:block;text-decoration:none;font-size:11px}
.mark{display:grid;grid-template-columns:1fr auto 1fr;align-items:center;gap:10px;padding:4px 10px;border:2px solid #000;border-radius:3px;background:#fff;color:#000;margin-bottom:9mm;-webkit-print-color-adjust:exact;print-color-adjust:exact}
.l{display:flex;align-items:center;gap:14px}.l>b{font-size:13px;letter-spacing:.05em;white-space:nowrap}.mark i{font-style:normal;font-size:14px}
.c{font-size:13px;font-weight:700;letter-spacing:.1em;white-space:nowrap;text-align:center}.r{justify-self:end}
.w{display:flex;flex-direction:column;line-height:1.15}.w b{font-size:12px}.w small{font-size:8px;text-transform:uppercase;letter-spacing:.03em}.say{grid-column:1/-1;font-size:11px;font-weight:700;line-height:1.3;padding-top:3px;border-top:1px solid currentColor}
.mark em{font-style:normal;font-weight:700;font-size:12px;white-space:nowrap;padding:1px 7px;border:1.5px solid currentColor;border-radius:3px}
.PACK .mark{border-color:#b5b5b5;color:#555}.PACK .l>b{font-size:11px}.PACK .c,.PACK .mark em{color:#000}.HOLD .mark,.CLUBHOLD .mark{background:#000;color:#fff}
header{display:flex;justify-content:space-between;align-items:flex-start;margin-bottom:9mm}.shop{font-size:19px;letter-spacing:.02em}.right{text-align:right}.bar{display:block;height:10mm;margin:0 0 2mm auto}
.track{text-align:center;line-height:1.2}.track small{display:block;font-size:9px;font-weight:700;letter-spacing:.08em}.track span{display:block;font-size:11px}.tbar{display:block;height:13mm;margin:1mm auto}.track b{font-size:13px;letter-spacing:.06em}
.dl{border:1.5px solid #000;margin-bottom:7mm;break-inside:avoid;font-size:9px;line-height:1.3}.dl h6{margin:0 0 2px}.dl small{display:block;font-size:8px;font-weight:700;letter-spacing:.08em}
.dl-main{display:grid;grid-template-columns:1fr 60mm 25mm}.dl-main>div{padding:2mm 2.5mm}.dl-main>div+div{border-left:1.5px solid #000}
.dl-to{font-size:11px;font-weight:700;line-height:1.25;display:flex;flex-direction:column}.dl-to h6{font-size:9px}.dl-to strong{font-size:27px;line-height:1;margin-top:auto;padding-top:1.5mm;letter-spacing:.02em}
.dl-no{text-align:center}.dl-no .tbar{height:12mm;margin:1mm auto}.dl-no b{display:block;font-size:14px;letter-spacing:.05em}.dl-no i{display:inline-block;font-style:normal;font-weight:700;font-size:24px;line-height:1;border:2.5px solid #000;padding:1mm 4mm;margin-top:1.5mm}
.dl-codes{padding:0!important;display:flex;flex-direction:column;text-align:center}.dl-codes>div{flex:1;display:flex;flex-direction:column;justify-content:center;padding:1mm}.dl-codes>div+div{border-top:1.5px solid #000}.dl-codes b{font-size:19px;line-height:1}.dl-pp b{font-size:9px;line-height:1.2;display:block}
.dl-line{display:flex;justify-content:space-between;align-items:baseline;gap:3mm;padding:1mm 2.5mm;border-top:1.5px solid #000;border-bottom:1.5px solid #000;font-size:10px}.dl-line>b{font-size:13px}
.dl-foot{display:grid;grid-template-columns:1fr auto auto;gap:4mm;padding:1.5mm 2.5mm;align-items:center}.dl-ref{text-align:right}.dl-ref .bar{height:7mm;margin:0 0 1mm auto}
.cols{display:grid;grid-template-columns:1fr 1fr;gap:12px;margin-bottom:7mm}h6{margin:0 0 7px;font-size:8.5px;font-weight:700;text-transform:uppercase;letter-spacing:.03em}
table{width:100%;border-collapse:collapse;border-top:2px solid #000;border-bottom:2px solid #000}
th{font-size:8.5px;text-transform:uppercase;letter-spacing:.03em;text-align:left;padding:14px 0 10px}th.q,td.q{text-align:right;white-space:nowrap}
td{padding:6px 0;vertical-align:middle}td.pic{width:58px}td.pic img,td.pic i{display:block;width:48px;height:48px;object-fit:cover;background:#eee}
tr{break-inside:avoid}.notes{margin-top:7mm;padding:8px 10px;border:2px solid #000;border-radius:3px;font-size:16px;font-weight:700;line-height:1.3;break-inside:avoid}.notes h6{font-size:11px}
@media screen{body{background:#e9e7e3}.slip{background:#fff;max-width:150mm;margin:16px auto;padding:10mm 30mm 14mm;box-shadow:0 1px 4px rgba(0,0,0,.15)}}
@media print{.toolbar{display:none}.slip{padding:10mm 30mm 14mm;box-sizing:border-box}}
</style></head><body><div class="toolbar"><h1>Qimati packing slips</h1><p>${summary}</p>${warnings}<p>A4, 100% scale, browser headers and footers off. <button type="button" onclick="window.print()">Print</button><a href="${esc(doc.backHref)}">Back to Print slips</a></p></div>
<main>${slips}</main></body></html>`
}
