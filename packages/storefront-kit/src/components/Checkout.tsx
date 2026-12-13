import { useEffect, useMemo, useRef, useState, type FormEvent, type ReactNode } from "react"
import { useCommerce } from "../commerce.js"
import { cx } from "../format.js"
import { useCommerceAction } from "../hooks/index.js"
import { useControllableState } from "../hooks/useControllableState.js"
import type {
  AddressInput,
  CartDTO,
  OrderDTO,
  PaymentSessionDTO,
} from "../types.js"
import {
  Button,
  Checkbox,
  ErrorNotice,
  Field,
  Heading,
  Input,
  Price,
  Select,
  Text,
} from "./ui.js"

export type CheckoutStep = "address" | "shipping" | "payment" | "complete"

export interface CheckoutValues {
  email: string
  shippingAddress: AddressInput
  billingSameAsShipping: boolean
  billingAddress: AddressInput
  marketingOptIn: boolean
}

export interface ShippingOption {
  id: string
  label: string
  amount?: number
  description?: string
}

export interface PaymentMountContext {
  cart: CartDTO
  paymentSession: PaymentSessionDTO
  /** Host payment UI must call this only after provider-side confirmation. */
  complete: (paymentRef?: string) => Promise<OrderDTO>
  completing: boolean
}

export interface ConfirmPaymentContext {
  cart: CartDTO
  paymentSession: PaymentSessionDTO | null
  paymentRef: string
}

export interface CheckoutProps {
  step?: CheckoutStep
  defaultStep?: CheckoutStep
  onStepChange?: (step: CheckoutStep) => void
  values?: CheckoutValues
  defaultValues?: CheckoutValues
  onValuesChange?: (values: CheckoutValues) => void
  shippingOptions?: ShippingOption[]
  paymentProviders?: string[]
  defaultShippingOptionId?: string
  defaultPaymentProviderId?: string
  renderPayment?: (context: PaymentMountContext) => ReactNode
  onPaymentSession?: (session: PaymentSessionDTO, cart: CartDTO) => void
  /**
   * Optional host verification gate for "confirm order". Return false to stop,
   * or return `{ paymentRef }` after the host/provider has confirmed payment.
   * This callback alone never marks an order paid.
   */
  onConfirmPayment?: (
    context: ConfirmPaymentContext
  ) => false | void | { paymentRef?: string } | Promise<false | void | { paymentRef?: string }>
  onComplete?: (order: OrderDTO) => void
  /**
   * Explicit escape hatch for a host/server flow that independently verifies
   * payment before /checkout/complete. Leave false for provider-hosted UI.
   */
  allowUnconfirmedComplete?: boolean
  onSuccess?: (result: unknown, context: string) => void
  onError?: (error: unknown, context: string) => void
  completeLabel?: string
  className?: string
  showOrderSummary?: boolean
}

export const EMPTY_ADDRESS: AddressInput = {
  firstName: "",
  lastName: "",
  address1: "",
  address2: "",
  city: "",
  province: "",
  postalCode: "",
  countryCode: "",
  phone: "",
  company: "",
}

export function createEmptyCheckoutValues(): CheckoutValues {
  return {
    email: "",
    shippingAddress: { ...EMPTY_ADDRESS },
    billingSameAsShipping: true,
    billingAddress: { ...EMPTY_ADDRESS },
    marketingOptIn: false,
  }
}

function valuesFromCart(cart: CartDTO | null): CheckoutValues {
  if (!cart) return createEmptyCheckoutValues()
  const shipping = cart.shippingAddress ?? { ...EMPTY_ADDRESS }
  return {
    email: cart.email ?? "",
    shippingAddress: { ...shipping },
    billingSameAsShipping: cart.billingSameAsShipping ?? true,
    billingAddress: { ...(cart.billingAddress ?? shipping) },
    marketingOptIn: cart.marketingOptIn ?? false,
  }
}

