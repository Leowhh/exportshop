"use client"

import Link from "next/link"
import { useSearchParams } from "next/navigation"
import {
  ErrorNotice,
  LoadingNotice,
  Price,
  useOrder,
} from "@exportshop/storefront-kit"
import { getRefundBoundary } from "../lib/payments"
import { useDemoCopy } from "./use-demo-copy"

export function OrderView({ orderId }: { orderId: string }) {
  const query = useOrder(orderId)
  const searchParams = useSearchParams()
  const isNew = searchParams.get("new") === "1"
  const { locale } = useDemoCopy()
  const refund = getRefundBoundary()

  if (query.loading && !query.order) return <LoadingNotice>{locale === "zh" ? "正在读取订单…" : "Loading order…"}</LoadingNotice>
  if (query.error && !query.order) {
    return (
      <div className="order-unavailable">
        <h1>{locale === "zh" ? "无法读取订单" : "Order unavailable"}</h1>
        <ErrorNotice error={query.error} onRetry={query.reload} retryLabel="Retry order lookup" />
        <p>
          Direct order access requires the signed order-access cookie created at checkout or a
          verified guest OTP. Cross-device lookup starts on the order lookup page.
        </p>
        <Link className="button-link button-primary" href="/orders/lookup">Guest order lookup</Link>
      </div>
    )
  }
  if (!query.order) return <p>No order is available.</p>

  const order = query.order
  const hold = order.platformStatus === "manual_hold"
  const pending =
    hold ||
    order.paymentStatus === "awaiting_async_confirmation" ||
    order.platformStatus === "payment_received_pending_review"

  return (
    <div className="order-page">
      <div className={`order-hero${pending ? " order-pending" : ""}`}>
        <span className="eyebrow">{isNew ? "Local demo order created" : "Verified order access"}</span>
        <h1>
          {hold
            ? locale === "zh" ? "订单人工审核中，暂停履约" : "Order under review — fulfillment on hold"
            : pending
              ? "Payment confirmation pending"
              : locale === "zh" ? "演示订单已确认" : "Demo order confirmed"}
        </h1>
        <p className="order-reference">Order <strong>{order.id}</strong></p>
        <p>
          {locale === "zh"
            ? "以下状态来自内存演示账本，不是真实付款、发货或退款凭证；演示不会发送确认邮件。"
            : "These statuses come from the in-memory demo ledger, not a real payment, shipment or refund. No confirmation email is sent by this demo."}
        </p>
        {isNew ? (
          <div className="demo-success-stamp">NO REAL PAYMENT · DEMO COMPLETE TEST REFERENCE</div>
        ) : null}
      </div>

      <div className="order-meta-grid">
        <div><span>Payment ledger</span><strong>{order.paymentStatus}</strong></div>
        <div><span>Platform status</span><strong>{order.platformStatus}</strong></div>
        <div><span>Fulfillment</span><strong>{order.fulfillmentStatus}</strong></div>
        <div><span>Order total</span><strong><Price amount={order.totalAmount} currencyCode={order.currencyCode} /></strong></div>
      </div>

      <section className="order-items-card">
        <h2>Items</h2>
        {order.items.map((item) => (
          <div className="order-item-row" key={item.lineId}>
            <div>
              <strong>{item.title}</strong>
              <span>{item.sku} · Qty {item.quantity}</span>
            </div>
            <Price amount={item.unitPrice * item.quantity} currencyCode={order.currencyCode} />
          </div>
        ))}
      </section>

      <section className="refund-blocked-card" aria-label="Returns and refunds blocked">
        <span className="blocked-badge">BLOCKED · {refund.task}</span>
        <h2>{refund.title}</h2>
        <p>{refund.body}</p>
        <button type="button" className="button-disabled" disabled aria-disabled="true">
          Return / refund unavailable until {refund.task}
        </button>
      </section>

      <div className="order-actions">
        <button type="button" className="button-link button-secondary" onClick={query.reload}>
          Refresh order status
        </button>
        <Link className="text-link" href="/products">Continue shopping →</Link>
        <Link className="text-link" href="/orders/lookup">Find another order</Link>
      </div>
      {query.error ? <ErrorNotice error={query.error} onRetry={query.reload} /> : null}
    </div>
  )
}
