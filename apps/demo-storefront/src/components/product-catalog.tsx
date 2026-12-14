"use client"

import { useMemo, useState } from "react"
import Link from "next/link"
import {
  ErrorNotice,
  LoadingNotice,
  Price,
  useCommerce,
  useProducts,
  type ProductDTO,
} from "@exportshop/storefront-kit"
import { ProductArt } from "./product-art"
import { useDemoCopy } from "./use-demo-copy"

function categoryLabel(handle: string, t: ReturnType<typeof useDemoCopy>["t"]): string {
  if (handle === "essentials") return t("catEssentials")
  if (handle === "bespoke") return t("catBespoke")
  if (handle === "limited-editions") return t("catLimited")
  if (handle === "archive") return t("catArchive")
  return handle
}

function salesModeLabel(product: ProductDTO, t: ReturnType<typeof useDemoCopy>["t"]): string {
  if (product.salesMode === "inquiry") return t("modeInquiry")
  if (product.salesMode === "waitlist") return t("modeWaitlist")
  if (product.salesMode === "showcase_only") return t("modeShowcase")
  return t("modeOnline")
}

export function ProductCard({ product }: { product: ProductDTO }) {
  const { t, locale } = useDemoCopy()
  return (
    <article className="product-card">
      <Link href={`/products/${encodeURIComponent(product.handle)}`} className="product-art-link">
        <ProductArt handle={product.handle} title={product.title} />
      </Link>
      <div className="product-card-meta">
        <span className="product-mode">{salesModeLabel(product, t)}</span>
        <h3>
          <Link href={`/products/${encodeURIComponent(product.handle)}`}>{product.title}</Link>
        </h3>
        <p>{product.description}</p>
        <div className="product-card-bottom">
          <Price amount={product.minPrice} currencyCode={product.currencyCode} />
          <span className="tax-caption">
            {product.taxInclusive
              ? locale === "zh" ? "含税" : "tax incl."
              : locale === "zh" ? "未税" : "tax excl."}
          </span>
          <Link className="text-link" href={`/products/${encodeURIComponent(product.handle)}`}>
            {locale === "zh" ? "查看" : "View"} →
          </Link>
        </div>
      </div>
    </article>
  )
}

export function ProductCatalog({ showHeading = true }: { showHeading?: boolean }) {
  const commerce = useCommerce()
  const { t, locale } = useDemoCopy()
  const [category, setCategory] = useState<string>("")
  const marketId = commerce.market?.id
  const query = useProducts(
    { category: category || undefined, marketId, locale },
    { enabled: true }
  )

  const categories = useMemo(() => {
    const handles = new Set<string>()
    for (const product of query.products) {
      for (const handle of product.categoryHandles ?? []) handles.add(handle)
    }
    return [...handles]
  }, [query.products])

  const loadingForCurrentMarket =
    query.loading ||
    query.products.some(
      (product) =>
        marketId &&
        ((marketId === "eu" && product.currencyCode.toLowerCase() !== "eur") ||
          (marketId === "us" && product.currencyCode.toLowerCase() !== "usd"))
    )

  return (
    <section className="catalog-section" id="catalog">
      {showHeading ? (
        <div className="section-heading">
          <div>
            <span className="eyebrow">{locale === "zh" ? "精选目录" : "Selected objects"}</span>
            <h2>{t("catalogTitle")}</h2>
          </div>
          <p>{t("catalogBody")}</p>
        </div>
      ) : null}

      <div className="filter-row" aria-label="Product categories">
        <button
          type="button"
          className="filter-button"
          aria-pressed={category === ""}
          onClick={() => setCategory("")}
        >
          {t("all")}
        </button>
        {categories.map((handle) => (
          <button
            key={handle}
            type="button"
            className="filter-button"
            aria-pressed={category === handle}
            onClick={() => setCategory(handle)}
          >
            {categoryLabel(handle, t)}
          </button>
        ))}
      </div>

      <ErrorNotice error={query.error} onRetry={query.reload} retryLabel={t("reloadCatalog")} />
      {loadingForCurrentMarket ? <LoadingNotice>{t("loadingProducts")}</LoadingNotice> : null}

      {!loadingForCurrentMarket && query.products.length > 0 ? (
        <div className="product-grid">
          {query.products.map((product) => (
            <ProductCard key={product.id} product={product} />
          ))}
        </div>
      ) : null}

      {!loadingForCurrentMarket && !query.error && query.products.length === 0 ? (
        <p className="empty-note">{locale === "zh" ? "此分类暂无商品。" : "No products in this category."}</p>
      ) : null}
    </section>
  )
}
