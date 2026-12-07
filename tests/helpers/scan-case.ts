/** Shared by the scan test files: the scanned numbers, the packer, and a line-tone digest. */
export const X = 'X1000000001', X2 = 'X1000000002'
export const by = 'packing@example.test'
export const tones = (lines: { orderName: string; tone: string }[]) => lines.map(line => `${line.orderName} ${line.tone}`)
