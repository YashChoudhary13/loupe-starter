import { ParcelsScreen } from '@/components/find/ParcelsScreen'
import { requireOperator } from '@/lib/auth/authorize'
import { listParcels } from '@/lib/find/server'

export const dynamic = 'force-dynamic'

export default async function ParcelsPage({ searchParams }: { searchParams: Promise<{ all?: string }> }) {
  await requireOperator('/find/parcels')
  const all = (await searchParams).all === '1'
  return <ParcelsScreen key={String(all)} initial={await listParcels(all)} />
}
