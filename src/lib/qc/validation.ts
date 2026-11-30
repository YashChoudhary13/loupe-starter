import type { QcCommand } from './types'

export function orderGid(value: string): string {
  const id = value.replace(/^gid:\/\/shopify\/Order\//, '')
  if (!/^[1-9]\d{0,22}$/.test(id)) throw new Error('Open a valid Shopify order from the QC list.')
  return `gid://shopify/Order/${id}`
}

export function parseQcCommand(value: unknown): QcCommand {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Invalid QC request.')
  const input = value as Record<string, unknown>
  const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
  if (typeof input.requestId !== 'string' || !uuid.test(input.requestId)) throw new Error('Retry from the QC screen so the scan can be saved once.')
  if (!['scan', 'complete', 'reset', 'undo', 'clear_extra', 'short'].includes(String(input.action))) throw new Error('Unknown QC action.')
  const command: QcCommand = { action: input.action as QcCommand['action'], requestId: input.requestId }
  if (command.action === 'scan') {
    if (!Number.isSafeInteger(input.expectedGeneration) || Number(input.expectedGeneration) < 1) throw new Error('Refresh the current QC checklist before scanning.')
    command.expectedGeneration = Number(input.expectedGeneration)
    if (typeof input.code !== 'string' || !/^[\x21-\x7e]{1,64}$/.test(input.code.trim())) throw new Error('Scan a barcode or SKU of 1–64 characters. Spaces and control characters are not supported.')
    command.code = input.code.trim()
  } else {
    if (!Number.isSafeInteger(input.expectedVersion) || Number(input.expectedVersion) < 0) throw new Error('Refresh this order before continuing.')
    command.expectedVersion = Number(input.expectedVersion)
  }
  if (command.action === 'undo') {
    if (typeof input.undoEventId !== 'string' || !uuid.test(input.undoEventId)) throw new Error('Choose a saved scan to undo.')
    command.undoEventId = input.undoEventId
  }
  if (command.action === 'clear_extra') {
    if (typeof input.extraEventId !== 'string' || !uuid.test(input.extraEventId)) throw new Error('Choose an extra item to confirm it was removed.')
    command.extraEventId = input.extraEventId
  }
  if (command.action === 'short') {
    if (typeof input.lineId !== 'string' || !/^gid:\/\/shopify\/LineItem\/[1-9]\d{0,22}$/.test(input.lineId)) throw new Error('Choose an order line to mark short.')
    command.lineId = input.lineId
  }
  if (command.action === 'reset' || command.action === 'undo' || command.action === 'short') {
    // The checkers are no longer asked for a reason (owner, 30 Nov 2026). The database still wants one on every
    // count-changing correction, so a correction sent without one is recorded under a fixed word.
    const given = typeof input.reason === 'string' ? input.reason.trim() : ''
    if (given.length > 240) throw new Error('Keep the reason under 240 characters.')
    command.reason = given.length >= 3 ? given : { reset: 'Recount', undo: 'Undo', short: 'Not available' }[command.action]
  }
  return command
}
