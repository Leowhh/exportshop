"use client"

import { useState, type FormEvent } from "react"
import { useRouter } from "next/navigation"
import {
  Button,
  ErrorNotice,
  Field,
  Input,
  SuccessNotice,
  useCommerce,
  type OtpChallenge,
} from "@exportshop/storefront-kit"
import { useDemoCopy } from "./use-demo-copy"

export function GuestOrderLookup() {
  const commerce = useCommerce()
  const router = useRouter()
  const { locale } = useDemoCopy()
  const [orderId, setOrderId] = useState("")
  const [email, setEmail] = useState("")
  const [directOrderId, setDirectOrderId] = useState("")
  const [challenge, setChallenge] = useState<OtpChallenge | null>(null)
  const [code, setCode] = useState("")
  const [busy, setBusy] = useState<"request" | "verify" | null>(null)
  const [error, setError] = useState<unknown>(null)
  const [notice, setNotice] = useState("")

  async function requestOtp(event: FormEvent) {
    event.preventDefault()
    setBusy("request")
    setError(null)
    setNotice("")
    try {
      const input = { email: email.trim(), orderId: orderId.trim() }
      const result = await commerce.execute(
        "orders.guest_otp_request",
        input,
        (action) => commerce.client.requestGuestOrderOtp(input, { action })
      )
      setChallenge(result)
      setNotice(
        locale === "zh"
          ? "验证码挑战已创建。演示不会发送邮件；请通过受控测试实例读取测试验证码，勿在日志中记录真实 OTP。"
          : "Challenge created. This demo sends no email; obtain the test code from the controlled demo instance. Never log a real OTP."
      )
    } catch (caught) {
      setError(caught)
    } finally {
      setBusy(null)
    }
  }

  async function verifyOtp(event: FormEvent) {
    event.preventDefault()
    if (!challenge) return
    setBusy("verify")
    setError(null)
    try {
      const input = { challengeId: challenge.challengeId, code: code.trim() }
      const result = await commerce.execute(
        "orders.guest_otp_verify",
        input,
        (action) => commerce.client.verifyGuestOrderOtp(input, { action })
      )
      router.push(`/orders/${encodeURIComponent(result.order.id)}?verified=1`)
    } catch (caught) {
      setError(caught)
    } finally {
      setBusy(null)
    }
  }

  function openDirectOrder(event: FormEvent) {
    event.preventDefault()
    const normalized = directOrderId.trim()
    if (normalized) router.push(`/orders/${encodeURIComponent(normalized)}`)
  }

  return (
    <div className="lookup-layout">
      <section className="lookup-card">
        <span className="eyebrow">Cross-device / verified email</span>
        <h2>Guest order OTP</h2>
        <p>
          Request a six-digit code for the order email. The BFF enforces OTP purpose, expiry,
          attempt checks and signed order-access cookies. Email delivery itself is not connected.
        </p>
        <form className="host-form" onSubmit={(event) => void requestOtp(event)}>
          <Field label="Order ID">
            <Input
              name="orderId"
              required
              value={orderId}
              onChange={(event) => setOrderId(event.target.value)}
              placeholder="ord_..."
              autoComplete="off"
            />
          </Field>
          <Field label="Purchase email">
            <Input
              name="email"
              type="email"
              required
              value={email}
              onChange={(event) => setEmail(event.target.value)}
              autoComplete="email"
            />
          </Field>
          <Button type="submit" className="es-button-primary" disabled={busy !== null}>
            {busy === "request" ? "Requesting…" : "Request one-time code"}
          </Button>
        </form>

        {challenge ? (
          <form className="host-form otp-form" onSubmit={(event) => void verifyOtp(event)}>
            <Field label="Six-digit code" hint="The challenge ID is kept in component state and is never printed.">
              <Input
                name="guestOtp"
                inputMode="numeric"
                autoComplete="one-time-code"
                pattern="[0-9]{6}"
                maxLength={6}
                required
                value={code}
                onChange={(event) => setCode(event.target.value)}
              />
            </Field>
            <Button type="submit" className="es-button-primary" disabled={busy !== null || code.length !== 6}>
              {busy === "verify" ? "Verifying…" : "Verify and open order"}
            </Button>
          </form>
        ) : null}
        {notice ? <SuccessNotice>{notice}</SuccessNotice> : null}
        <ErrorNotice error={error} />
      </section>

      <section className="lookup-card lookup-direct">
        <span className="eyebrow">Same browser / after checkout</span>
        <h2>Open with access cookie</h2>
        <p>
          Orders completed in this browser receive a signed, HttpOnly order-access cookie. Enter
          the order reference directly; no order list is exposed without authorization.
        </p>
        <form className="host-form" onSubmit={openDirectOrder}>
          <Field label="Order ID">
            <Input
              name="directOrderId"
              required
              value={directOrderId}
              onChange={(event) => setDirectOrderId(event.target.value)}
              placeholder="ord_..."
            />
          </Field>
          <button type="submit" className="button-link button-primary">Open order</button>
        </form>
        <div className="demo-limit-note">
          <strong>Local test tip</strong>
          <p>
            Automated route tests can read <code>DemoAtelierUpstreamEngine.lastIssuedOtpCodeForTest</code>{" "}
            inside the test process. This value is deliberately not exposed by the HTTP API or
            browser UI.
          </p>
        </div>
      </section>
    </div>
  )
}
