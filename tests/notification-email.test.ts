import { describe, expect, it, vi } from "vitest"
import { OutboxService } from "@exportshop/commerce-core"
import {
  EmailConfigurationError,
  EmailPayloadError,
  EmailProviderError,
  RecordingEmailProvider,
  ResendEmailProvider,
  SendGridEmailProvider,
  UnsupportedEmailTopicError,
  createEmailOutboxDispatcher,
  createEmailProviderFromEnv,
  renderEmail,
  topicToEmailTheme,
  type EmailContent,
  type EmailProvider,
  type EmailSendContext,
} from "../packages/adapters/notification-email/src/index.js"

const ORDER_PAYLOAD = {
  email: "buyer@example.com",
  orderId: "ord_test_123",
  totalAmount: 129.99,
  currencyCode: "USD",
}

const OTP_PAYLOAD = {
  email: "buyer@example.com",
  purpose: "login",
  code: "483920",
  expiresInMinutes: 10,
}

const REFUND_PAYLOAD = {
  email: "buyer@example.com",
  refundId: "ref_test_123",
  orderId: "ord_test_123",
  amount: 20,
  currencyCode: "USD",
  status: "processing",
  reason: "Customer requested a partial refund.",
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(body === null ? null : JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  })
}

function mockFetch(
  handler: (url: string, init: RequestInit) => Promise<Response> | Response
): typeof fetch {
  return vi.fn(async (input: RequestInfo | URL, init?: RequestInit) =>
    handler(String(input), init ?? {})
  ) as unknown as typeof fetch
}

function requestBody(init: RequestInit): Record<string, any> {
  return JSON.parse(String(init.body)) as Record<string, any>
}

