import type { Metadata } from "next"
import { ProductCatalog } from "../../components/product-catalog"
import { MarketNotice } from "../../components/market-notice"

export const metadata: Metadata = { title: "Collection — Atelier Demo" }

export default function ProductsPage() {
  return (
    <div className="page-container">
      <div className="page-heading catalog-page-heading">
        <span className="eyebrow">Catalog / four sales modes</span>
        <h1>Objects for considered spaces.</h1>
        <p>Browse the complete demo collection. Prices and tax presentation follow the selected market.</p>
      </div>
      <MarketNotice compact />
      <ProductCatalog showHeading={false} />
    </div>
  )
}
