import type { SubscriberArgs, SubscriberConfig } from "@medusajs/framework"

// Medusa compiles subscribers as CommonJS; load ESM workspace packages dynamically.
const importEsm = new Function(
  "specifier",
  "return import(specifier)"
) as <T>(specifier: string) => Promise<T>

type CoreModule = typeof import("@exportshop/commerce-core", {
  with: { "resolution-mode": "import" },
})
type EmailModule = typeof import("@exportshop/notification-email", {
  with: { "resolution-mode": "import" },
})

/**
 * Medusa `order.placed` subscriber that writes `notification.order_placed` into
 * the platform Outbox (deduped by `order_placed:{orderId}:{locale}`) and dispatches
 * via `@exportshop/notification-email` (R-07: never send email directly without Outbox).
 */
export default async function orderPlacedEmailSubscriber({
  event: { data },
  container,
}: SubscriberArgs<{ id: string }>) {
  const orderId = data?.id
  if (!orderId) return

  const query = container.resolve("query") as {
    graph: (input: {
      entity: string
      fields: string[]
      filters: Record<string, unknown>
    }) => Promise<{ data: Array<Record<string, unknown>> }>
  }

  const { data: orders } = await query.graph({
    entity: "order",
    fields: ["id", "email", "currency_code", "total", "metadata"],
    filters: { id: orderId },
  })
  const order = orders[0]
  if (!order || typeof order.email !== "string") return

  const metadata = (order.metadata ?? {}) as Record<string, unknown>
  const locale = typeof metadata.locale === "string" ? metadata.locale : "en"

  const [core, emailMod] = await Promise.all([
    importEsm<CoreModule>("@exportshop/commerce-core"),
    importEsm<EmailModule>("@exportshop/notification-email"),
  ])

  const outbox = new core.OutboxService()
  const { message } = await outbox.enqueue({
    topic: "notification.order_placed",
    dedupeKey: `order_placed:${orderId}:${locale}`,
    payload: {
      orderId,
      email: order.email,
      locale,
      currencyCode: String(order.currency_code ?? "usd").toLowerCase(),
      totalAmount: Number(order.total ?? 0),
    },
  })

  const deliver = emailMod.createEmailOutboxDispatcherFromEnv()
  await outbox.deliverMessage(message.id, async (msg) => {
    await deliver(msg)
  })
}

export const config: SubscriberConfig = {
  event: "order.placed",
}
