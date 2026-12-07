import bwipjs from 'bwip-js/node'
import { ORIGIN } from './dtdc'
import { MISSING, fmtWhen, lines, num } from './plan'
import { NEED_ADDRESS, type SlipAddress, type SlipCarrier, type SlipDocumentRow, type SlipOrder, type SlipStrip } from './types'

/** The slip document: one packing slip per order in the layout of Shopify's own slip, a slim mark strip on top, designed
 * for a black-and-white printer. The Print slips page loads it into a hidden frame and opens the print dialog there (D152);
 * opened on its own it has a Print button. No file is written anywhere.
 * `@page { margin: 0 }` with the margins as padding on each slip: Chrome draws its date/title/URL/page-number lines inside
 * the page margin, so a zero margin is the only way to keep them off the paper whatever the dialog says (seen 2026-10-10). */
const CLS: Record<string, string> = { PACK: 'PACK', HOLD: 'HOLD', CLUB: 'CLUB', 'CLUB + HOLD': 'CLUBHOLD' }
/** The courier line in the middle of the strip (D162), as the packer reads it. DTDC is the default and says nothing;
 * only a parcel leaving DTDC is named (owner, 2026-10-29: Delhivery orders are kept on a list). */
export const CARRIER_LABEL: Record<SlipCarrier, string> = { DTDC: '', Delhivery: 'DELHIVERY', 'Speed Post': 'INDIA POST', Tirupati: 'TIRUPATI', International: 'INTERNATIONAL' }
export const CHECK_COURIER = 'CHECK COURIER'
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
 * status under each); middle the courier (D162): DELHIVERY, INDIA POST or TIRUPATI, CHECK COURIER when the check failed,
 * nothing for DTDC or when there was nothing to check; right Need Address. Every other flag stays off the strip (owner, 2026-10-05 and 2026-10-07). */
export function strip(mark: string, strip: SlipStrip): string {
  const orders = strip.with.map(other => `<div class=w><b>${other.number}</b><small>${esc(other.status)}</small></div>`).join('')
  const flag = strip.flags.includes(NEED_ADDRESS) ? `<em>${NEED_ADDRESS}</em>` : ''
  const courier = strip.carrier === undefined ? '' : strip.carrier === null ? CHECK_COURIER : CARRIER_LABEL[strip.carrier]
  return `<div class=l><b>${esc(mark)}</b>${orders ? `<i>→</i>${orders}` : ''}</div><div class=c>${courier}</div><div class=r>${flag}</div>`
}
function address(a: SlipAddress | null, phone = true): string {
  const place = [a?.zip, a?.city, a?.provinceCode].filter(Boolean).join(' ')
  const rows = [a?.name, a?.address1, a?.address2, place, a?.country, ...(phone ? [a?.phone] : [])].filter(Boolean)
  return rows.map(row => `<div>${esc(row)}</div>`).join('') || `<div>${MISSING}</div>`
}
/** The DTDC number booked for the slip, in the middle of the header (D184): the word, the number as a Code 128 barcode
 * the courier's gun reads, and the number in type. Nothing when the slip has no live number. */