describe("notification-email bilingual transactional templates", () => {
  const cases = [
    {
      locale: "en",
      theme: "order_placed" as const,
      payload: ORDER_PAYLOAD,
      expected: ["Order confirmation", "ord_test_123", "129.99", "USD"],
      subject: "Order placed: ord_test_123",
    },
    {
      locale: "zh",
      theme: "order_placed" as const,
      payload: { ...ORDER_PAYLOAD, locale: "zh" },
      expected: ["订单确认", "订单号", "ord_test_123", "129.99", "USD"],
      subject: "订单已提交：ord_test_123",
    },
    {
      locale: "en",
      theme: "email_otp" as const,
      payload: OTP_PAYLOAD,
      expected: ["Email verification", "483920", "10 minutes", "Account sign-in"],
      subject: "Your email verification code",
    },
    {
      locale: "zh",
      theme: "email_otp" as const,
      payload: { ...OTP_PAYLOAD, locale: "zh", purpose: "guest_order_lookup" },
      expected: ["邮箱验证码", "483920", "10 分钟", "游客订单查询"],
      subject: "您的邮箱验证码",
    },
    {
      locale: "en",
      theme: "refund_notification" as const,
      payload: REFUND_PAYLOAD,
      expected: [
        "Refund notification",
        "ref_test_123",
        "ord_test_123",
        "20.00",
        "processing",
      ],
      subject: "Refund notification for order ord_test_123",
    },
    {
      locale: "zh",
      theme: "refund_notification" as const,
      payload: { ...REFUND_PAYLOAD, locale: "zh" },
      expected: ["退款通知", "退款编号", "ref_test_123", "订单号", "20.00", "处理中"],
      subject: "订单 ord_test_123 的退款通知",
    },
  ]

  it.each(cases)(
    "renders $locale $locale/$theme with subject, HTML and plain text",
    ({ theme, payload, locale, expected, subject }) => {
      const localizedPayload =
        theme === "refund_notification" && locale === "zh"
          ? { ...payload, status: "processing", statusLabel: "处理中" }
          : payload
      const rendered = renderEmail(theme, localizedPayload)

      expect(rendered.locale).toBe(locale)
      expect(rendered.to).toBe("buyer@example.com")
      expect(rendered.subject).toBe(subject)
      for (const text of expected) {
        expect(rendered.html).toContain(text)
        expect(rendered.text).toContain(text)
      }
      expect(rendered.html).toContain("<!doctype html>")
      expect(rendered.text.length).toBeGreaterThan(0)
      expect(rendered.text).not.toContain("<table")
    }
  )

  it("escapes buyer-controlled HTML and rejects header-breaking IDs", () => {
    const attack = `<script>alert("x")</script><img src=x onerror='alert(1)'>`
    const rendered = renderEmail("order_placed", {
      ...ORDER_PAYLOAD,
      orderId: attack,
      customerName: `<b>${attack}</b>`,
    })

    expect(rendered.html).not.toContain("<script>")
    expect(rendered.html).not.toContain("<img src=x")
    expect(rendered.html).toContain("&lt;script&gt;alert(&quot;x&quot;)&lt;/script&gt;")
    expect(rendered.html).toContain("onerror=&#39;alert(1)&#39;")
    expect(rendered.html).toContain("&lt;b&gt;")

    const refund = renderEmail("refund_notification", {
      ...REFUND_PAYLOAD,
      reason: `</p><script>alert("refund")</script>`,
    })
    expect(refund.html).not.toContain("<script>")
    expect(refund.html).toContain("&lt;/p&gt;&lt;script&gt;")

    expect(() =>
      renderEmail("order_placed", {
        ...ORDER_PAYLOAD,
        orderId: "ord_ok\r\nBcc: attacker@example.com",
      })
    ).toThrow(EmailPayloadError)
  })

  it("falls back to English for missing or unsupported locales and normalizes zh-CN", () => {
    const missing = renderEmail("email_otp", OTP_PAYLOAD)
    const unsupported = renderEmail("email_otp", OTP_PAYLOAD, { locale: "fr-FR" })
    const empty = renderEmail("email_otp", OTP_PAYLOAD, { locale: "" })
    const chinese = renderEmail("email_otp", OTP_PAYLOAD, { locale: "zh-CN" })

    expect(missing.locale).toBe("en")
    expect(unsupported.subject).toBe("Your email verification code")
    expect(empty.locale).toBe("en")
    expect(chinese.locale).toBe("zh")
    expect(chinese.subject).toBe("您的邮箱验证码")
  })

  it("rejects unknown themes and malformed required data", () => {
    expect(() => renderEmail("order_shipped", ORDER_PAYLOAD)).toThrow(
      UnsupportedEmailTopicError
    )
    expect(() =>
      renderEmail("order_placed", { ...ORDER_PAYLOAD, totalAmount: "129.99" })
    ).toThrow(/totalAmount/)
    expect(() =>
      renderEmail("order_placed", { ...ORDER_PAYLOAD, email: "not-an-email" })
    ).toThrow(/email/)
    expect(() =>
      renderEmail("refund_notification", { ...REFUND_PAYLOAD, currencyCode: "US" })
    ).toThrow(/currencyCode/)
  })
})

