/**
 * R2 prefixes that hold a photographer's real photograph, or a photograph an
 * operator took to identify stock. Nothing in Loupe deletes these — not
 * retention, not the discard of a held photograph. They are the only real
 * images of the products and the references the SKU matcher is built on
 * (docs/LOUPE-INTEGRATION-PLAN.md §1.3, 2026-08-21).
 * One exception, with its own rule and its own code: a product's raw photographs go
 * once it has been sold out for a week (`sold-out.ts`, D243).
 *
 *   originals/   the immutable copy the enhancement worker writes
 *   manual/      the browser-uploaded source (ready images and D103 raw uploads)
 *   references/  copies registered for the matcher
 *   identify/    photographs taken on the /identify screen
 *   intake/      supplier photographs sent from a phone to the Enhance jobs page (D143)
 */
export const PROTECTED_KEY_PREFIXES = [
  'originals/',
  'manual/',
  'references/',
  'identify/',
  'intake/',
] as const

export function isProtectedKey(key: string): boolean {
  return PROTECTED_KEY_PREFIXES.some((prefix) => key.startsWith(prefix))
}
