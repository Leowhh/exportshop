"use client"

import { useEffect, useRef, useState } from "react"
import Link from "next/link"
import { useRouter } from "next/navigation"
import {
  Checkout,
  ErrorNotice,
  useCommerce,
  type CheckoutValues,
  type OrderDTO,
} from "@exportshop/storefront-kit"
import {
  createDefaultAddress,
  getMarketPresentation,
  getShippingOptions,
} from "../lib/markets"
import {
  DEMO_PAYMENT_REFERENCE,
  getPaymentBoundary,
} from "../lib/payments"
import { useDemoUi } from "./demo-providers"
import { useDemoCopy } from "./use-demo-copy"
import { MedusaCheckoutNotice } from "./medusa-checkout-notice"

function initialValues(marketId: string | undefined): CheckoutValues {
  const address = createDefaultAddress(marketId)
  return {
    email: "",
    shippingAddress: { ...address },
    billingSameAsShipping: true,
    billingAddress: { ...address },
    marketingOptIn: false,
  }
}

export function CheckoutFlow() {
  const commerce = useCommerce()
  const router = useRouter()
  const { locale, t } = useDemoCopy()
  const { upstreamMode } = useDemoUi()
  const boundary = getPaymentBoundary(upstreamMode)
  const [values, setValues] = useState<CheckoutValues>(() => initialValues(commerce.market?.id))
  const [acknowledged, setAcknowledged] = useState(false)
  const [confirmationError, setConfirmationError] = useState<string | null>(null)
  const hydratedCart = useRef<string | null>(null)
  const dirty = useRef(false)
  const cart = commerce.cart
  const marketId = commerce.market?.id
  const shippingOptions = getShippingOptions(marketId).map((option) => ({
    id: option.id,
    label: option.label,
    description: option.description,
    amount: option.amount,
  }))
  const tax = getMarketPresentation(commerce.market, locale)

  useEffect(() => {
    if (!cart || hydratedCart.current === cart.id || dirty.current) return
    hydratedCart.current = cart.id
    const address = cart.shippingAddress ?? createDefaultAddress(cart.marketId)
    setValues({
      email: cart.email ?? "",
      shippingAddress: { ...address },
      billingSameAsShipping: cart.billingSameAsShipping ?? true,
      billingAddress: { ...(cart.billingAddress ?? address) },
      marketingOptIn: cart.marketingOptIn ?? false,
    })
  }, [cart])

  function handleValuesChange(next: CheckoutValues) {
    dirty.current = true
    setValues(next)
  }

  function handleComplete(order: OrderDTO) {
    setAcknowledged(false)
    router.push(`/orders/${encodeURIComponent(order.id)}?new=1`)
  }

  return (
    <div className="checkout-page">
      <div className="page-heading checkout-heading">
        <span className="eyebrow">Secure same-origin BFF / stepwise flow</span>
        <h1>{t("checkoutTitle")}</h1>
        <p>{t("checkoutBody")}</p>
      </div>

      <div className="checkout-boundary-grid">
        <section className="boundary-card" data-payment-mode={boundary.mode}>
          <strong>{boundary.eyebrow}</strong>
          <h2>{boundary.title}</h2>
          <p>{boundary.description}</p>
          <code>{DEMO_PAYMENT_REFERENCE}</code>
        </section>
        <aside className="tax-boundary-card">
          <strong>{tax.taxBadge}</strong>
          <p>{tax.taxBody}</p>
          <p className="muted">{tax.shippingNote}</p>
        </aside>
      </div>

      {upstreamMode === "medusa" ? <MedusaCheckoutNotice /> : null}

      {!cart || cart.items.length === 0 ? (
        <div className="empty-state-large">
          <h2>{t("noBag")}</h2>
          <p>{t("noBagBody")}</p>
          <Link className="button-link button-primary" href="/products">{t("explore")}</Link>
          <Link className="text-link" href="/bag">← {t("bagTitle")}</Link>
        </div>
      ) : upstreamMode === "medusa" ? (
        <section className="boundary-card">
          <h2>Catalog and address demo only</h2>
          <p>
            You may review the bag and test supported address/shipping calls. Payment-session
            creation, completion and order reading return 503; no local fallback or fake success
            is enabled in this mode.
          </p>
          <Link className="button-link button-secondary" href="/bag">Back to bag</Link>
        </section>
      ) : (
        <>
          <ErrorNotice
            error={commerce.error}
            onRetry={() => void commerce.refreshCart().catch(() => undefined)}
          />
          {confirmationError ? (
            <div className="es-notice es-notice-error" role="alert">{confirmationError}</div>
          ) : null}
          <Checkout
            values={values}
            onValuesChange={handleValuesChange}
            shippingOptions={shippingOptions}
            paymentProviders={["stripe"]}
            defaultPaymentProviderId="stripe"
            completeLabel={boundary.confirmationLabel}
            onComplete={handleComplete}
            onConfirmPayment={({ paymentSession }) => {
              if (!paymentSession) {
                setConfirmationError("Initialize the local demo order draft before confirmation.")
                return false
              }
              if (!acknowledged) {
                setConfirmationError("Please acknowledge that this creates only a local demo order and no payment.")
                return false
              }
              setConfirmationError(null)
              return { paymentRef: DEMO_PAYMENT_REFERENCE }
            }}
            renderPayment={({ paymentSession }) => (
              <div className="demo-payment-slot">
                <h3>Local demo confirmation</h3>
                <p>
                  Session <code>{paymentSession.sessionId}</code> and its client secret exist only in
                  the server-side memory engine. They are not Stripe/PayPal credentials. The tenant
                  fixture provider ID <strong>stripe</strong> only satisfies SDK validation; no
                  provider SDK or network request is used.
                </p>
                <label className="demo-acknowledgement">
                  <input
                    type="checkbox"
                    checked={acknowledged}
                    onChange={(event) => {
                      setAcknowledged(event.target.checked)
                      if (event.target.checked) setConfirmationError(null)
                    }}
                  />
                  <span>
                    I understand this will create an <strong>in-memory demo order</strong> with
                    reference <code>{DEMO_PAYMENT_REFERENCE}</code>. No real payment, capture,
                    receipt, fulfillment or refund will occur.
                  </span>
                </label>
                <p className="muted">
                  Use the outer “{boundary.confirmationLabel}” button to finish. Real
                  renderPayment/provider confirmation remains T-203.
                </p>
              </div>
            )}
          />
        </>
      )}
    </div>
  )
}
