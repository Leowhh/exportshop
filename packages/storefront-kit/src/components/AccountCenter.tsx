import { useState, type FormEvent } from "react"
import { useCommerce } from "../commerce.js"
import { cx } from "../format.js"
import { useCommerceAction } from "../hooks/index.js"
import type { CustomerDTO, OrderDTO } from "../types.js"
import {
  Button,
  Checkbox,
  ErrorNotice,
  Field,
  Heading,
  Input,
  LoadingNotice,
  Price,
  SuccessNotice,
  Text,
} from "./ui.js"

export interface AccountCenterProps {
  customer?: CustomerDTO | null
  orders?: OrderDTO[]
  onCustomerChange?: (customer: CustomerDTO | null) => void
  onVerified?: (customer: CustomerDTO, claimedOrderIds: string[]) => void
  onLogout?: () => void
  onSelectOrder?: (order: OrderDTO) => void
  onOAuth?: (provider: "google" | "apple") => void
  showOAuth?: boolean
  countryCode?: string
  className?: string
  title?: string
}

export function AccountCenter({
  customer: suppliedCustomer,
  orders: suppliedOrders,
  onCustomerChange,
  onVerified,
  onLogout,
  onSelectOrder,
  onOAuth,
  showOAuth = false,
  countryCode,
  className,
  title = "Account",
}: AccountCenterProps) {
  const commerce = useCommerce()
  const customer = suppliedCustomer !== undefined ? suppliedCustomer : commerce.customer
  const [email, setEmail] = useState(customer?.email ?? "")
  const [challengeId, setChallengeId] = useState("")
  const [code, setCode] = useState("")
  const [marketingOptIn, setMarketingOptIn] = useState(false)
  const [challengeExpiresAt, setChallengeExpiresAt] = useState<number | null>(null)

  const requestOtp = useCommerceAction(
    "account.otp_request",
    (input: { email: string }, action) => commerce.client.requestAccountOtp(input, { action }),
    {
      onSuccess: (challenge) => {
        setChallengeId(challenge.challengeId)
        setChallengeExpiresAt(challenge.expiresAt)
      },
    }
  )

  const verifyOtp = useCommerceAction(
    "account.otp_verify",
    (
      input: { challengeId: string; code: string; countryCode?: string; marketingOptIn?: boolean },
      action
    ) => commerce.client.verifyAccountOtp(input, { action }),
    {
      onSuccess: (response) => {
        commerce.setCustomer(response.customer)
        onCustomerChange?.(response.customer)
        onVerified?.(response.customer, response.claimedOrderIds)
        setCode("")
      },
    }
  )

  const logout = useCommerceAction(
    "account.logout",
    (_input: Record<string, never>, action) => commerce.client.logout({ action }),
    {
      onSuccess: () => {
        commerce.setCustomer(null)
        onCustomerChange?.(null)
        setChallengeId("")
        setCode("")
        onLogout?.()
      },
    }
  )

  function request(event: FormEvent) {
    event.preventDefault()
    if (!email.trim()) return
    void requestOtp.execute({ email: email.trim() }).catch(() => undefined)
  }

  function verify(event: FormEvent) {
    event.preventDefault()
    if (!challengeId || !code.trim()) return
    void verifyOtp
      .execute({
        challengeId,
        code: code.trim(),
        ...(countryCode ? { countryCode } : {}),
        marketingOptIn,
      })
      .catch(() => undefined)
  }

  function signOut() {
    void logout.execute({}).catch(() => undefined)
  }

  const orders = suppliedOrders ?? customer?.orders ?? []

  return (
    <section className={cx("es-account", className)}>
      <Heading level={1}>{title}</Heading>

      {commerce.accountLoading && !customer ? <LoadingNotice>Loading account…</LoadingNotice> : null}

      {customer ? (
        <div className="es-account-profile">
          <SuccessNotice>Signed in as {customer.email}{customer.emailVerified ? " (verified)" : ""}.</SuccessNotice>
          <div className="es-button-row">
            <Button className="es-button-secondary" disabled={logout.loading} onClick={signOut}>
              {logout.loading ? "Signing out…" : "Sign out"}
            </Button>
            <Button className="es-link-button" onClick={() => void commerce.refreshAccount().catch(() => undefined)}>
              Refresh orders
            </Button>
          </div>
          <ErrorNotice error={logout.error} onRetry={() => void logout.retry().catch(() => undefined)} />

          <div className="es-order-list">
            <Heading level={2}>Order history</Heading>
            {orders.length === 0 ? <Text tone="muted">No orders are linked to this account yet.</Text> : null}
            {orders.map((order) => (
              <article className="es-order-list-item" key={order.id}>
                <div>
                  <Heading level={3}>{order.id}</Heading>
                  <Text tone="muted">{new Date(order.createdAt).toLocaleDateString()}</Text>
                  <Text>{order.paymentStatus} · {order.fulfillmentStatus}</Text>
                </div>
                <Price amount={order.totalAmount} currencyCode={order.currencyCode} />
                {onSelectOrder ? (
                  <Button className="es-link-button" onClick={() => onSelectOrder(order)}>
                    View order
                  </Button>
                ) : null}
              </article>
            ))}
          </div>
        </div>
      ) : (
        <div className="es-account-login">
          <form className="es-form" onSubmit={request}>
            <Heading level={2}>Email one-time code</Heading>
            <Field label="Email address">
              <Input
                type="email"
                name="email"
                autoComplete="email"
                required
                value={email}
                onChange={(event) => setEmail(event.target.value)}
              />
            </Field>
            <Button type="submit" className="es-button-primary" disabled={requestOtp.loading || !email.trim()}>
              {requestOtp.loading ? "Sending…" : "Send one-time code"}
            </Button>
            <ErrorNotice error={requestOtp.error} onRetry={() => void requestOtp.retry().catch(() => undefined)} />
          </form>

          {showOAuth && onOAuth ? (
            <div className="es-oauth-row">
              <Button className="es-button-secondary" onClick={() => onOAuth("google")}>Continue with Google</Button>
              <Button className="es-button-secondary" onClick={() => onOAuth("apple")}>Continue with Apple</Button>
            </div>
          ) : null}

          {challengeId ? (
            <form className="es-form" onSubmit={verify}>
              <Heading level={2}>Enter verification code</Heading>
              <Text tone="muted">
                Challenge expires at {challengeExpiresAt ? new Date(challengeExpiresAt).toLocaleTimeString() : "the configured time"}.
              </Text>
              <Field label="6-digit code">
                <Input
                  name="otp"
                  inputMode="numeric"
                  autoComplete="one-time-code"
                  pattern="[0-9]{6}"
                  maxLength={6}
                  required
                  value={code}
                  onChange={(event) => setCode(event.target.value)}
                />
              </Field>
              <Checkbox
                checked={marketingOptIn}
                onChange={(event) => setMarketingOptIn(event.target.checked)}
                label="Subscribe to marketing emails (optional)"
              />
              <Button type="submit" className="es-button-primary" disabled={verifyOtp.loading || code.length < 6}>
                {verifyOtp.loading ? "Verifying…" : "Verify and sign in"}
              </Button>
              <ErrorNotice error={verifyOtp.error} onRetry={() => void verifyOtp.retry().catch(() => undefined)} />
            </form>
          ) : null}
        </div>
      )}
    </section>
  )
}
