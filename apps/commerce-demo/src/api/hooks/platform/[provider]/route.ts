import type {
  MedusaRequest,
  MedusaResponse,
} from "@medusajs/framework/http"

// Medusa compiles API routes as CommonJS. Hide native import() from the CJS
// transform so Node can load the ESM-only core instead of emitting require().
const importEsm = new Function(
  "specifier",
  "return import(specifier)"
) as (specifier: string) => Promise<CoreModule>

async function loadCore() {
  return importEsm("@exportshop/commerce-core")
}

type CoreModule = typeof import("@exportshop/commerce-core", {
  with: { "resolution-mode": "import" },
})
type Verifier =
  | InstanceType<CoreModule["StripeWebhookVerifier"]>
  | InstanceType<CoreModule["PayPalWebhookVerifier"]>

let coreModulePromise: ReturnType<typeof loadCore> | undefined
let inbox: InstanceType<CoreModule["WebhookInboxService"]> | undefined

function getCore(): ReturnType<typeof loadCore> {
  coreModulePromise ??= loadCore()
  return coreModulePromise
}

export const AUTHENTICATE = false
export const CORS = false

// The demo composition root is intentionally in-memory. Production wiring must
// replace this singleton with PostgreSQL repositories and a pg-boss worker.
async function getInbox(core: CoreModule) {
  inbox ??= new core.WebhookInboxService()
  return inbox
}

function buildVerifiers(core: CoreModule): Record<string, Verifier | undefined> {
  const verifiers: Record<string, Verifier | undefined> = {}
  if (process.env.STRIPE_WEBHOOK_SECRET) {
    verifiers.stripe = new core.StripeWebhookVerifier({
      webhookSecret: process.env.STRIPE_WEBHOOK_SECRET,
    })
  }
  if (
    process.env.PAYPAL_WEBHOOK_ID &&
    process.env.PAYPAL_CLIENT_ID &&
    process.env.PAYPAL_CLIENT_SECRET
  ) {
    verifiers.paypal = new core.PayPalWebhookVerifier({
      webhookId: process.env.PAYPAL_WEBHOOK_ID,
      clientId: process.env.PAYPAL_CLIENT_ID,
      clientSecret: process.env.PAYPAL_CLIENT_SECRET,
      apiBaseUrl: process.env.PAYPAL_API_BASE_URL ?? "https://api-m.paypal.com",
    })
  }
  return verifiers
}

export async function POST(
  req: MedusaRequest & { rawBody?: Buffer },
  res: MedusaResponse
): Promise<void> {
  const provider = String(req.params.provider ?? "")
  if (!Buffer.isBuffer(req.rawBody)) {
    res.status(400).json({
      code: "PAYMENT_PROVIDER_UNAVAILABLE",
      error:
        "The original webhook body was not preserved; refusing to verify a reconstructed payload.",
    })
    return
  }

  const core = await getCore()
  const headers = new Headers()
  for (const [key, value] of Object.entries(req.headers)) {
    if (typeof value === "string") headers.set(key, value)
    else if (Array.isArray(value)) headers.set(key, value.join(","))
  }
  const request = new Request(
    `${req.protocol}://${req.get("host")}${req.originalUrl}`,
    {
      method: "POST",
      headers,
      body: new Uint8Array(req.rawBody),
    }
  )

  const result = await core.handlePlatformWebhookRequest(provider, request, {
    inbox: await getInbox(core),
    verifiers: buildVerifiers(core),
  })
  res.status(result.statusCode).json(result.body)
}