function AddressFields({
  prefix,
  value,
  onChange,
  title,
}: {
  prefix: string
  value: AddressInput
  onChange: (next: AddressInput) => void
  title: string
}) {
  const update = (field: keyof AddressInput, next: string) =>
    onChange({ ...value, [field]: next })

  return (
    <fieldset className="es-address-fields">
      <legend className="es-legend">{title}</legend>
      <div className="es-form-grid">
        <Field label="First name">
          <Input
            name={`${prefix}-firstName`}
            autoComplete="given-name"
            required
            value={value.firstName}
            onChange={(event) => update("firstName", event.target.value)}
          />
        </Field>
        <Field label="Last name">
          <Input
            name={`${prefix}-lastName`}
            autoComplete="family-name"
            required
            value={value.lastName}
            onChange={(event) => update("lastName", event.target.value)}
          />
        </Field>
        <Field label="Company (optional)" className="es-field-wide">
          <Input
            name={`${prefix}-company`}
            autoComplete="organization"
            value={value.company ?? ""}
            onChange={(event) => update("company", event.target.value)}
          />
        </Field>
        <Field label="Address line 1" className="es-field-wide">
          <Input
            name={`${prefix}-address1`}
            autoComplete="address-line1"
            required
            value={value.address1}
            onChange={(event) => update("address1", event.target.value)}
          />
        </Field>
        <Field label="Address line 2 (optional)" className="es-field-wide">
          <Input
            name={`${prefix}-address2`}
            autoComplete="address-line2"
            value={value.address2 ?? ""}
            onChange={(event) => update("address2", event.target.value)}
          />
        </Field>
        <Field label="City">
          <Input
            name={`${prefix}-city`}
            autoComplete="address-level2"
            required
            value={value.city}
            onChange={(event) => update("city", event.target.value)}
          />
        </Field>
        <Field label="State / province">
          <Input
            name={`${prefix}-province`}
            autoComplete="address-level1"
            value={value.province ?? ""}
            onChange={(event) => update("province", event.target.value)}
          />
        </Field>
        <Field label="Postal code">
          <Input
            name={`${prefix}-postalCode`}
            autoComplete="postal-code"
            required
            value={value.postalCode}
            onChange={(event) => update("postalCode", event.target.value)}
          />
        </Field>
        <Field label="Country code">
          <Input
            name={`${prefix}-countryCode`}
            autoComplete="country-code"
            required
            maxLength={2}
            placeholder="US"
            value={value.countryCode}
            onChange={(event) => update("countryCode", event.target.value)}
          />
        </Field>
        <Field label="Phone (optional)">
          <Input
            name={`${prefix}-phone`}
            type="tel"
            autoComplete="tel"
            value={value.phone ?? ""}
            onChange={(event) => update("phone", event.target.value)}
          />
        </Field>
      </div>
    </fieldset>
  )
}

