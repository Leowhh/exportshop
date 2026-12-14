import crypto from "node:crypto"
import {
  deriveExternalIdempotencyKey,
  type ExternalOperationAdapter,
  type ExternalOperationLedger,
} from "@exportshop/commerce-core"

/**
 * T-502: Chatwoot open-source customer support adapter:
 * - HMAC identity verification hash for Chatwoot Web Widget
 * - O-07 idempotent contact upsert (`contact:{customerId}`) via ExternalOperationLedger
 * - Read-only Chatwoot Dashboard App sidebar order & tracking payload projector
 */

export function computeChatwootIdentifierHash(
  customerId: string,
  hmacSecret: string
): string {
  return crypto
    .createHmac("sha256", hmacSecret)
    .update(customerId)
    .digest("hex")
}

export interface ChatwootContactSyncRequest {
  customerId: string
  email: string
  name?: string
  locale?: string
  totalOrders?: number
}

export interface ChatwootContactSyncResult {
  providerRef: string
  email: string
}

export interface ChatwootAdapterConfig {
  baseUrl: string
  accountId: string
  apiAccessToken: string
  inboxId: number
  fetchImpl?: typeof fetch
}

export function createChatwootContactSyncAdapter(
  config: ChatwootAdapterConfig
): ExternalOperationAdapter<
  ChatwootContactSyncRequest,
  ChatwootContactSyncResult
> {
  const fetchFn = config.fetchImpl ?? fetch
  const baseUrl = config.baseUrl.replace(/\/+$/, "")

  return {
    provider: "chatwoot",
    capabilities: {
      idempotencyKey: true,
      lookup: true,
    },

    async execute(
      req: ChatwootContactSyncRequest,
      ctx: { idempotencyKey: string }
    ): Promise<ChatwootContactSyncResult> {
      const res = await fetchFn(
        `${baseUrl}/api/v1/accounts/${encodeURIComponent(config.accountId)}/contacts`,
        {
          method: "POST",
          headers: {
            "content-type": "application/json",
            api_access_token: config.apiAccessToken,
            "idempotency-key": ctx.idempotencyKey,
          },
          body: JSON.stringify({
            inbox_id: config.inboxId,
            identifier: req.customerId,
            email: req.email,
            name: req.name ?? req.email,
            custom_attributes: {
              exportshop_customer_id: req.customerId,
              locale: req.locale ?? "en",
              total_orders: req.totalOrders ?? 0,
            },
          }),
        }
      )

      if (!res.ok) {
        const text = await res.text().catch(() => "")
        const err = new Error(
          `Chatwoot contact upsert failed (${res.status}): ${text}`
        ) as Error & { status?: number }
        err.status = res.status
        throw err
      }

      const data = (await res.json()) as {
        payload?: { contact?: { id?: string | number } }
        id?: string | number
      }
      const id = String(
        data.payload?.contact?.id ?? data.id ?? req.customerId
      )
      return {
        providerRef: id,
        email: req.email,
      }
    },

    async lookup(ctx: {
      idempotencyKey: string
    }): Promise<ChatwootContactSyncResult | null> {
      const customerId = ctx.idempotencyKey.replace(/^contact:/, "")
      const res = await fetchFn(
        `${baseUrl}/api/v1/accounts/${encodeURIComponent(config.accountId)}/contacts/search?q=${encodeURIComponent(customerId)}`,
        {
          method: "GET",
          headers: { api_access_token: config.apiAccessToken },
        }
      )
      if (res.status === 404) return null
      if (!res.ok) {
        throw new Error(`Chatwoot contact lookup failed (${res.status})`)
      }
      const data = (await res.json()) as {
        payload?: Array<{ id?: string | number; identifier?: string; email?: string }>
      }
      const found = data.payload?.find((c) => c.identifier === customerId)
      if (!found) return null
      return {
        providerRef: String(found.id ?? customerId),
        email: found.email ?? "",
      }
    },

    isAlreadyDone(err: unknown): boolean {
      const status = (err as { status?: number })?.status
      return status === 409 || status === 422
    },
  }
}

export async function syncChatwootContactIdempotent(options: {
  ledger: ExternalOperationLedger
  adapter: ExternalOperationAdapter<
    ChatwootContactSyncRequest,
    ChatwootContactSyncResult
  >
  request: ChatwootContactSyncRequest
}) {
  const idempotencyKey = deriveExternalIdempotencyKey({
    type: "support.contact.upsert",
    customerId: options.request.customerId,
  })
  return options.ledger.runExternal(
    {
      opType: "support.contact.upsert",
      entityType: "customer",
      entityId: options.request.customerId,
      idempotencyKey,
      request: options.request,
    },
    options.adapter
  )
}

export interface SidebarOrderInput {
  orderId: string
  displayId?: string
  status: string
  currency: string
  total: number
  createdAt: string
  shipments?: Array<{
    packageId: string
    status: string
    carrier?: string
    trackingNumber?: string
  }>
}

export interface ChatwootSidebarOrdersPayload {
  customerEmail: string
  readOnly: true
  orderCount: number
  orders: Array<{
    orderId: string
    displayId: string
    status: string
    currency: string
    total: number
    createdAt: string
    trackingSummary: Array<{
      packageId: string
      status: string
      carrier: string
      trackingNumber: string | null
    }>
  }>
}

/**
 * Projects a strictly read-only, secret-free order & tracking payload
 * for the Chatwoot Dashboard App conversation sidebar.
 */
export function buildChatwootSidebarOrdersPayload(
  customerEmail: string,
  orders: readonly SidebarOrderInput[]
): ChatwootSidebarOrdersPayload {
  return {
    customerEmail: customerEmail.trim().toLowerCase(),
    readOnly: true,
    orderCount: orders.length,
    orders: orders.map((order) => ({
      orderId: order.orderId,
      displayId: order.displayId ?? order.orderId,
      status: order.status,
      currency: order.currency.toUpperCase(),
      total: order.total,
      createdAt: order.createdAt,
      trackingSummary: (order.shipments ?? []).map((s) => ({
        packageId: s.packageId,
        status: s.status,
        carrier: s.carrier ?? "pending",
        trackingNumber: s.trackingNumber ?? null,
      })),
    })),
  }
}
