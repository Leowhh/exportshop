import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"

type CommerceCoreModule = typeof import("@exportshop/commerce-core", {
  with: { "resolution-mode": "import" },
})
type ExternalOperationAdapter<Req, Res extends { providerRef: string }> =
  import("@exportshop/commerce-core", {
    with: { "resolution-mode": "import" },
  }).ExternalOperationAdapter<Req, Res>
type OriginalPaymentRefundRequest = import("@exportshop/commerce-core", {
  with: { "resolution-mode": "import" },
}).OriginalPaymentRefundRequest
type OriginalPaymentRefundResult = import("@exportshop/commerce-core", {
  with: { "resolution-mode": "import" },
}).OriginalPaymentRefundResult

interface RmaRuntime {
  core: CommerceCoreModule
  rmaService: InstanceType<CommerceCoreModule["ReturnRefundWorkflowService"]>
}

const demoRefundAdapter: ExternalOperationAdapter<
  OriginalPaymentRefundRequest,
  OriginalPaymentRefundResult
> = {
  provider: "stripe",
  capabilities: { idempotencyKey: true, lookup: true },
  async execute(req) {
    return {
      providerRef: `re_${req.refundRecordId.replace(/[^a-zA-Z0-9_]/g, "")}`,
      status: "succeeded",
    }
  },
  async lookup(ctx) {
    return {
      providerRef: ctx.providerRef ?? `re_lookup_${ctx.idempotencyKey}`,
      status: "succeeded",
    }
  },
}

let runtimePromise: Promise<RmaRuntime> | null = null

function getRuntime(): Promise<RmaRuntime> {
  if (!runtimePromise) {
    runtimePromise = import("@exportshop/commerce-core").then(async (core) => {
      const lockManager = new core.BusinessLockManager(
        new core.InMemoryLockBackend()
      )
      const externalLedger = new core.ExternalOperationLedger()
      const outbox = new core.OutboxService()
      const rmaService = new core.ReturnRefundWorkflowService(
        lockManager,
        externalLedger,
        outbox
      )

      // Initialize realistic operational sample records across markets
      rmaService.registerCapturedPayment({
        paymentRecordId: "pay_ord_us_1041",
        orderId: "ord_us_1041",
        provider: "stripe",
        providerPaymentId: "pi_3QxUs1041",
        currency: "USD",
        capturedAmount: 280,
      })
      await rmaService.requestReturn({
        orderId: "ord_us_1041",
        lineId: "SKU-VESSEL-01 (Stoneware Vessel)",
        quantity: 1,
        maxReturnableQuantity: 2,
        unitPrice: 140,
        currency: "USD",
        reason: "Glaze finish differs slightly from studio sample",
        buyerEmail: "elena.vance@studio-ny.example",
        locale: "en",
      })

      rmaService.registerCapturedPayment({
        paymentRecordId: "pay_ord_eu_2089",
        orderId: "ord_eu_2089",
        provider: "stripe",
        providerPaymentId: "pi_3QxEu2089",
        currency: "EUR",
        capturedAmount: 272,
      })
      const euReq = await rmaService.requestReturn({
        orderId: "ord_eu_2089",
        lineId: "SKU-TRAY-02 (Brushed Aluminum Tray)",
        quantity: 1,
        maxReturnableQuantity: 1,
        unitPrice: 260,
        currency: "EUR",
        reason: "Outer corner dented during transit to Berlin",
        buyerEmail: "lukas.weber@berlin-arch.example",
        locale: "de",
      })
      const euApproved = rmaService.reviewReturn({
        returnId: euReq.returnRequest.id,
        decision: "approve",
        expectVersion: euReq.returnRequest.version,
        reviewerNote: "Approved return to Germany EU warehouse; prepaid label sent",
      })
      rmaService.markReturnInTransit({
        returnId: euApproved.id,
        expectVersion: euApproved.version,
        returnTrackingNumber: "DHL-DE-00340434192",
      })

      rmaService.registerCapturedPayment({
        paymentRecordId: "pay_ord_us_0982",
        orderId: "ord_us_0982",
        provider: "stripe",
        providerPaymentId: "pi_3QxUs0982",
        currency: "USD",
        capturedAmount: 360,
      })
      const doneReq = await rmaService.requestReturn({
        orderId: "ord_us_0982",
        lineId: "SKU-LINEN-03 (Washed Linen Throw)",
        quantity: 1,
        maxReturnableQuantity: 2,
        unitPrice: 180,
        currency: "USD",
        reason: "Ordered two colors to compare, returning natural sand",
        buyerEmail: "m.chen@pacific-design.example",
        locale: "en",
      })
      const doneApproved = rmaService.reviewReturn({
        returnId: doneReq.returnRequest.id,
        decision: "approve",
        expectVersion: doneReq.returnRequest.version,
        reviewerNote: "Received unopened at LAX warehouse",
      })
      await rmaService.receiveAndRefund({
        returnId: doneApproved.id,
        paymentRecordId: "pay_ord_us_0982",
        expectVersion: doneApproved.version,
        refundAmount: 180,
        refundAdapter: demoRefundAdapter,
      })

      return { core, rmaService }
    })
  }
  return runtimePromise
}

