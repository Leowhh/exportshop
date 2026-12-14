import type { Metadata } from "next"
import { GuestOrderLookup } from "../../../components/guest-order-lookup"

export const metadata: Metadata = { title: "Find an order — Atelier Demo" }

export default function OrderLookupPage() {
  return (
    <div className="page-container">
      <div className="page-heading">
        <span className="eyebrow">Guest order access / OTP</span>
        <h1>Find your order.</h1>
        <p>Use the order-access cookie from this browser or verify your purchase email on another device.</p>
      </div>
      <GuestOrderLookup />
    </div>
  )
}
