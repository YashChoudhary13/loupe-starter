// stub; package D owns it after
import type { CourierLabel } from '@/lib/couriers/types'
import type { SlipOrder } from './types'
export type DelhiveryLabelBlock = (label: Extract<CourierLabel, { courier: 'Delhivery' }>, number: string, order: SlipOrder) => string
/** Delhivery's label on the slip (R1.5). '' = the slip prints its header with the number and barcode. Package D draws it. */
export const delhiveryLabelBlock: DelhiveryLabelBlock = () => ''
