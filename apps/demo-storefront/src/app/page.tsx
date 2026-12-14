import Link from "next/link"
import { ProductCatalog } from "../components/product-catalog"
import { MarketNotice } from "../components/market-notice"

export default function HomePage() {
  return (
    <>
      <section className="hero">
        <div className="hero-copy">
          <span className="eyebrow">Spring catalog / Demo 01</span>
          <h1>Form, material and<br /><em>everyday ritual.</em></h1>
          <p>
            A compact study in modern commerce: purchasable objects, private commissions,
            restock lists and an exhibition archive. Switch theme, currency and language as you browse.
          </p>
          <div className="hero-actions">
            <Link className="button-link button-primary" href="/products#catalog">Explore the collection</Link>
            <Link className="text-link" href="/orders/lookup">Find an order →</Link>
          </div>
        </div>
        <div className="hero-composition" aria-label="Abstract architectural product composition">
          <span className="hero-orbit" aria-hidden="true" />
          <span className="hero-column" aria-hidden="true" />
          <span className="hero-block" aria-hidden="true" />
          <span className="hero-caption">MATERIAL STUDY<br />NO. 001—004</span>
        </div>
      </section>

      <section className="principle-strip" aria-label="Demo principles">
        <div><span>01</span><strong>Same-origin commerce</strong><p>Catalog, bag and checkout use /api/commerce only.</p></div>
        <div><span>02</span><strong>Two tax presentations</strong><p>US tax-exclusive and EU tax-inclusive examples.</p></div>
        <div><span>03</span><strong>Honest demo boundaries</strong><p>No real payment, fulfillment, email or refund.</p></div>
      </section>

      <div className="home-market-grid">
        <MarketNotice />
        <aside className="how-card">
          <span className="eyebrow">How to test</span>
          <h2>From first object to order confirmation.</h2>
          <p>
            Use <strong>Travertine Monolith Lamp</strong> for the online purchase path. The table,
            vessel and archive piece demonstrate inquiry, waitlist and showcase-only modes.
          </p>
          <p>
            At checkout, use a US address for the US market or a German address for EU. Standard
            and express demo rates are provided by the BFF.
          </p>
        </aside>
      </div>

      <ProductCatalog />
    </>
  )
}
