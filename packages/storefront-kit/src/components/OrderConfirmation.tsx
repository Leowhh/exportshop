import { useEffect } from "react"
import { cx, formatOrderStatus } from "../format.js"
import { useOrder } from "../hooks/index.js"
import type { OrderDTO } from "../types.js"
import { Button, ErrorNotice, Heading, LoadingNotice, Price, Text } from "./ui.js"

export interface OrderConfirmationProps {
  order?: OrderDTO | null
  orderId?: string
  /** Host routing callback; the kit does not invent an order-details URL. */
  onViewOrder?: (order: OrderDTO) => void
  onActivateAccount?: (order: OrderDTO) => void
  activationLabel?: string
  onRetry?: () => void
  className?: string
  /** Optional polling for asynchronous payment confirmation. Disabled by default. */
  pollIntervalMs?: number
  showItems?: boolean
}

export function OrderConfirmation({
  order: suppliedOrder,
  orderId,
  onViewOrder,
  onActivateAccount,
  activationLabel = "Activate account with order email",
  onRetry,
  className,
  pollIntervalMs = 0,
  showItems = true,
}: OrderConfirmationProps) {
  // A controlled order from the previous route must not be rendered against a
  // newly requested orderId. With no orderId, preserve the supplied-order API.
  const currentSuppliedOrder =
    suppliedOrder && (!orderId || suppliedOrder.id === orderId) ? suppliedOrder : null
  const query = useOrder(orderId, { enabled: !currentSuppliedOrder && Boolean(orderId) })
  const order = currentSuppliedOrder ?? query.order
  const hasControlledOrder = currentSuppliedOrder !== null

  useEffect(() => {
    if (!orderId || hasControlledOrder || pollIntervalMs <= 0) return
    if (order?.paymentStatus !== "awaiting_async_confirmation") return
    const timer = globalThis.setInterval(() => query.reload(), pollIntervalMs)
    return () => globalThis.clearInterval(timer)
  }, [orderId, hasControlledOrder, pollIntervalMs, order?.paymentStatus, query.reload])

  if (!order && query.loading) return <LoadingNotice>Loading order confirmation…</LoadingNotice>
  if (!order && query.error) {
    return <ErrorNotice error={query.error} onRetry={query.reload} retryLabel="Reload order" />
  }
  if (!order) return <Text tone="muted">No order confirmation is available.</Text>

  const hold = order.platformStatus === "manual_hold"
  const pending =
    hold ||
    order.paymentStatus === "awaiting_async_confirmation" ||
    order.platformStatus === "payment_received_pending_review"

  return (
    <section className={cx("es-order-confirmation", className)} data-es-payment-status={order.paymentStatus}>
      <div className={cx("es-order-status", pending ? "es-order-pending" : "es-order-confirmed")}>
        <Heading level={1}>{formatOrderStatus(order.paymentStatus, order.platformStatus)}</Heading>
        <Text>Order {order.id}</Text>
        {hold ? (
          <Text>
            This order is under manual review and fulfillment is on hold. The order and payment
            records have been preserved; support will contact you if verification is needed.
          </Text>
        ) : pending ? (
          <Text>
            Your payment is not yet confirmed. This page can refresh order status; do not send a
            second payment unless your payment provider instructs you to.
          </Text>
        ) : (
          <Text>A confirmation has been sent to {order.email}.</Text>
        )}
      </div>

      <dl className="es-order-meta">
        <div><dt>Payment</dt><dd>{order.paymentStatus}</dd></div>
        <div><dt>Fulfillment</dt><dd>{order.fulfillmentStatus}</dd></div>
        <div><dt>Total</dt><dd><Price amount={order.totalAmount} currencyCode={order.currencyCode} /></dd></div>
      </dl>

      {showItems ? (
        <div className="es-order-items">
          <Heading level={2}>Items</Heading>
          {order.items.map((item) => (
            <div className="es-order-item" key={item.lineId}>
              <span>{item.title} × {item.quantity}</span>
              <Text tone="muted">{item.sku}</Text>
            </div>
          ))}
        </div>
      ) : null}

      <div className="es-button-row">
        {onViewOrder ? <Button className="es-button-secondary" onClick={() => onViewOrder(order)}>View order details</Button> : null}
        {onActivateAccount ? (
          <Button className="es-button-secondary" onClick={() => onActivateAccount(order)}>
            {activationLabel}
          </Button>
        ) : null}
        {onRetry || query.error ? (
          <Button className="es-link-button" onClick={onRetry ?? query.reload}>Refresh status</Button>
        ) : null}
      </div>
      {query.error ? <ErrorNotice error={query.error} onRetry={query.reload} /> : null}
    </section>
  )
}
