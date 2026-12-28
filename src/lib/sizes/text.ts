/**
 * D241: the size of a piece, read from the ruler in its stock photograph. The runner sends numbers; the words are
 * made here, in one place, so the way a size is written can change without measuring anything again.
 * Pure: the console and the tests import it.
 */
import { AgentInputError } from '@/lib/agent-intake/suggest'

export interface SizePart { readonly name: string; readonly h: number; readonly w: number }
export interface SizeLength { readonly name: 'chain' | 'bracelet' | 'anklet'; readonly mm: number; readonly extenderMm: number | null }
export interface MeasuredSize {
  readonly parts: readonly SizePart[]
  readonly length: SizeLength | null
  /** How well the ruler's marks fit, and how many were read: evidence, never shown to a customer. */
  readonly errorMm: number | null
  readonly marks: number | null
}

export const SIZE_TEXT_MAX = 160
const LENGTHS = ['chain', 'bracelet', 'anklet'] as const

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)

function millimetres(raw: unknown, what: string, min: number, max: number): number {
  if (typeof raw !== 'number' || !Number.isFinite(raw) || raw < min || raw > max) {
    throw new AgentInputError(`${what} must be between ${min} and ${max} mm.`)
  }
  return Math.round(raw * 10) / 10
}

/** What the runner posts, and what the database gives back. Anything that is not a plausible piece of jewellery is refused. */
export function parseSize(raw: unknown): MeasuredSize {
  if (!isObject(raw)) throw new AgentInputError('size must be an object.')
  const parts = raw.parts ?? []
  if (!Array.isArray(parts) || parts.length > 6) throw new AgentInputError('size.parts must be a list of at most 6.')
  const read = parts.map((part: unknown): SizePart => {
    if (!isObject(part) || typeof part.name !== 'string' || !/^[a-z][a-z -]{0,23}$/.test(part.name)) {
      throw new AgentInputError('Every part needs a short lowercase name.')
    }
    return { name: part.name, h: millimetres(part.h, `${part.name} height`, 1, 300), w: millimetres(part.w, `${part.name} width`, 1, 300) }
  })
  let length: SizeLength | null = null
  if (raw.length !== undefined && raw.length !== null) {
    const l = raw.length
    if (!isObject(l) || !(LENGTHS as readonly unknown[]).includes(l.name)) throw new AgentInputError(`size.length.name must be ${LENGTHS.join(', ')}.`)
    length = {
      name: l.name as SizeLength['name'],
      mm: millimetres(l.mm, 'length', 100, 1200),
      extenderMm: l.extender_mm === undefined || l.extender_mm === null ? null : millimetres(l.extender_mm, 'extender', 5, 150),
    }
  }
  if (read.length === 0 && !length) throw new AgentInputError('size has nothing in it.')
  const number = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : null)
  return { parts: read, length, errorMm: number(raw.error_mm), marks: number(raw.marks) }
}

/** The stored shape: what parseSize reads back. */
export function sizeToJson(size: MeasuredSize) {
  return {
    v: 1, parts: size.parts,
    length: size.length ? { name: size.length.name, mm: size.length.mm, extender_mm: size.length.extenderMm } : null,
    error_mm: size.errorMm, marks: size.marks,
  }
}

/** Under a centimetre to the half millimetre, above it to the millimetre: finer than that the ruler does not promise. */
function mm(value: number): string {
  return String(value < 10 ? Math.round(value * 2) / 2 : Math.round(value))
}

/** Necklaces are sold in whole inches; a bracelet's or anklet's half inch matters. */
function inches(value: number): string {
  const raw = value / 25.4
  return String(value >= 300 ? Math.round(raw) : Math.round(raw * 2) / 2)
}

export function sizeText(size: MeasuredSize): string {
  // "Pendant" stays: beside a chain nobody measured, a bare size would read as the whole necklace's.
  const only = size.parts.length === 1 && !size.length && ['earring', 'brooch', 'piece'].includes(size.parts[0].name)
  const words = size.parts.map((part) => (only ? '' : `${part.name} `) + `${mm(part.h)} × ${mm(part.w)} mm`)
  if (size.length) {
    const { name, extenderMm } = size.length
    words.push(`${name} ${Math.round(size.length.mm / 10)} cm (${inches(size.length.mm)} in)${extenderMm ? ` + ${Math.round(extenderMm / 10)} cm extender` : ''}`)
  }
  const line = words.join(', ') + (size.parts.length && !size.length ? ' (height × width)' : '')
  return line.charAt(0).toUpperCase() + line.slice(1)
}

/** A person's own words for a size. '' means show none; null goes back to the measured one. */
export function parseSizeEdit(raw: unknown): string | null {
  if (raw === null) return null
  if (typeof raw !== 'string') throw new AgentInputError('The size must be text.')
  const text = raw.replace(/\s+/g, ' ').trim()
  if (text.length > SIZE_TEXT_MAX) throw new AgentInputError(`The size is longer than ${SIZE_TEXT_MAX} characters.`)
  if (/[<>]/.test(text)) throw new AgentInputError('The size cannot contain < or >.')
  return text
}
