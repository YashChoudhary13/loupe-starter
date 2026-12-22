import { CustomerCouriers } from '@/components/dispatch/CustomerCouriers'
import { requireOperator } from '@/lib/auth/authorize'
import { canChangeParcel } from '@/lib/auth/parcel-access'
import { ShopifyClient } from '@/lib/shopify/client'
import { listCourierCustomers } from '@/lib/shopify/courier-customers'
import { slipShopifyError } from '@/lib/shopify/slip-orders'

export const dynamic = 'force-dynamic'

/** The customers with a courier, an address or a packing note of their own (D227, D230). The same accounts as Change a parcel. */
export default async function CustomerCouriersPage() {
  const allowed = canChangeParcel(await requireOperator('/dispatch/customers'))
  const listed = allowed ? await listCourierCustomers(new ShopifyClient()).then(read => ({ ...read, problem: null }), cause => ({ customers: [], more: false, problem: slipShopifyError(cause) })) : null
  return <main className="flex h-full min-h-0 min-w-0 flex-col gap-3.5 overflow-y-auto">
    <div>
      <h1 className="text-[26px] font-medium tracking-[-0.025em]">Special customers</h1>
      <p className="text-[13px] text-ink-soft">Save what is different about a customer once: their courier, their address when an order comes without one, and a note for the packing desk. Every later order follows it.</p>
    </div>
    {listed ? <CustomerCouriers saved={listed.customers} more={listed.more} problem={listed.problem} />
      : <p className="rounded-card bg-surface p-4 text-[13px] md:p-6">This account cannot change couriers. Ask the owner.</p>}
  </main>
}
