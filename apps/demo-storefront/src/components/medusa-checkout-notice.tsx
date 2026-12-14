"use client"

import { getPaymentBoundary } from "../lib/payments"

export function MedusaCheckoutNotice() {
  const boundary = getPaymentBoundary("medusa")
  return (
    <section className="boundary-card boundary-card-warning" data-payment-mode="medusa">
      <strong>{boundary.eyebrow}</strong>
      <h2>{boundary.title}</h2>
      <p>{boundary.description}</p>
      <p>{boundary.completionNotice}</p>
    </section>
  )
}
