import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"

type CommerceCoreModule = typeof import("@exportshop/commerce-core", {
  with: { "resolution-mode": "import" },
})

interface LeadsRuntime {
  core: CommerceCoreModule
  inquiryService: InstanceType<CommerceCoreModule["InquiryLeadAdminService"]>
  waitlistService: InstanceType<
    CommerceCoreModule["RestockWaitlistAdminService"]
  >
}

let runtimePromise: Promise<LeadsRuntime> | null = null

function getRuntime(): Promise<LeadsRuntime> {
  if (!runtimePromise) {
    runtimePromise = import("@exportshop/commerce-core").then((core) => {
      const locks = new core.BusinessLockManager(new core.InMemoryLockBackend())
      const outbox = new core.OutboxService()
      const inquiryService = new core.InquiryLeadAdminService()
      const waitlistService = new core.RestockWaitlistAdminService(
        locks,
        outbox
      )

      // Initialize realistic overseas bespoke inquiries & waitlist subscribers
      inquiryService.createOrMergeLead({
        contact: "+49 170 5548291",
        channel: "whatsapp",
        productId: "prod_bespoke_table",
        productTitle: "Monolith Travertine Dining Table",
        variantId: "240cm · Honed Travertine",
        pageUrl: "http://localhost:3000/products/monolith-dining-table",
        locale: "de",
        message: "Requesting custom 260cm slab & white-glove freight quote to Munich.",
      })
      const l2 = inquiryService.createOrMergeLead({
        contact: "procurement@hotel-kyoto.example",
        channel: "email",
        productId: "prod_bespoke_sconce",
        productTitle: "Cast Bronze Wall Sconce",
        variantId: "100V JP · Aged Patina",
        pageUrl: "http://localhost:3000/products/cast-bronze-sconce",
        locale: "ja",
        message: "18 units for boutique suite renovation; need PSE spec sheet & lead time.",
      })
      inquiryService.updateLeadStatus({
        leadId: l2.lead.id,
        to: "following_up",
        expectVersion: l2.lead.version,
        operatorNote: "Sent PSE compliance PDF & 5-week production schedule via email.",
      })

      waitlistService.subscribe({
        variantId: "SKU-LAMP-ED04",
        productTitle: "Edition 04 Cast Aluminum Lamp",
        email: "claire.dubois@paris-atelier.example",
        locale: "en",
      })
      waitlistService.subscribe({
        variantId: "SKU-LAMP-ED04",
        productTitle: "Edition 04 Cast Aluminum Lamp",
        email: "kenji.sato@tokyo-living.example",
        locale: "ja",
      })
      waitlistService.subscribe({
        variantId: "SKU-BOWL-LIMITED",
        productTitle: "Hand-Turned Charred Ash Bowl",
        email: "sarah.miller@brooklyn.example",
        locale: "en",
      })

      return { core, inquiryService, waitlistService }
    })
  }
  return runtimePromise
}

export async function GET(
  _req: MedusaRequest,
  res: MedusaResponse
): Promise<void> {
  const { inquiryService, waitlistService } = await getRuntime()
  res.status(200).json({
    leads: inquiryService.listLeads().reverse(),
    waitlist: waitlistService.listEntries().reverse(),
  })
}

export async function POST(
  req: MedusaRequest,
  res: MedusaResponse
): Promise<void> {
  const body = (req.body ?? {}) as Record<string, unknown>
  const action = String(body.action ?? "")
  const { core, inquiryService, waitlistService } = await getRuntime()

  try {
    if (action === "create_lead") {
      const contact = String(body.contact ?? "").trim()
      const productTitle = String(body.productTitle ?? "").trim()
      if (!contact || !productTitle) {
        res.status(400).json({ message: "contact and productTitle are required" })
        return
      }
      const channelRaw = String(body.channel ?? "email")
      const channel =
        channelRaw === "whatsapp" || channelRaw === "wechat"
          ? channelRaw
          : "email"
      const created = inquiryService.createOrMergeLead({
        contact,
        channel,
        productId: String(body.productId ?? "prod_custom"),
        productTitle,
        variantId: String(body.variantId ?? "Standard / Custom").trim(),
        pageUrl: String(body.pageUrl ?? "http://localhost:3000/products"),
        locale: String(body.locale ?? "en"),
        ...(typeof body.message === "string" && body.message.trim()
          ? { message: body.message.trim() }
          : {}),
      })
      res.status(200).json(created)
      return
    }

    if (action === "update_lead_status") {
      const leadId = String(body.leadId ?? "").trim()
      const expectVersion = Number(body.expectVersion)
      if (!leadId || !Number.isInteger(expectVersion) || expectVersion < 1) {
        res.status(400).json({ message: "Valid leadId and integer expectVersion are required" })
        return
      }
      const updated = inquiryService.updateLeadStatus({
        leadId,
        to: String(body.to ?? "following_up") as
          | "new"
          | "following_up"
          | "converted"
          | "closed",
        expectVersion,
        ...(typeof body.operatorNote === "string" && body.operatorNote.trim()
          ? { operatorNote: body.operatorNote.trim() }
          : {}),
      })
      res.status(200).json({ lead: updated })
      return
    }

    if (action === "subscribe_waitlist") {
      const email = String(body.email ?? "").trim()
      const variantId = String(body.variantId ?? "").trim()
      const productTitle = String(body.productTitle ?? "").trim()
      if (!email || !variantId || !productTitle) {
        res.status(400).json({ message: "email, variantId, and productTitle are required" })
        return
      }
      const created = waitlistService.subscribe({
        variantId,
        productTitle,
        email,
        locale: String(body.locale ?? "en"),
      })
      res.status(200).json(created)
      return
    }

    if (action === "trigger_restock") {
      const outcome = await waitlistService.onInventoryRestocked({
        variantId: String(body.variantId ?? ""),
        previousAvailable: 0,
        newAvailable: Number(body.newAvailable ?? 12),
        productUrl: "http://localhost:3000/products",
      })
      res.status(200).json(outcome)
      return
    }

    res.status(400).json({ message: `Unsupported action: ${action}` })
  } catch (err) {
    if (err instanceof core.PlatformError) {
      res.status(err.statusCode).json({
        code: err.code,
        message: err.message,
        details: err.details,
      })
      return
    }
    res.status(500).json({ message: "Leads action failed" })
  }
}
