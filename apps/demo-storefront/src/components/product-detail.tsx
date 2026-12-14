"use client"

import Link from "next/link"
import {
  ErrorNotice,
  LoadingNotice,
  ProductAction,
  useCommerce,
  useProduct,
} from "@exportshop/storefront-kit"
import { ProductArt } from "./product-art"
import { MarketNotice } from "./market-notice"
import { useDemoUi } from "./demo-providers"
import { useDemoCopy } from "./use-demo-copy"

export function ProductDetail({ handle }: { handle: string }) {
  const commerce = useCommerce()
  const { openCart } = useDemoUi()
  const { t, locale } = useDemoCopy()
  const query = useProduct(handle, {
    marketId: commerce.market?.id,
    locale,
  })
  const product = query.product
  const staleForMarket =
    product &&
    commerce.market?.id &&
    ((commerce.market.id === "eu" && product.currencyCode.toLowerCase() !== "eur") ||
      (commerce.market.id === "us" && product.currencyCode.toLowerCase() !== "usd"))

  if (query.loading || staleForMarket) {
    return <LoadingNotice>{t("loadingProducts")}</LoadingNotice>
  }
  if (query.error && !product) {
    return <ErrorNotice error={query.error} onRetry={query.reload} retryLabel={t("reloadProduct")} />
  }
  if (!product || staleForMarket) {
    return (
      <div className="not-found-panel">
        <h1>{t("productNotFound")}</h1>
        <Link className="text-link" href="/products">← {t("backToCatalog")}</Link>
      </div>
    )
  }

  return (
    <div className="product-detail">
      <div className="product-detail-art">
        <ProductArt handle={product.handle} title={product.title} />
        <span className="detail-caption">{t("detailCaption")}</span>
      </div>
      <div className="product-detail-info">
        <Link className="back-link" href="/products">← {t("backToCatalog")}</Link>
        <span className="eyebrow">{product.categoryHandles?.[0] ?? "Demo object"}</span>
        <h1>{product.title}</h1>
        <p className="product-description">{product.description}</p>
        <div className="product-tax-line">
          {product.taxInclusive
            ? locale === "zh" ? "价格已含演示增值税" : "Price includes demo VAT"
            : locale === "zh" ? "价格未含销售税" : "Sales tax calculated after US address"}
        </div>
        <ProductAction
          product={product}
          onOpenCart={openCart}
          addLabel={locale === "zh" ? "加入购物袋" : "Add to shopping bag"}
        />
        <MarketNotice compact />
        <details className="product-details-accordion">
          <summary>{t("detailsSummary")}</summary>
          <p>{t("detailsBody")}</p>
        </details>
      </div>
    </div>
  )
}
