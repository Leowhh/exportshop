"use client"

import Link from "next/link"
import { useDemoCopy } from "./use-demo-copy"

export function SiteFooter() {
  const { t } = useDemoCopy()
  return (
    <footer className="site-footer">
      <div>
        <strong>ATELIER / EXPORTSHOP</strong>
        <p>{t("footerNote")}</p>
      </div>
      <div className="footer-links">
        <Link href="/products">{t("shopAll")}</Link>
        <Link href="/orders/lookup">{t("orderLookup")}</Link>
        <Link href="/bag">{t("shoppingBag")}</Link>
      </div>
      <p className="footer-disclaimer">{t("footerDisclaimer")}</p>
    </footer>
  )
}