export function Checkout({
  step: controlledStep,
  defaultStep = "address",
  onStepChange,
  values: controlledValues,
  defaultValues,
  onValuesChange,
  shippingOptions = [],
  paymentProviders,
  defaultShippingOptionId,
  defaultPaymentProviderId,
  renderPayment,
  onPaymentSession,
  onConfirmPayment,
  onComplete,
  allowUnconfirmedComplete = false,
  onSuccess,
  onError,
  completeLabel = "Confirm order after payment",
  className,
  showOrderSummary = true,
}: CheckoutProps) {
  const commerce = useCommerce()
  const cart = commerce.cart
  const [step, setStep] = useControllableState(controlledStep, defaultStep, onStepChange)
  const [values, setValues] = useControllableState<CheckoutValues>(
    controlledValues,
    defaultValues ?? valuesFromCart(cart),
    onValuesChange
  )
  const [shippingOptionId, setShippingOptionId] = useState(
    defaultShippingOptionId ?? cart?.shippingOptionId ?? ""
  )
  const [providerId, setProviderId] = useState(
    defaultPaymentProviderId ?? commerce.enabledPayments[0] ?? paymentProviders?.[0] ?? ""
  )
  const [paymentRef, setPaymentRef] = useState("")
  const [completedOrder, setCompletedOrder] = useState<OrderDTO | null>(null)
  const hydratedCart = useRef(cart?.id ?? null)
  const dirty = useRef(false)

  const providers = useMemo(() => {
    const source = paymentProviders ?? commerce.enabledPayments
    return [...new Set(source.filter(Boolean))]
  }, [paymentProviders, commerce.enabledPayments])

  useEffect(() => {
    if (controlledValues !== undefined) return
    if (!cart || hydratedCart.current === cart.id || dirty.current) return
    hydratedCart.current = cart.id
    setValues(valuesFromCart(cart))
  }, [cart, controlledValues, setValues])

  useEffect(() => {
    if (!shippingOptionId && (cart?.shippingOptionId || shippingOptions[0]?.id)) {
      setShippingOptionId(cart?.shippingOptionId ?? shippingOptions[0]?.id ?? "")
    }
  }, [shippingOptionId, cart?.shippingOptionId, shippingOptions])

  useEffect(() => {
    if (!providerId && providers[0]) setProviderId(providers[0])
  }, [providerId, providers])

  const addressAction = useCommerceAction(
    "checkout.addresses",
    (input: CheckoutValues, action) =>
      commerce.client.setCheckoutAddresses({
        email: input.email,
        shippingAddress: input.shippingAddress,
        billingSameAsShipping: input.billingSameAsShipping,
        ...(input.billingSameAsShipping ? {} : { billingAddress: input.billingAddress }),
        marketingOptIn: input.marketingOptIn,
      }, { action }),
    {
      onSuccess: (response) => {
        commerce.setCart(response.cart)
        onSuccess?.(response, "checkout.addresses")
        setStep("shipping")
      },
      onError: (error) => onError?.(error, "checkout.addresses"),
    }
  )

  const shippingAction = useCommerceAction(
    "checkout.shipping",
    (input: { shippingOptionId: string }, action) =>
      commerce.client.setShippingMethod(input, { action }),
    {
      onSuccess: (response) => {
        commerce.setCart(response.cart)
        onSuccess?.(response, "checkout.shipping")
        setStep("payment")
      },
      onError: (error) => onError?.(error, "checkout.shipping"),
    }
  )

  const paymentAction = useCommerceAction(
    "checkout.payment_session",
    (input: { providerId: string }, action) =>
      commerce.client.createPaymentSession(input.providerId, { action }),
    {
      onSuccess: (response) => {
        commerce.setCart(response.cart)
        onSuccess?.(response, "checkout.payment_session")
        if (response.paymentSession) {
          onPaymentSession?.(response.paymentSession, response.cart)
        }
      },
      onError: (error) => onError?.(error, "checkout.payment_session"),
    }
  )

  const completeAction = useCommerceAction(
    "checkout.complete",
    (input: { paymentRef?: string }, action) =>
      commerce.client.completeCheckout(input, { action }),
    {
      onSuccess: (response) => {
        setCompletedOrder(response.order)
        if (cart) commerce.setCart({ ...cart, completedOrderId: response.order.id })
        onComplete?.(response.order)
        onSuccess?.(response, "checkout.complete")
        setStep("complete")
      },
      onError: (error) => onError?.(error, "checkout.complete"),
    }
  )

  function updateValues(next: CheckoutValues) {
    dirty.current = true
    setValues(next)
  }

  function submitAddresses(event: FormEvent) {
    event.preventDefault()
    void addressAction.execute(values).catch(() => undefined)
  }

  function submitShipping(event: FormEvent) {
    event.preventDefault()
    if (!shippingOptionId) return
    void shippingAction.execute({ shippingOptionId }).catch(() => undefined)
  }

  async function createPaymentSession(event?: FormEvent) {
    event?.preventDefault()
    if (!providerId) return
    await paymentAction.execute({ providerId }).catch(() => undefined)
  }

  async function complete(paymentReference?: string): Promise<OrderDTO> {
    const ref = paymentReference ?? paymentRef.trim()
    const response = await completeAction
      .execute(ref ? { paymentRef: ref } : {})
      .catch((error) => {
        throw error
      })
    return response.order
  }

  async function confirmAndComplete() {
    if (!onConfirmPayment && !allowUnconfirmedComplete) return
    const session = cart?.activePaymentSession ?? paymentAction.data?.paymentSession ?? null
    if (onConfirmPayment) {
      let confirmation: false | void | { paymentRef?: string }
      try {
        confirmation = await onConfirmPayment({
          cart: cart as CartDTO,
          paymentSession: session,
          paymentRef: paymentRef.trim(),
        })
      } catch (error) {
        commerce.reportError(error, "checkout.payment_confirmation")
        onError?.(error, "checkout.payment_confirmation")
        return
      }
      if (confirmation === false) return
      if (confirmation && typeof confirmation.paymentRef === "string") {
        setPaymentRef(confirmation.paymentRef)
        await complete(confirmation.paymentRef).catch(() => undefined)
        return
      }
    }
    await complete().catch(() => undefined)
  }

  const activeSession = cart?.activePaymentSession ?? paymentAction.data?.paymentSession ?? null
  const busy =
    addressAction.loading || shippingAction.loading || paymentAction.loading || completeAction.loading

  return (
    <div className={cx("es-checkout", className)} data-es-step={step}>
      <ol className="es-checkout-steps" aria-label="Checkout progress">
        {(["address", "shipping", "payment"] as CheckoutStep[]).map((item) => (
          <li
            key={item}
            className={cx("es-checkout-step", step === item && "es-checkout-step-active")}
            aria-current={step === item ? "step" : undefined}
          >
            {item === "address" ? "Address" : item === "shipping" ? "Shipping" : "Payment"}
          </li>
        ))}
      </ol>

      {!cart || cart.items.length === 0 ? (
        <Text tone="muted">No active bag details were loaded; the signed-cookie bag may still be active.</Text>
      ) : null}

      <div className="es-checkout-layout">
        <div className="es-checkout-main">
          {step === "address" ? (
            <form className="es-form" onSubmit={submitAddresses}>
              <Heading level={2}>Contact and delivery address</Heading>
              <Field label="Email for order updates">
                <Input
                  name="email"
                  type="email"
                  autoComplete="email"
                  required
                  value={values.email}
                  onChange={(event) => updateValues({ ...values, email: event.target.value })}
                />
              </Field>
              <AddressFields
                prefix="shipping"
                title="Shipping address"
                value={values.shippingAddress}
                onChange={(shippingAddress) => updateValues({ ...values, shippingAddress })}
              />
              <Checkbox
                name="billingSameAsShipping"
                checked={values.billingSameAsShipping}
                onChange={(event) =>
                  updateValues({ ...values, billingSameAsShipping: event.target.checked })
                }
                label="Billing address is the same as shipping"
              />
              {!values.billingSameAsShipping ? (
                <AddressFields
                  prefix="billing"
                  title="Billing address"
                  value={values.billingAddress}
                  onChange={(billingAddress) => updateValues({ ...values, billingAddress })}
                />
              ) : null}
              <Checkbox
                name="marketingOptIn"
                checked={values.marketingOptIn}
                onChange={(event) =>
                  updateValues({ ...values, marketingOptIn: event.target.checked })
                }
                label="Send me marketing emails. I can unsubscribe at any time."
              />
              <Text tone="muted">Marketing subscription is optional and is not required to order.</Text>
              <ErrorNotice
                error={addressAction.error}
                onRetry={() => void addressAction.retry().catch(() => undefined)}
              />
              <Button type="submit" className="es-button-primary" disabled={addressAction.loading}>
                {addressAction.loading ? "Saving…" : "Continue to shipping"}
              </Button>
            </form>
          ) : null}

          {step === "shipping" ? (
            <form className="es-form" onSubmit={submitShipping}>
              <Heading level={2}>Delivery method</Heading>
              {shippingOptions.length > 0 ? (
                <div className="es-shipping-options">
                  {shippingOptions.map((option) => (
                    <label className="es-choice" key={option.id}>
                      <input
                        className="es-radio"
                        type="radio"
                        name="shippingOption"
                        value={option.id}
                        checked={shippingOptionId === option.id}
                        onChange={() => setShippingOptionId(option.id)}
                        required
                      />
                      <span className="es-choice-body">
                        <span className="es-choice-label">{option.label}</span>
                        {option.description ? <Text tone="muted">{option.description}</Text> : null}
                      </span>
                      {option.amount !== undefined && cart ? (
                        <Price amount={option.amount} currencyCode={cart.currencyCode} />
                      ) : null}
                    </label>
                  ))}
                </div>
              ) : (
                <Field label="Shipping option ID">
                  <Input
                    name="shippingOptionId"
                    required
                    value={shippingOptionId}
                    onChange={(event) => setShippingOptionId(event.target.value)}
                    placeholder="Provided by your shipping-rate integration"
                  />
                </Field>
              )}
              <ErrorNotice
                error={shippingAction.error}
                onRetry={() => void shippingAction.retry().catch(() => undefined)}
              />
              <div className="es-button-row">
                <Button className="es-button-secondary" onClick={() => setStep("address")}>
                  Back to address
                </Button>
                <Button
                  type="submit"
                  className="es-button-primary"
                  disabled={!shippingOptionId || shippingAction.loading}
                >
                  {shippingAction.loading ? "Saving…" : "Continue to payment"}
                </Button>
              </div>
            </form>
          ) : null}

          {step === "payment" ? (
            <div className="es-form es-payment">
              <Heading level={2}>Payment</Heading>
              <Text tone="muted">
                Card details must be entered in a PCI-compliant provider component. This package
                does not include Stripe, PayPal or Airwallex SDKs and never marks payment as
                successful by itself.
              </Text>
              <form className="es-form" onSubmit={(event) => void createPaymentSession(event)}>
                <Field label="Payment provider">
                  {providers.length > 0 ? (
                    <Select value={providerId} onChange={(event) => setProviderId(event.target.value)}>
                      {providers.map((provider) => (
                        <option key={provider} value={provider}>
                          {provider}
                        </option>
                      ))}
                    </Select>
                  ) : (
                    <Input
                      required
                      value={providerId}
                      onChange={(event) => setProviderId(event.target.value)}
                      placeholder="Provider ID enabled by your tenant"
                    />
                  )}
                </Field>
                <ErrorNotice
                  error={paymentAction.error}
                  onRetry={() => void paymentAction.retry().catch(() => undefined)}
                />
                <Button
                  type="submit"
                  className="es-button-secondary"
                  disabled={!providerId || paymentAction.loading}
                >
                  {paymentAction.loading ? "Creating session…" : activeSession ? "Reuse payment session" : "Create payment session"}
                </Button>
              </form>

              {activeSession ? (
                <div className="es-payment-session" data-es-payment-session={activeSession.sessionId}>
                  <Text>
                    Session for <strong>{activeSession.providerId}</strong> is ready. Amount snapshot:{" "}
                    <Price
                      amount={activeSession.amountSnapshot}
                      currencyCode={activeSession.currencyCode}
                    />
                  </Text>
                  {renderPayment
                    ? renderPayment({
                        cart: (cart as CartDTO) ?? paymentAction.data!.cart,
                        paymentSession: activeSession,
                        complete,
                        completing: completeAction.loading,
                      })
                    : (
                      <div className="es-payment-host-slot">
                        <Text tone="muted">
                          Host payment UI mount point. Use the session client secret with your
                          chosen provider, then call the supplied complete function only after
                          provider confirmation or verified async payment status.
                        </Text>
                      </div>
                    )}
                  <Field label="Provider payment reference (optional)">
                    <Input
                      name="paymentRef"
                      value={paymentRef}
                      onChange={(event) => setPaymentRef(event.target.value)}
                      autoComplete="off"
                      placeholder="Payment intent / PayPal order ID"
                    />
                  </Field>
                  <ErrorNotice
                    error={completeAction.error}
                    onRetry={() => void completeAction.retry().catch(() => undefined)}
                  />
                  <Button
                    className="es-button-primary es-complete-order"
                    disabled={
                      busy ||
                      !activeSession ||
                      (!onConfirmPayment && !allowUnconfirmedComplete)
                    }
                    onClick={() => void confirmAndComplete()}
                  >
                    {completeAction.loading
                      ? "Completing…"
                      : !onConfirmPayment && !allowUnconfirmedComplete
                        ? "Host payment confirmation required"
                        : completeLabel}
                  </Button>
                  <Text tone="muted">
                    Confirm only after the payment provider or your verified backend confirms
                    payment. Supply onConfirmPayment, use the complete callback from a verified
                    renderPayment host integration, or explicitly set
                    allowUnconfirmedComplete for a server-verified flow. For async methods, the
                    order may remain “payment confirmation pending” until the platform webhook
                    arrives.
                  </Text>
                </div>
              ) : null}
              <Button className="es-link-button" onClick={() => setStep("shipping")}>
                Back to shipping
              </Button>
            </div>
          ) : null}

          {step === "complete" && completedOrder ? (
            <div className="es-order-complete" role="status">
              <Heading level={2}>Order submitted</Heading>
              <Text>Order reference: {completedOrder.id}</Text>
              <Text>
                Payment status: <strong>{completedOrder.paymentStatus}</strong>. The confirmation
                page will update when asynchronous payment verification arrives.
              </Text>
            </div>
          ) : null}
        </div>

        {showOrderSummary && cart ? (
          <aside className="es-order-summary" aria-label="Order summary">
            <Heading level={3}>Order summary</Heading>
            {cart.items.map((line) => (
              <div className="es-summary-line" key={line.id}>
                <span>{line.title} × {line.quantity}</span>
                <Price amount={line.subtotal} currencyCode={cart.currencyCode} />
              </div>
            ))}
            <dl className="es-totals">
              <div className="es-total-row"><dt>Subtotal</dt><dd><Price amount={cart.itemSubtotal} currencyCode={cart.currencyCode} /></dd></div>
              <div className="es-total-row"><dt>Shipping</dt><dd><Price amount={cart.shippingTotal} currencyCode={cart.currencyCode} /></dd></div>
              <div className="es-total-row"><dt>Tax</dt><dd><Price amount={cart.taxTotal} currencyCode={cart.currencyCode} /></dd></div>
              <div className="es-total-row es-total-grand"><dt>Total</dt><dd><Price amount={cart.total} currencyCode={cart.currencyCode} /></dd></div>
            </dl>
          </aside>
        ) : null}
      </div>
    </div>
  )
}
