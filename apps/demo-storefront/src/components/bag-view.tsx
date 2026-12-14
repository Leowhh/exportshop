"use client"

import Link from "next/link"
import {
  Button,
  ErrorNotice,
  LoadingNotice,
  Price,
  QuantityControl,
  useCart,
} from "@exportshop/storefront-kit"
import { getCartSummaryPresentation } from "../lib/markets"
import { useDemoCopy } from "./use-demo-copy"

export function BagView() {
  const cartState = useCart()
  const { cart, items, itemCount, loading, setQuantity, removeItem } = cartState
  const { t, locale } = useDemoCopy()

  if (cartState.loading && !cart) return <LoadingNotice>Loading shopping bag…</LoadingNotice>

  return (
    <div className="bag-page">
      <div className="page-heading">
        <span className="eyebrow">{locale === "zh" ? "签名 Cookie 购物袋" : "Signed-cookie bag"}</span>
        <h1>{t("bagTitle")} {itemCount > 0 ? <span className="title-count">{itemCount}</span> : null}</h1>
      </div>

      <ErrorNotice error={cartState.error} onRetry={() => void cartState.refresh().catch(() => undefined)} />

      {!cart || items.length === 0 ? (
        <div className="empty-state-large">
          <span className="empty-object" aria-hidden="true">○</span>
          <h2>{t("bagEmpty")}</h2>
          <p>{t("bagEmptyBody")}</p>
          <Link className="button-link button-primary" href="/products">{t("continueShopping")}</Link>
        </div>
      ) : (
        <div className="bag-layout">
          <section className="bag-lines" aria-label="Bag items">
            {items.map((line) => (
              <article className="bag-line" key={line.id}>
                <Link href={`/products/${encodeURIComponent(line.productHandle)}`} className="bag-line-thumb" aria-label={line.title}>
                  <span>{line.title.slice(0, 2).toUpperCase()}</span>
                </Link>
                <div className="bag-line-info">
                  <h2><Link href={`/products/${encodeURIComponent(line.productHandle)}`}>{line.title}</Link></h2>
                  <p>{line.variantTitle || line.sku}</p>
                  <span className="muted">{line.sku}</span>
                </div>
                <div className="bag-line-quantity">
                  <QuantityControl
                    value={line.quantity}
                    min={0}
                    max={99}
                    label={`${line.title} ${line.variantTitle}`}
                    disabled={loading}
                    onChange={(quantity) => {
                      if (quantity === 0) void removeItem(line.id).catch(() => undefined)
                      else void setQuantity(line.id, quantity).catch(() => undefined)
                    }}
                  />
                  <button
                    type="button"
                    className="text-button"
                    disabled={loading}
                    onClick={() => void removeItem(line.id).catch(() => undefined)}
                  >
                    Remove
                  </button>
                </div>
                <div className="bag-line-price">
                  <Price amount={line.subtotal} currencyCode={cart.currencyCode} />
                  <span><Price amount={line.unitPrice} currencyCode={cart.currencyCode} /> each</span>
                </div>
              </article>
            ))}
          </section>

          <aside className="bag-summary">
            <h2>{t("orderSummary")}</h2>
            <dl className="summary-list">
              <div><dt>{t("subtotal")}</dt><dd><Price amount={cart.itemSubtotal} currencyCode={cart.currencyCode} /></dd></div>
              <div><dt>{t("shipping")}</dt><dd><Price amount={cart.shippingTotal} currencyCode={cart.currencyCode} /></dd></div>
              <div>
                <dt>{getCartSummaryPresentation(cart, locale).taxLabel}</dt>
                <dd>
                  {cart.taxInclusive ? (
                    <span className="included-label">{getCartSummaryPresentation(cart, locale).taxValue}</span>
                  ) : (
                    <Price amount={cart.taxTotal} currencyCode={cart.currencyCode} />
                  )}
                </dd>
              </div>
              <div className="summary-total"><dt>{t("total")}</dt><dd><Price amount={cart.total} currencyCode={cart.currencyCode} /></dd></div>
            </dl>
            <p className="summary-note">{getCartSummaryPresentation(cart, locale).totalNote}</p>
            <Link className="button-link button-primary button-full" href="/checkout">{t("checkout")}</Link>
            <Button className="es-button-secondary button-full" onClick={() => void cartState.refresh().catch(() => undefined)}>
              Refresh bag
            </Button>
            <Link className="text-link" href="/products">← {t("continueShopping")}</Link>
          </aside>
        </div>
      )}
    </div>
  )
}
