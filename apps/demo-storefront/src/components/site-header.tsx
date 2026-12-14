"use client"

import Link from "next/link"
import { useCart } from "@exportshop/storefront-kit"
import { useDemoUi } from "./demo-providers"
import { ThemeSwitcher } from "./theme-switcher"
import { MarketControls } from "./market-controls"
import { useDemoCopy } from "./use-demo-copy"

export function SiteHeader() {
  const { itemCount } = useCart()
  const { setCartOpen, upstreamMode } = useDemoUi()
  const { t } = useDemoCopy()

  return (
    <>
      <div className="announcement-bar">
        <span>{t("announcement")}</span>
        <span className="upstream-pill" data-mode={upstreamMode}>
          {upstreamMode === "demo" ? t("localDemo") : t("medusaMode")}
        </span>
      </div>
      <header className="site-header">
        <Link className="wordmark" href="/" aria-label="ExportShop demo home">
          <span className="wordmark-mark" aria-hidden="true">E/S</span>
          <span>
            <strong>ATELIER</strong>
            <small>EXPORT SHOP DEMO</small>
          </span>
        </Link>

        <nav className="main-nav" aria-label="Main navigation">
          <Link href="/products">{t("shopAll")}</Link>
          <Link href="/orders/lookup">{t("orderLookup")}</Link>
          <Link href="/account">{t("accountNav")}</Link>
        </nav>

        <div className="header-actions">
          <ThemeSwitcher />
          <button
            type="button"
            className="bag-button"
            onClick={() => setCartOpen(true)}
            aria-label={`${t("shoppingBag")}, ${itemCount} items`}
          >
            {t("shoppingBag")}
            <span className="bag-count">{itemCount}</span>
          </button>
        </div>
      </header>
      <div className="market-bar">
        <MarketControls />
        <span className="market-bar-note">{t("marketBarNote")}</span>
      </div>
    </>
  )
}
