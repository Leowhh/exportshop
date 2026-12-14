"use client"

import { useCommerce } from "@exportshop/storefront-kit"
import { getMarketPresentation } from "../lib/markets"
import { useDemoCopy } from "./use-demo-copy"

export function MarketNotice({ compact = false }: { compact?: boolean }) {
  const commerce = useCommerce()
  const { locale } = useDemoCopy()
  const presentation = getMarketPresentation(commerce.market, locale)

  return (
    <aside className={`market-notice${compact ? " market-notice-compact" : ""}`} data-market={presentation.marketId}>
      <div className="market-notice-heading">
        <span className="market-dot" aria-hidden="true" />
        <strong>{presentation.taxBadge}</strong>
      </div>
      {!compact ? (
        <>
          <p>{presentation.taxTitle}</p>
          <p className="muted">{presentation.taxBody}</p>
        </>
      ) : (
        <p className="muted">{presentation.taxTitle}</p>
      )}
      <p className="market-shipping">{presentation.shippingNote}</p>
    </aside>
  )
}
