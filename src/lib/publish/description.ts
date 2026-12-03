/**
 * Qimati's clean six-bullet product description.
 *
 * The wording matches the live catalogue after the 2026-08-28 copy pass, but the HTML does not: old
 * products carry pasted WhatsApp classes and heading tags. Loupe stores a
 * plain-text override and owns the small, escaped HTML wrapper (D50).
 */

export const DESCRIPTION_OVERRIDE_MAX_LENGTH = 5_000

const CONTROLLED_MATERIALS = ['304', '316L', 'Brass'] as const

/** The live store's material tags are exactly these three names (D50, 2026-08-28). */
export function isControlledMaterial(material: string | null | undefined): boolean {
  const clean = material?.trim().replace(/\s+/g, ' ') ?? ''
  return (CONTROLLED_MATERIALS as readonly string[]).includes(clean)
}

// Wording approved by the owner on 2026-08-28 (Qimati SEO changelog, same date).
// Qimati is a reseller: no maker verbs ("made", "crafted"), no absolutes, no
// performance guarantees. Brass gets its own first line — it does not rust, it
// warms with wear.
function materialBullet(descriptor: string, material: string): string {
  const clean = material.trim().replace(/\s+/g, ' ')
  if (clean === 'Brass') return 'Premium Brass – warm-toned, durable and easy to care for'
  if (clean === '304' || clean === '316L') {
    return `Premium ${descriptor} – highly durable, rust-resistant and ready for everyday wear`
  }
  return `Premium ${descriptor} – durable and ready for everyday wear`
}

// Owner 2026-11-03: a magnet test is the usual "this is iron, not steel" accusation
// a reseller hears. 304 and 316L can pull a magnet lightly once shaped and polished,
// so every steel and brass listing carries the answer as its second-last bullet.
// A custom material gets no magnet line: we do not know what it is.
export function magnetBullet(material: string): string | null {
  const clean = material.trim().replace(/\s+/g, ' ')
  if (clean === 'Brass') {
    return 'Brass is non-magnetic – only a steel clasp, post or spring may attract a magnet; the brass body and its finish are unaffected'
  }
  if (clean === '304' || clean === '316L') {
    return (
      `May or may not attract a magnet – normal for ${clean} stainless steel after shaping and polishing. ` +
      'Magnet pull does not mean lower grade jewellery: it is the same quality, anti-tarnish and rust-resistant'
    )
  }
  return null
}

const STANDARD_BULLETS = [
  (descriptor: string, material: string) => materialBullet(descriptor, material),
  () => 'Water-resistant for daily wear — remove before swimming, bathing or physical activity',
  () => 'Not fully soap-proof or chemical-proof – avoid harsh chemicals for longer life',
  () => 'Finished in 18KT Gold Tone for a rich luxury look',
  () =>
    'Advanced PVD Coating, not standard plating – long-lasting colour & anti-tarnish',
  (_descriptor: string, material: string) => magnetBullet(material),
  () => 'Extra E-Coating Layer on top – added protection and shine',
] as const

const MATERIAL_DESCRIPTORS: Readonly<Record<string, string>> = {
  '304': '304 Stainless Steel',
  '316L': '316L Stainless Steel',
  Brass: 'Brass',
}

export function materialDescriptor(material: string): string {
  const clean = material.trim().replace(/\s+/g, ' ')
  return MATERIAL_DESCRIPTORS[clean] ?? clean
}

/** D185: the token the material field (a bag's print) replaces, anywhere in a line ("Print: {print}"). */
export const CHOICE_PLACEHOLDER = '{print}'

/**
 * D185: every {print} becomes the material; while none is picked a line holding it is left
 * out, and so is any line that would still hold it, so the token never reaches Shopify.
 */
function fillChoice(lines: readonly string[], material: string | null): string[] {
  const value = material?.trim() ?? ''
  return lines
    .map((line) => (value ? line.replaceAll(CHOICE_PLACEHOLDER, () => value) : line))
    .filter((line) => !line.includes(CHOICE_PLACEHOLDER))
}

/**
 * D183: a category with its own standard text (Jaipur Bags) gets the material as
 * the first bullet, then the category's lines. None of the jewellery bullets
 * (PVD, gold tone, e-coating) and no magnet line: those are claims about metal.
 * D185: a text that holds {print} takes the material there instead of first.
 */
function categoryText(material: string | null, text: string): string {
  const lines = text.split(/\r?\n/)
  const slotted = lines.some((line) => line.includes(CHOICE_PLACEHOLDER))
  return fillChoice([...(slotted ? [] : [material ?? '']), ...lines], material)
    .map((line) => line.trim().replace(/\s+/g, ' ').replace(/^[•*-]\s*/, ''))
    .filter(Boolean)
    .map((line) => `• ${line}`)
    .join('\n')
}

export function defaultDescriptionText(material: string | null, categoryDefault: string | null = null): string {
  if (categoryDefault?.trim()) return categoryText(material, categoryDefault)
  if (!material) return ''
  const descriptor = materialDescriptor(material)
  if (!descriptor) return ''
  return STANDARD_BULLETS.map((line) => line(descriptor, material))
    .filter((line): line is string => line !== null)
    .map((line) => `• ${line}`)
    .join('\n')
}

export function resolveDescriptionText(
  material: string | null,
  override: string | null,
  categoryDefault: string | null = null,
): string {
  // D183: the operator's text or the category's own, as they are — no magnet line on a bag.
  if (categoryDefault?.trim()) {
    const own = override?.trim()
    if (!own) return defaultDescriptionText(material, categoryDefault)
    return own.includes(CHOICE_PLACEHOLDER) ? fillChoice(own.split(/\r?\n/), material).join('\n') : own
  }
  const text = override?.trim() || (material ? defaultDescriptionText(material) : '')
  // Older drafts may have saved the former default as an override. Remove only
  // that known claim fragment, preserving the operator's other wording.
  const cleaned = text.replace(
    /(long-lasting\s+colou?r),\s*(anti-tarnish)\s*&\s*scratch[\s\-\u2010-\u2015]*(?:resistance|resistant|proof)\b/gi,
    '$1 & $2',
  )
  // An operator override keeps its wording but still carries the magnet line, second-last (owner 2026-11-03).
  const magnet = material ? magnetBullet(material) : null
  if (!cleaned || !magnet || /magnet/i.test(cleaned)) return cleaned
  const lines = cleaned.split('\n')
  lines.splice(Math.max(lines.length - 1, 1), 0, `• ${magnet}`)
  return lines.join('\n')
}

function escapeHtml(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;')
}

export function buildDescriptionHtml(
  material: string | null,
  override: string | null,
  categoryDefault: string | null = null,
): string {
  const text = resolveDescriptionText(material, override, categoryDefault)
  const lines = text
    .split(/\r?\n/)
    .map((line) => line.trim().replace(/^[•*-]\s*/, ''))
    .filter(Boolean)

  if (lines.length === 0) return ''
  return `<ul>${lines.map((line) => `<li>${escapeHtml(line)}</li>`).join('')}</ul>`
}