export async function GET(
  _req: MedusaRequest,
  res: MedusaResponse
): Promise<void> {
  const { rmaService } = await getRuntime()
  res.status(200).json({
    returns: [...rmaService.returns.values()].reverse(),
    payments: [...rmaService.payments.values()],
    refunds: [...rmaService.refunds.values()],
  })
}

export async function POST(
  req: MedusaRequest,
  res: MedusaResponse
): Promise<void> {
  const body = (req.body ?? {}) as Record<string, unknown>
  const action = String(body.action ?? "")
  const { core, rmaService } = await getRuntime()

  try {
    if (action === "create") {
      const orderId = String(body.orderId ?? "").trim()
      const lineId = String(body.lineId ?? "").trim()
      const quantity = Math.max(1, Number(body.quantity ?? 1))
      const unitPrice = Math.max(1, Number(body.unitPrice ?? 120))
      const currency = String(body.currency ?? "USD").trim().toUpperCase()
      const reason = String(body.reason ?? "").trim()
      const buyerEmail = String(body.buyerEmail ?? "").trim()

      if (!orderId || !lineId || !reason) {
        res.status(400).json({ message: "orderId, lineId, and reason are required" })
        return
      }

      const paymentId = `pay_${orderId}`
      if (!rmaService.payments.has(paymentId)) {
        rmaService.registerCapturedPayment({
          paymentRecordId: paymentId,
          orderId,
          provider: "stripe",
          providerPaymentId: `pi_${orderId}`,
          currency,
          capturedAmount: unitPrice * quantity,
        })
      }

      const created = await rmaService.requestReturn({
        orderId,
        lineId,
        quantity,
        maxReturnableQuantity: Math.max(quantity, 10),
        unitPrice,
        currency,
        reason,
        ...(buyerEmail ? { buyerEmail } : {}),
        locale: "en",
      })
      res.status(200).json({
        ...created,
        paymentRecordId: paymentId,
      })
      return
    }

    const returnId = String(body.returnId ?? "").trim()
    const expectVersion = Number(body.expectVersion)
    if (!returnId || !Number.isInteger(expectVersion) || expectVersion < 1) {
      res.status(400).json({ message: "Valid returnId and integer expectVersion are required" })
      return
    }

    if (action === "approve" || action === "reject") {
      const updated = rmaService.reviewReturn({
        returnId,
        decision: action,
        expectVersion,
        ...(typeof body.reviewerNote === "string" && body.reviewerNote.trim()
          ? { reviewerNote: body.reviewerNote.trim() }
          : {}),
      })
      res.status(200).json({ returnRequest: updated })
      return
    }

    if (action === "mark_in_transit") {
      const updated = rmaService.markReturnInTransit({
        returnId,
        expectVersion,
        ...(typeof body.returnTrackingNumber === "string"
          ? { returnTrackingNumber: body.returnTrackingNumber.trim() }
          : {}),
      })
      res.status(200).json({ returnRequest: updated })
      return
    }

    if (action === "receive_and_refund") {
      const paymentRecordId = String(body.paymentRecordId ?? "")
      const refundAmount =
        body.refundAmount !== undefined ? Number(body.refundAmount) : undefined
      const outcome = await rmaService.receiveAndRefund({
        returnId,
        paymentRecordId,
        expectVersion,
        ...(refundAmount !== undefined ? { refundAmount } : {}),
        refundAdapter: demoRefundAdapter,
      })
      res.status(200).json(outcome)
      return
    }

    res.status(400).json({ message: `Unsupported RMA action: ${action}` })
  } catch (err) {
    if (err instanceof core.PlatformError) {
      res.status(err.statusCode).json({
        code: err.code,
        message: err.message,
        details: err.details,
      })
      return
    }
    res.status(500).json({ message: "RMA action failed" })
  }
}
