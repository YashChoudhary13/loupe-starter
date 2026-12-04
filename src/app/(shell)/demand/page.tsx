import { Notice } from '@/components/console/primitives'
import { requireOperatorWith } from '@/lib/auth/authorize'
import { readWants, type WantsError } from '@/lib/demand/wants'

export const dynamic = 'force-dynamic'

const FAILURE: Record<WantsError, { title: string; body: string }> = {
  not_configured: { title: 'Demand is not set up on this server.', body: 'Loupe needs the account service’s address and secret to read the requests. Nothing is lost: the requests are kept there.' },
  unreachable: { title: 'The account service did not answer.', body: 'The requests are kept there. Reload this page in a minute.' },
  bad_response: { title: 'The account service answered with something Loupe could not read.', body: 'The requests are kept there. Reload this page; if it stays, the details below say what came back.' },
}

/** D188: sold-out products customers asked for with "Want this?" on qimati.in, most wanted first, as the account service sends them. Read-only. */
export default async function DemandPage() {
  const result = await requireOperatorWith(() => readWants(), '/demand')

  return (
    <main className="loupe-scroll min-h-0 min-w-0 overflow-y-auto pr-1">
      <header className="mb-4">
        <h1 className="text-[26px] font-medium tracking-[-0.025em]">Demand</h1>
        <p className="mt-1 text-[12px] text-muted-foreground">Sold-out products customers asked for with “Want this?”, most wanted first.</p>
      </header>

      {!result.ok ? (
        <Notice tone="plain" title={FAILURE[result.error].title} detail={result.detail}>{FAILURE[result.error].body}</Notice>
      ) : result.products.length === 0 ? (
        <Notice tone="plain" title="No requests yet">When a customer asks for a sold-out product, it shows here with the quantity asked for.</Notice>
      ) : (
        <>
          <ul className="grid grid-cols-[repeat(auto-fill,minmax(150px,1fr))] gap-3">
            {result.products.map((product) => (
              <li key={product.productId} className="rounded-card bg-surface p-2.5">
                <div className="aspect-square overflow-hidden rounded-tile bg-chip">
                  {product.imageUrl ? (
                    // eslint-disable-next-line @next/next/no-img-element -- Shopify's CDN already resizes (width=400 on the URL).
                    <img src={product.imageUrl} alt="" width={400} height={400} loading="lazy" decoding="async" className="size-full object-cover" />
                  ) : (
                    <div className="grid size-full place-items-center text-[11px] text-muted-foreground">No picture</div>
                  )}
                </div>
                <div className="px-1 pb-1 pt-2.5">
                  <div className="text-ink">
                    <b className="text-[24px] font-semibold tracking-[-0.02em]">{product.quantity}</b>
                    <span className="ml-1.5 text-[13px] text-ink-soft">wanted</span>
                  </div>
                  <div className="mt-0.5 line-clamp-2 text-[11.5px] leading-snug text-muted-foreground">{product.title}</div>
                </div>
              </li>
            ))}
          </ul>
          {result.dropped > 0 ? (
            <p className="mt-3 text-[11px] text-muted-foreground">{result.dropped} more {result.dropped === 1 ? 'product' : 'products'} in the answer could not be read and {result.dropped === 1 ? 'is' : 'are'} not shown.</p>
          ) : null}
        </>
      )}
    </main>
  )
}
