import { useCommerce } from "../commerce.js"
import { cx } from "../format.js"
import { useControllableState } from "../hooks/useControllableState.js"
import { Button, ErrorNotice, Heading, Price, QuantityControl, Text } from "./ui.js"

export interface CartDrawerProps {
  open?: boolean
  defaultOpen?: boolean
  onOpenChange?: (open: boolean) => void
  onClose?: () => void
  onCheckout?: () => void
  checkoutHref?: string
  checkoutLabel?: string
  className?: string
  title?: string
  showTax?: boolean
  showDiscount?: boolean
  showShipping?: boolean
}

export function CartDrawer({
  open: controlledOpen,
  defaultOpen = false,
  onOpenChange,
  onClose,
  onCheckout,
  checkoutHref,
  checkoutLabel = "Go to checkout",
  className,
  title = "Shopping bag",
  showTax = true,
  showDiscount = true,
  showShipping = true,
}: CartDrawerProps) {
  const commerce = useCommerce()
  const [open, setOpen] = useControllableState(controlledOpen, defaultOpen, onOpenChange)
  const cart = commerce.cart
  const items = cart?.items ?? []
  const itemCount = items.reduce((sum, line) => sum + line.quantity, 0)
  const busy = commerce.loading

  function close() {
    setOpen(false)
    onClose?.()
  }

  if (!open) return null

  return (
    <div className={cx("es-drawer-layer", className)}>
      <div className="es-drawer-backdrop" aria-hidden="true" onClick={close} />
      <aside
        className="es-drawer"
        role="dialog"
        aria-modal="true"
        aria-label={title}
      >
        <header className="es-drawer-header">
          <Heading level={2}>
            {title} {itemCount > 0 ? <span className="es-badge">{itemCount}</span> : null}
          </Heading>
          <Button className="es-icon-button" aria-label="Close shopping bag" onClick={close}>
            ×
          </Button>
        </header>

        <ErrorNotice
          error={commerce.error}
          retryLabel="Reload shopping bag"
          onRetry={() => void commerce.refreshCart().catch(() => undefined)}
        />

        {commerce.cartLoading && !cart ? (
          <Text tone="muted">Loading shopping bag…</Text>
        ) : null}

        {!cart || items.length === 0 ? (
          <div className="es-empty-state">
            <Text>Your shopping bag is empty.</Text>
            <Button className="es-button-secondary" onClick={close}>
              Continue shopping
            </Button>
          </div>
        ) : (
          <>
            <div className="es-cart-lines">
              {items.map((line) => (
                <article className="es-cart-line" key={line.id} data-es-line-id={line.id}>
                  <div className="es-cart-line-main">
                    <Heading level={3} className="es-cart-line-title">
                      {line.title}
                    </Heading>
                    <Text tone="muted">{line.variantTitle || line.sku}</Text>
                    <Price amount={line.unitPrice} currencyCode={cart.currencyCode} />
                  </div>
                  <div className="es-cart-line-actions">
                    <QuantityControl
                      value={line.quantity}
                      min={0}
                      max={99}
                      label={`${line.title} ${line.variantTitle}`}
                      disabled={busy}
                      size="small"
                      onChange={(quantity) => {
                        if (quantity === 0) {
                          void commerce.removeItem(line.id).catch(() => undefined)
                        } else {
                          void commerce.setItemQuantity(line.id, quantity).catch(() => undefined)
                        }
                      }}
                    />
                    <Button
                      className="es-link-button es-remove-button"
                      disabled={busy}
                      onClick={() => void commerce.removeItem(line.id).catch(() => undefined)}
                    >
                      Remove
                    </Button>
                  </div>
                  <Price
                    className="es-line-subtotal"
                    amount={line.subtotal}
                    currencyCode={cart.currencyCode}
                  />
                </article>
              ))}
            </div>

            <footer className="es-cart-summary">
              <dl className="es-totals">
                <div className="es-total-row">
                  <dt>Subtotal</dt>
                  <dd><Price amount={cart.itemSubtotal} currencyCode={cart.currencyCode} /></dd>
                </div>
                {showDiscount && cart.discountTotal > 0 ? (
                  <div className="es-total-row">
                    <dt>Discount</dt>
                    <dd>−<Price amount={cart.discountTotal} currencyCode={cart.currencyCode} /></dd>
                  </div>
                ) : null}
                {showShipping ? (
                  <div className="es-total-row">
                    <dt>Shipping</dt>
                    <dd><Price amount={cart.shippingTotal} currencyCode={cart.currencyCode} /></dd>
                  </div>
                ) : null}
                {showTax ? (
                  <div className="es-total-row">
                    <dt>Tax</dt>
                    <dd><Price amount={cart.taxTotal} currencyCode={cart.currencyCode} /></dd>
                  </div>
                ) : null}
                <div className="es-total-row es-total-grand">
                  <dt>Total</dt>
                  <dd><Price amount={cart.total} currencyCode={cart.currencyCode} /></dd>
                </div>
              </dl>
              {checkoutHref ? (
                <a className="es-button es-button-primary es-checkout-button" href={checkoutHref} onClick={() => onCheckout?.()}>
                  {checkoutLabel}
                </a>
              ) : (
                <Button
                  className="es-button-primary es-checkout-button"
                  onClick={() => {
                    onCheckout?.()
                  }}
                >
                  {checkoutLabel}
                </Button>
              )}
              <Text tone="muted" className="es-secure-note">
                Taxes and shipping are rechecked before payment.
              </Text>
            </footer>
          </>
        )}
      </aside>
    </div>
  )
}
