import { esc } from '@/lib/slips/render'
import { istClock } from '@/lib/slips/auto'
import type { CourierId } from '@/lib/couriers/types'
import { checkNote, holdName, holdSections, holdTotals, isCheck, OWNER_UNREAD, PULL, type CheckGap, type HoldList, type HoldRow } from './hold-list'

/** The hold list on paper (D197, R4.6): read standing, with a pen. The count on top, then per section a tick box, the
 * order number large and the courier beside it; "PRINTED LATE" beside the date when this paper goes out after 5:00 pm.
 * Nothing else: no customer name, phone or address. The look of the
 * packing slips (black-and-white A4, the black HOLD strip, `@page { margin: 0 }` so Chrome prints no header lines);
 * opened on its own the page has a Print button. */

/** The words of one kind of paper: the hold list, or a courier's last check before its pickup (D215). */
interface Paper { title: string; label: string; count: string; end: string }
const HOLD_PAPER = (count: string): Paper => ({ title: 'Qimati hold list', label: 'HOLD LIST', count, end: 'Every order ticked and its parcel set aside? Press Hold list checked in Dispatch.' })
/** D215: the line that says the last check could not be completed, never a silent short list (lead, ruling 3). */
export const gapLine = (gap: CheckGap): string => `The check could not be completed: ${gap.unread ? 'Loupe could not read the parcels.' : `${gap.unchecked} parcel${gap.unchecked === 1 ? '' : 's'} not checked.`}`

/** `late`: this paper goes out after 5:00 pm of its day (`holdListLate`). With the last check's lines on it (D215, AUTO_FULFIL
 * on) the count says "to check"; with the switch off it is byte for byte the paper it always was. */
export function renderHoldList(list: HoldList, late = false, backHref = '/dispatch'): string {
  const { held, labels } = holdTotals(list.rows)
  const paper = HOLD_PAPER(labels ? `${held} held · ${labels} label check${labels === 1 ? '' : 's'}` : `${held} ${list.rows.some(row => isCheck(row.section)) ? 'to check' : 'held'}`)
  if (labels) paper.end = 'Tick each line. Remove old labels. Set aside only the parcels marked to stay. Press Hold list checked in Dispatch.'
  if (list.ownerUnread) paper.end = 'Check the updated list in Dispatch before confirming.'
  return sheet(list, late, backHref, paper)
}
/** D215: a courier's last check before its pickup, printed by the office PC only when it has a line (or could not be
 * completed). The hold list's look; its header names the courier and "before the pickup". */
export function renderCourierCheck(list: HoldList, courier: CourierId, backHref = '/dispatch/print'): string {
  return sheet(list, false, backHref, { title: `Qimati check before the ${courier} pickup`, label: `${courier.toUpperCase()} · BEFORE THE PICKUP`, count: `${list.rows.length} to check`,
    end: 'Every line ticked and its parcel with the hold parcels? Then the packed stack can go.' })
}

function sheet(list: HoldList, late: boolean, backHref: string, paper: Paper): string {
  const date = new Date(`${list.day}T12:00:00+05:30`).toLocaleDateString('en-IN', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'Asia/Kolkata' })
  const held = paper.count
  const sections = holdSections(list.rows).map(({ title, rows }) => {
    const note = (row: HoldRow) => (isCheck(row.section) ? `<small>${esc(checkNote(row))}</small><small>${esc(PULL)}</small>` : row.section === 'owner' ? `<small style="overflow-wrap:anywhere">${esc(checkNote(row))}</small>` : row.parcel ? `<small>in ${esc(String(row.parcel))}&#39;s parcel: lift the hold or take it out</small>` : '')
    const lines = rows.map(row => `<tr><td class=box><i></i></td><td class=no${row.members ? ' style="white-space:normal;font-size:20px"' : ''}>${esc(row.members ? holdName(row) : row.orderName.replace(/\D/g, '') || row.orderName)}</td><td class=co>${esc(row.courier)}${note(row)}</td></tr>`).join('')
    return `<h2>${title} · ${rows.length}</h2><table>${lines}</table>`
  }).join('')
  const warning = list.ownerUnread ? `<p style="padding:2mm 3mm;border:2px solid #000;font-size:16px;font-weight:700">${OWNER_UNREAD}</p>` : ''
  const gap = list.check ? `<p style="margin:8mm 0 0;padding:2mm 3mm;border:2px solid #000;font-size:15px;font-weight:700">${esc(gapLine(list.check))}</p>` : ''
  const printed = list.printedAt ? ` · printed ${esc(istClock(new Date(list.printedAt)))} IST${list.printedBy ? ` by ${esc(list.printedBy)}` : ''}` : ''
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(paper.title)} ${esc(list.day)}</title><style>
@page{size:A4;margin:0}
body{font:12px/1.4 "Helvetica Neue",Helvetica,Arial,sans-serif;color:#000;margin:0;background:#fff}
.toolbar{font-size:14px;line-height:1.5;padding:16px 20px;max-width:760px;margin:auto}.toolbar h1{font-size:18px;margin:0 0 6px}.toolbar button{background:#111;color:#fff;border:0;border-radius:999px;padding:10px 22px;cursor:pointer;font:inherit}.toolbar a{color:#111;margin-left:14px}
.top{display:grid;grid-template-columns:1fr auto 1fr;align-items:center;padding:6px 12px;border:2px solid #000;border-radius:3px;background:#000;color:#fff;-webkit-print-color-adjust:exact;print-color-adjust:exact}
.top b{font-size:15px;letter-spacing:.08em}.top span{font-size:14px;font-weight:700}.top strong{justify-self:end;font-size:26px;line-height:1.1}
h2{margin:9mm 0 1mm;font-size:12px;font-weight:700;text-transform:uppercase;letter-spacing:.04em}
table{width:100%;border-collapse:collapse;border-top:2px solid #000}
tr{break-inside:avoid;border-bottom:1px solid #000}td{padding:2.5mm 0;vertical-align:middle}
td.box{width:14mm}td.box i{display:block;width:9mm;height:9mm;border:2px solid #000;border-radius:2px}
td.no{font-size:32px;font-weight:700;line-height:1;letter-spacing:.02em;font-variant-numeric:tabular-nums;white-space:nowrap;padding-right:6mm}
td.co{font-size:16px;font-weight:700;letter-spacing:.06em;text-align:right;white-space:nowrap}td.co small{display:block;font-size:13px;letter-spacing:.02em;margin-top:1mm;white-space:normal}
.end{margin-top:8mm;font-size:12px}
@media screen{body{background:#e9e7e3}.sheet{background:#fff;max-width:150mm;margin:16px auto;padding:12mm 30mm 14mm;box-shadow:0 1px 4px rgba(0,0,0,.15)}}
@media print{.toolbar{display:none}.sheet{padding:12mm 24mm 14mm;box-sizing:border-box}}
</style></head><body><div class="toolbar"><h1>${esc(paper.title)}</h1><p>${esc(date)} · ${held}${printed}</p><p>A4, 100% scale, browser headers and footers off. <button type="button" onclick="window.print()">Print</button><a href="${esc(backHref)}">Back to Dispatch</a></p></div>
<main class="sheet"><div class="top"><b>${esc(paper.label)}</b><span>${esc(date)}${late ? ' · PRINTED LATE' : ''}</span><strong>${held}</strong></div>
${warning}${gap}${sections}<p class="end">${esc(paper.end)}</p></main></body></html>`
}