describe("notification-email HTTP providers", () => {
  it("sends Resend request with endpoint, bearer auth, body and Idempotency-Key", async () => {
    const fetchImpl = mockFetch(async (url, init) => {
      expect(url).toBe("https://mock.resend.test/emails")
      expect(init.method).toBe("POST")
      const headers = new Headers(init.headers)
      expect(headers.get("Authorization")).toBe("Bearer re_test_secret")
      expect(headers.get("Content-Type")).toBe("application/json")
      expect(headers.get("Idempotency-Key")).toBe("outbox_msg_stable_123")
      const body = requestBody(init)
      expect(body).toMatchObject({
        from: "Export Shop <orders@example.com>",
        to: ["buyer@example.com"],
        subject: "Order placed: ord_test_123",
        reply_to: "support@example.com",
      })
      expect(body.html).toContain("ord_test_123")
      expect(body.text).toContain("ord_test_123")
      return jsonResponse({ id: "resend_provider_1" }, 200)
    })

    const provider = new ResendEmailProvider({
      apiKey: "re_test_secret",
      from: "Export Shop <orders@example.com>",
      replyTo: "support@example.com",
      apiBaseUrl: "https://mock.resend.test/",
      fetch: fetchImpl,
    })
    const rendered = renderEmail("order_placed", ORDER_PAYLOAD)
    const result = await provider.send(rendered, {
      downstreamIdempotencyKey: "outbox_msg_stable_123",
    })

    expect(result).toEqual({
      provider: "resend",
      accepted: true,
      providerMessageId: "resend_provider_1",
    })
    expect(fetchImpl).toHaveBeenCalledTimes(1)
  })

  it("sends SendGrid v3 request without inventing an idempotency header", async () => {
    const fetchImpl = mockFetch(async (url, init) => {
      expect(url).toBe("https://mock.sendgrid.test/v3/mail/send")
      const headers = new Headers(init.headers)
      expect(headers.get("Authorization")).toBe("Bearer SG.test_secret")
      expect(headers.get("Idempotency-Key")).toBeNull()
      expect(headers.get("Resend-Idempotency-Key")).toBeNull()
      const body = requestBody(init)
      expect(body.personalizations).toEqual([
        { to: [{ email: "buyer@example.com" }] },
      ])
      expect(body.from).toEqual({ email: "orders@example.com", name: "Export Shop" })
      expect(body.reply_to).toEqual({ email: "support@example.com" })
      expect(body.content).toEqual([
        { type: "text/plain", value: expect.stringContaining("483920") },
        { type: "text/html", value: expect.stringContaining("483920") },
      ])
      return new Response(null, { status: 202 })
    })

    const provider = new SendGridEmailProvider({
      apiKey: "SG.test_secret",
      from: "Export Shop <orders@example.com>",
      replyTo: "support@example.com",
      apiBaseUrl: "https://mock.sendgrid.test",
      fetch: fetchImpl,
    })
    const rendered = renderEmail("email_otp", OTP_PAYLOAD)
    const result = await provider.send(rendered, {
      downstreamIdempotencyKey: "must-not-be-sent-to-sendgrid",
    })

    expect(result.accepted).toBe(true)
    expect(result.providerMessageId).toBeNull()
  })

  it("normalizes non-2xx and network errors without leaking API keys or response bodies", async () => {
    const secret = "re_super_secret_value"
    const responseBodySecret = "provider-echoed-sensitive-body"
    const httpFetch = mockFetch(
      async () => jsonResponse({ error: responseBodySecret }, 503)
    )
    const resend = new ResendEmailProvider({
      apiKey: secret,
      from: "orders@example.com",
      apiBaseUrl: "https://mock.resend.test",
      fetch: httpFetch,
    })
    const content: EmailContent = renderEmail("order_placed", ORDER_PAYLOAD)

    const httpError = await resend.send(content).catch((error: unknown) => error)
    expect(httpError).toBeInstanceOf(EmailProviderError)
    expect(httpError).toMatchObject({ statusCode: 503, retryable: true })
    expect(String(httpError)).toContain("HTTP 503")
    expect(String(httpError)).not.toContain(secret)
    expect(String(httpError)).not.toContain(responseBodySecret)

    const badRequestFetch = mockFetch(async () =>
      jsonResponse({ error: "bad request" }, 400)
    )
    const sendgrid = new SendGridEmailProvider({
      apiKey: "SG.super_secret",
      from: "orders@example.com",
      apiBaseUrl: "https://mock.sendgrid.test/v3",
      fetch: badRequestFetch,
    })
    await expect(sendgrid.send(content)).rejects.toMatchObject({
      statusCode: 400,
      retryable: false,
    })
    await expect(sendgrid.send(content)).rejects.not.toThrow("SG.super_secret")

    const networkFetch = mockFetch(async () => {
      throw new Error(`socket failure while using ${secret}`)
    })
    const networkProvider = new ResendEmailProvider({
      apiKey: secret,
      from: "orders@example.com",
      fetch: networkFetch,
    })
    const networkError = await networkProvider.send(content).catch((error) => error)
    expect(networkError).toMatchObject({ statusCode: null, retryable: true })
    expect(String(networkError)).not.toContain(secret)
    expect((networkError as Error).cause).toBeUndefined()
  })

  it("fails closed for missing provider configuration and selects exactly one env provider", async () => {
    expect(() => createEmailProviderFromEnv({})).toThrow(EmailConfigurationError)
    expect(() =>
      createEmailProviderFromEnv({
        RESEND_API_KEY: "re_a",
        SENDGRID_API_KEY: "SG_b",
      })
    ).toThrow(/EMAIL_PROVIDER/)
    expect(() =>
      createEmailProviderFromEnv({ EMAIL_PROVIDER: "postmark" })
    ).toThrow(/resend.*sendgrid.*noop/)
    const noop = createEmailProviderFromEnv({ EMAIL_PROVIDER: "noop" })
    const noopResult = await noop.send(renderEmail("email_otp", OTP_PAYLOAD))
    expect(noopResult).toMatchObject({ accepted: true, provider: "noop" })
    expect(() =>
      new ResendEmailProvider({ apiKey: "", from: "orders@example.com" })
    ).toThrow(/RESEND_API_KEY/)
    expect(() =>
      new SendGridEmailProvider({ apiKey: "SG_x", from: "bad sender" })
    ).toThrow(/sender/)

    const fetchImpl = mockFetch(async () => jsonResponse({ id: "env_1" }))
    const provider = createEmailProviderFromEnv(
      {
        EMAIL_PROVIDER: "resend",
        RESEND_API_KEY: "re_env",
        RESEND_FROM: "orders@example.com",
        RESEND_API_BASE_URL: "https://mock.resend.test",
      },
      { fetch: fetchImpl }
    )
    await provider.send(renderEmail("order_placed", ORDER_PAYLOAD))
    const [, envInit] = vi.mocked(fetchImpl).mock.calls[0] ?? []
    expect(new Headers(envInit?.headers).get("Authorization")).toBe("Bearer re_env")
  })
})

