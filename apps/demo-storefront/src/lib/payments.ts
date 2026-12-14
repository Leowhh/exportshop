export type DemoUpstreamMode = "demo" | "medusa"

/** Explicitly non-provider reference. It must never be presented as a real charge. */
export const DEMO_PAYMENT_REFERENCE = "demo_complete_test"
export const REFUND_FOLLOW_UP_TASK = "T-403"

export interface PaymentBoundary {
  mode: DemoUpstreamMode
  allowLocalDemoCompletion: boolean
  eyebrow: string
  title: string
  description: string
  confirmationLabel: string
  completionNotice: string
}

export function getPaymentBoundary(mode: DemoUpstreamMode): PaymentBoundary {
  if (mode === "medusa") {
    return {
      mode,
      allowLocalDemoCompletion: false,
      eyebrow: "Medusa HTTP upstream",
      title: "Online payment completion is not available here",
      description:
        "The configured Medusa adapter supports catalog, cart, addresses and shipping only. Payment sessions, checkout completion, orders and guest OTP return explicit 503 responses until the corresponding modules are integrated in T-203/T-403.",
      confirmationLabel: "Payment unavailable (503)",
      completionNotice:
        "No payment was attempted and no order was created. Switch COMMERCE_UPSTREAM=demo for the local in-memory checkout.",
    }
  }

  return {
    mode,
    allowLocalDemoCompletion: true,
    eyebrow: "Local demonstration only",
    title: "No real payment will be collected",
    description:
      "This creates an order in the in-memory DemoAtelierUpstreamEngine using the test reference demo_complete_test. It does not contact Stripe, PayPal, Airwallex or any other provider, and it is not evidence of a sandbox or production charge.",
    confirmationLabel: "Create local demo order — no charge",
    completionNotice:
      "Demo ledger status only: no real capture, receipt, fulfillment or email occurred.",
  }
}

export interface RefundBoundary {
  status: "blocked"
  title: string
  body: string
  task: string
}

export function getRefundBoundary(): RefundBoundary {
  return {
    status: "blocked",
    title: "Returns and original-route refunds are not implemented in Phase A",
    body:
      "The entry below is informational only. No return request, refund, credit, or provider reversal will be submitted. Review workflow and real refunds remain follow-up work in T-403; verified payment/account flows are also still required for production use.",
    task: REFUND_FOLLOW_UP_TASK,
  }
}
