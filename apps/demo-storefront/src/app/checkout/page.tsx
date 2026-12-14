import type { Metadata } from "next"
import { CheckoutFlow } from "../../components/checkout-flow"

export const metadata: Metadata = { title: "Checkout — Atelier Demo" }

export default function CheckoutPage() {
  return <div className="page-container"><CheckoutFlow /></div>
}