describe("notification-email Outbox mapping and delivery", () => {
  it("maps exactly the three supported notification topics", () => {
    expect(topicToEmailTheme("notification.order_placed")).toBe("order_placed")
    expect(topicToEmailTheme("notification.email_otp")).toBe("email_otp")
    expect(topicToEmailTheme("notification.refund_notification")).toBe(
      "refund_notification"
    )
    expect(() => topicToEmailTheme("notification.tracking")).toThrow(
      UnsupportedEmailTopicError
    )
  })

  it("enqueues the same dedupeKey once and does not send twice after sent", async () => {
    const outbox = new OutboxService()
    const transport = new RecordingEmailProvider()
    const dispatcher = createEmailOutboxDispatcher({ provider: transport })
    const input = {
      topic: "notification.order_placed",
      dedupeKey: "order_placed:ord_test_123:en",
      payload: ORDER_PAYLOAD,
      now: 1_000,
    }

    const first = await outbox.enqueue(input)
    const duplicate = await outbox.enqueue(input)
    expect(first.deduplicated).toBe(false)
    expect(duplicate.deduplicated).toBe(true)
    expect(duplicate.message.id).toBe(first.message.id)

    const sent = await outbox.deliverMessage(first.message.id, dispatcher, 2_000)
    expect(sent.status).toBe("sent")
    expect(sent.attempts).toBe(1)
    const sentAgain = await outbox.deliverMessage(first.message.id, dispatcher, 3_000)
    expect(sentAgain.status).toBe("sent")
    expect(sentAgain.attempts).toBe(1)
    expect(transport.messages).toHaveLength(1)
    expect(transport.messages[0]?.context.downstreamIdempotencyKey).toBe(
      first.message.id
    )
  })

  it("marks failure pending with retry backoff, then sends successfully with the same downstream key", async () => {
    const outbox = new OutboxService()
    const contexts: EmailSendContext[] = []
    let calls = 0
    const provider: EmailProvider = {
      name: "flaky-mock",
      async send(_message, context) {
        calls += 1
        contexts.push(context ?? {})
        if (calls === 1) {
          throw new EmailProviderError({
            provider: "flaky-mock",
            statusCode: 503,
            retryable: true,
            message: "flaky-mock rejected the email request with HTTP 503.",
          })
        }
        return { provider: "flaky-mock", accepted: true, providerMessageId: "ok_1" }
      },
    }
    const dispatcher = createEmailOutboxDispatcher({ provider })
    const { message } = await outbox.enqueue({
      topic: "notification.email_otp",
      dedupeKey: "otp:challenge_test_123",
      payload: OTP_PAYLOAD,
      now: 1_000,
    })

    const failed = await outbox.deliverMessage(message.id, dispatcher, 2_000)
    expect(failed.status).toBe("pending")
    expect(failed.attempts).toBe(1)
    expect(failed.nextRetryAt).toBe(17_000)
    expect(failed.lastError).toContain("HTTP 503")
    expect(failed.sentAt).toBeNull()

    const succeeded = await outbox.deliverMessage(message.id, dispatcher, 17_000)
    expect(succeeded.status).toBe("sent")
    expect(succeeded.attempts).toBe(2)
    expect(succeeded.lastError).toBeNull()
    expect(succeeded.sentAt).not.toBeNull()
    expect(calls).toBe(2)
    expect(contexts[0]?.downstreamIdempotencyKey).toBe(message.id)
    expect(contexts[1]?.downstreamIdempotencyKey).toBe(message.id)
  })

  it("fails unknown topics without calling the provider and propagates errors to Outbox", async () => {
    const transport = new RecordingEmailProvider()
    const dispatcher = createEmailOutboxDispatcher({ provider: transport })
    const outbox = new OutboxService()
    const { message } = await outbox.enqueue({
      topic: "notification.unknown",
      dedupeKey: "unknown:1",
      payload: ORDER_PAYLOAD,
      now: 1_000,
    })

    const failed = await outbox.deliverMessage(message.id, dispatcher, 2_000)
    expect(failed.status).toBe("pending")
    expect(failed.attempts).toBe(1)
    expect(failed.lastError).toContain("notification.unknown")
    expect(transport.messages).toHaveLength(0)
    await expect(
      dispatcher({ ...message, topic: "notification.unknown" }, {
        downstreamIdempotencyKey: message.id,
      })
    ).rejects.toThrow(UnsupportedEmailTopicError)
  })

  it("renders all mapped topics through the dispatcher and supplies stable tracing context", async () => {
    const transport = new RecordingEmailProvider()
    const accepted: string[] = []
    const dispatcher = createEmailOutboxDispatcher({
      provider: transport,
      brandName: "Test Store",
      onAccepted: (event) => accepted.push(event.downstreamIdempotencyKey),
    })
    const messages = [
      {
        id: "outbox_order",
        topic: "notification.order_placed",
        dedupeKey: "order:1",
        payload: { ...ORDER_PAYLOAD, locale: "zh" },
      },
      {
        id: "outbox_otp",
        topic: "notification.email_otp",
        dedupeKey: "otp:1",
        payload: OTP_PAYLOAD,
      },
      {
        id: "outbox_refund",
        topic: "notification.refund_notification",
        dedupeKey: "refund:1",
        payload: REFUND_PAYLOAD,
      },
    ]

    for (const message of messages) {
      await dispatcher(message, { downstreamIdempotencyKey: message.id })
    }

    expect(transport.messages).toHaveLength(3)
    expect(transport.messages.map((item) => item.message.subject)).toEqual([
      "订单已提交：ord_test_123",
      "Your email verification code",
      "Refund notification for order ord_test_123",
    ])
    expect(transport.messages[0]?.message.html).toContain("Test Store")
    expect(accepted).toEqual(["outbox_order", "outbox_otp", "outbox_refund"])
  })

  it("does not silently fail over between providers", () => {
    expect(() =>
      createEmailOutboxDispatcher({
        providers: [new RecordingEmailProvider(), new RecordingEmailProvider()],
      })
    ).toThrow(/providerName/)
    expect(() => createEmailOutboxDispatcher({ providers: [] })).toThrow(
      EmailConfigurationError
    )
  })
})