export function trackingBlock(strip: SlipStrip): string {
  const number = strip.tracking?.number
  if (!number || !/^[A-Z0-9]{8,16}$/.test(number)) return ''
  const svg = bwipjs.toSVG({ bcid: 'code128', text: number, scale: 1, height: 10, includetext: false })
  const modules = Number(/viewBox="0 0 (\d+) /.exec(svg)?.[1])
  if (!modules) return ''
  return `<div class=track><small>DTDC</small>${svg.replace('<svg ', `<svg class=tbar preserveAspectRatio="none" style="width:${(modules * 0.4).toFixed(1)}mm" `)}<b>${esc(number)}</b></div>`
}
/** DTDC's own label, redrawn across the slip in the room the shop name, the order block and the two addresses took
 * (D190; owner, 2026-12-07: the slip carries the label's content, not only the number). Everything DTDC prints on its
 * 4x6 label is here: receiver and big pincode, the number as a barcode and in type with its series letter, the ORG and
 * DST branch codes, prepaid, service, mode, pieces, weight, contents, sender, ship and invoice lines, and the reference.
 * The order barcode for the QC gun (D180) stays, beside the reference. Nothing without a live number and its label:
 * the slip then prints the old header. */
export function labelBlock(strip: SlipStrip, order: SlipOrder): string {
  const number = strip.tracking?.number, label = strip.tracking?.label
  if (!number || !label || !('org' in label) || !/^[A-Z0-9]{8,16}$/.test(number)) return ''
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
export function slip(row: SlipDocumentRow, order: SlipOrder | undefined): string {
  if (!order) return `<section class="slip PACK"><div class=mark>${strip(row.mark, row.strip)}</div><header><div class=shop>QIMATI</div><div class=right>${orderBarcode(row.order_name)}<div>Order ${esc(row.order_name)}</div></div></header><p>Shopify could not return this order, so its slip could not be rendered. Open it in Shopify.</p></section>`
  const items = lines(order).map(line => {
    const variant = line.variantTitle && line.variantTitle !== 'Default Title' ? `<div>${esc(line.variantTitle)}</div>` : ''
    return `<tr><td class=pic>${line.imageUrl ? `<img src="${esc(line.imageUrl)}" alt="" loading="eager">` : '<i></i>'}</td><td><div>${esc(line.title)}</div>${variant}<div>${esc(line.sku || MISSING)}</div></td><td class=q>${line.unfulfilledQuantity} of ${line.quantity}</td></tr>`
  }).join('')
  const note = (order.note ?? '').split(/\s+/).filter(Boolean).join(' ')
  const top = labelBlock(row.strip, order) || `<header><div class=shop>QIMATI</div>${trackingBlock(row.strip)}<div class=right>${orderBarcode(order.name)}<div>Order ${esc(order.name)}</div><div>${esc(fmtDate(order.createdAt))}</div></div></header>
<div class=cols><div><h6>Ship to</h6>${address(order.shippingAddress)}</div><div><h6>Bill to</h6>${address(order.billingAddress, false)}</div></div>`
  return `<section class="slip ${CLS[row.mark] ?? 'PACK'}" data-order="${esc(order.name)}"><div class=mark>${strip(row.mark, row.strip)}</div>
${top}
<table><thead><tr><th colspan=2>Items</th><th class=q>Quantity</th></tr></thead><tbody>${items}</tbody></table>${note ? `<div class=notes><h6>Notes</h6><div>${esc(note)}</div></div>` : ''}
</section>`
}

export const SLIP_DOCUMENT_HEADERS = { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', 'X-Frame-Options': 'SAMEORIGIN', 'Referrer-Policy': 'no-referrer' } as const
export interface SlipDocument { rows: readonly SlipDocumentRow[]; orders: readonly SlipOrder[]; title: string; printedBy: string; printedAt: string; backHref: string }
export function renderSlipDocument(doc: SlipDocument): string {
  const byId = new Map(doc.orders.map(order => [order.id, order]))
  const rows = doc.rows.filter(row => row.mark !== 'BASELINE').sort((a, b) => a.order_number - b.order_number)
  const slips = rows.map(row => slip(row, byId.get(row.order_id))).join('')
  const missing = rows.filter(row => !byId.has(row.order_id)).map(row => row.order_name)
  const failed = rows.filter(row => row.progress === 'failed').map(row => row.order_name)
  const unchecked = rows.filter(row => row.strip.carrier === null).map(row => row.order_name)
  const unbooked = rows.filter(row => row.strip.tracking?.error).map(row => `${row.order_name} (${row.strip.tracking!.error})`)
  const first = rows[0] ? num(rows[0].order_name) : 0, last = rows.length ? num(rows[rows.length - 1].order_name) : 0
  const summary = `${rows.length} slip${rows.length === 1 ? '' : 's'}${rows.length ? ` · Qimati${first} to Qimati${last}` : ''} · printed ${esc(fmtWhen(doc.printedAt))} IST by ${esc(doc.printedBy)}`
  const warnings = [
    ...(failed.length ? [`Not marked In progress in Shopify (mark by hand or use Retry on the Print slips page): ${failed.join(', ')}`] : []),
    ...(missing.length ? [`Could not be read from Shopify: ${missing.join(', ')}`] : []),
    ...(unchecked.length ? [`Courier not checked (DTDC or Delhivery did not answer, or the Delhivery key is not set), so the slip says ${CHECK_COURIER}: ${unchecked.join(', ')}`] : []),
    ...(unbooked.length ? [`DTDC number problem, check before packing (a slip without a number needs a sticker from the roll; Reprint one order tries again): ${unbooked.join('; ')}`] : []),
  ].map(text => `<p class=warn>${esc(text)}</p>`).join('')
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(doc.title)}</title><style>
@page{size:A4;margin:0}
body{font:10px/1.45 "Helvetica Neue",Helvetica,Arial,sans-serif;color:#000;margin:0;background:#fff}
.toolbar{font-size:14px;line-height:1.5;padding:16px 20px;max-width:760px;margin:auto}.toolbar h1{font-size:18px;margin:0 0 6px}.toolbar button{background:#111;color:#fff;border:0;border-radius:999px;padding:10px 22px;cursor:pointer;font:inherit}.toolbar a{color:#111;margin-left:14px}.warn{color:#a8302a;font-weight:600}
.slip{break-after:page}.slip:last-child{break-after:auto}
.mark{display:grid;grid-template-columns:1fr auto 1fr;align-items:center;gap:10px;padding:4px 10px;border:2px solid #000;border-radius:3px;background:#fff;color:#000;margin-bottom:9mm;-webkit-print-color-adjust:exact;print-color-adjust:exact}
.l{display:flex;align-items:center;gap:14px}.l>b{font-size:13px;letter-spacing:.05em;white-space:nowrap}.mark i{font-style:normal;font-size:14px}
.c{font-size:13px;font-weight:700;letter-spacing:.1em;white-space:nowrap;text-align:center}.r{justify-self:end}
.w{display:flex;flex-direction:column;line-height:1.15}.w b{font-size:12px}.w small{font-size:8px;text-transform:uppercase;letter-spacing:.03em}
.mark em{font-style:normal;font-weight:700;font-size:12px;white-space:nowrap;padding:1px 7px;border:1.5px solid currentColor;border-radius:3px}
.PACK .mark{border-color:#b5b5b5;color:#555}.PACK .l>b{font-size:11px}.PACK .c,.PACK .mark em{color:#000}.HOLD .mark,.CLUBHOLD .mark{background:#000;color:#fff}
header{display:flex;justify-content:space-between;align-items:flex-start;margin-bottom:9mm}.shop{font-size:19px;letter-spacing:.02em}.right{text-align:right}.bar{display:block;height:10mm;margin:0 0 2mm auto}
.track{text-align:center;line-height:1.2}.track small{display:block;font-size:9px;font-weight:700;letter-spacing:.08em}.tbar{display:block;height:13mm;margin:1mm auto}.track b{font-size:13px;letter-spacing:.06em}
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
