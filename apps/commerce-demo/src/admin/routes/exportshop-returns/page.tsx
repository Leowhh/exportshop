import { defineRouteConfig } from "@medusajs/admin-sdk"
import { ArrowPath, Plus } from "@medusajs/icons"
import {
  Badge,
  Button,
  Container,
  Drawer,
  Heading,
  Input,
  Label,
  Select,
  StatusBadge,
  Table,
  Tabs,
  Text,
  Textarea,
  toast,
} from "@medusajs/ui"
import { useCallback, useEffect, useMemo, useState, type FormEvent } from "react"
import { useTranslation } from "react-i18next"

interface ReturnItem {
  id: string
  orderId: string
  lineId: string
  quantity: number
  reason: string
  currency: string
  estimatedRefundAmount: number
  refundedAmount: number
  status: string
  version: number
  providerRefundRef?: string
  returnTrackingNumber?: string
  reviewerNote?: string
  buyerEmail?: string
  createdAt: string
}

interface PaymentItem {
  id: string
  orderId: string
  provider: string
  providerPaymentId: string
  currency: string
  capturedAmount: number
  refundedAmount: number
  status: string
}

function rmaStatusColor(
  status: string
): "orange" | "blue" | "green" | "red" | "grey" {
  if (status === "requested") return "orange"
  if (
    status === "approved" ||
    status === "return_in_transit" ||
    status === "received"
  )
    return "blue"
  if (status === "completed") return "green"
  if (status === "rejected") return "red"
  return "grey"
}

const ExportShopReturnsDeskPage = () => {
  const { t } = useTranslation("exportshop")
  const [returnsList, setReturnsList] = useState<ReturnItem[]>([])
  const [paymentsList, setPaymentsList] = useState<PaymentItem[]>([])
  const [tab, setTab] = useState<string>("all")
  const [search, setSearch] = useState<string>("")
  const [busy, setBusy] = useState(false)

  // Create Drawer state
  const [createOpen, setCreateOpen] = useState(false)
  const [newOrderId, setNewOrderId] = useState("ord_us_1095")
  const [newLineId, setNewLineId] = useState("SKU-VESSEL-01 (Stoneware Vessel)")
  const [newQty, setNewQty] = useState("1")
  const [newUnitPrice, setNewUnitPrice] = useState("140")
  const [newCurrency, setNewCurrency] = useState("USD")
  const [newEmail, setNewEmail] = useState("buyer@studio.example")
  const [newReason, setNewReason] = useState("")

  // Manage Drawer state
  const [activeRmaId, setActiveRmaId] = useState<string | null>(null)
  const [reviewerNote, setReviewerNote] = useState("")
  const [trackingNo, setTrackingNo] = useState("")
  const [customRefundAmount, setCustomRefundAmount] = useState("")

  const refresh = useCallback(async () => {
    const res = await fetch("/admin/exportshop/returns", {
      credentials: "include",
    })
    if (!res.ok) throw new Error(`HTTP ${res.status}`)
    const json = (await res.json()) as {
      returns: ReturnItem[]
      payments: PaymentItem[]
    }
    setReturnsList(json.returns)
    setPaymentsList(json.payments)
  }, [])

  useEffect(() => {
    void refresh().catch(() => undefined)
  }, [refresh])

  const activeRma = useMemo(
    () => returnsList.find((r) => r.id === activeRmaId) ?? null,
    [returnsList, activeRmaId]
  )
  const activePayment = useMemo(
    () =>
      activeRma
        ? paymentsList.find((p) => p.orderId === activeRma.orderId) ?? null
        : null,
    [paymentsList, activeRma]
  )

  function openManageDrawer(ret: ReturnItem) {
    setActiveRmaId(ret.id)
    setReviewerNote(ret.reviewerNote ?? "")
    setTrackingNo(ret.returnTrackingNumber ?? "")
    setCustomRefundAmount(String(ret.estimatedRefundAmount))
  }

  const filteredReturns = useMemo(() => {
    const q = search.trim().toLowerCase()
    return returnsList.filter((r) => {
      if (tab === "requested" && r.status !== "requested") return false
      if (
        tab === "approved" &&
        r.status !== "approved" &&
        r.status !== "return_in_transit" &&
        r.status !== "received"
      )
        return false
      if (tab === "completed" && r.status !== "completed") return false
      if (
        tab === "rejected" &&
        r.status !== "rejected" &&
        r.status !== "canceled"
      )
        return false

      if (!q) return true
      return (
        r.id.toLowerCase().includes(q) ||
        r.orderId.toLowerCase().includes(q) ||
        r.lineId.toLowerCase().includes(q) ||
        (r.buyerEmail ?? "").toLowerCase().includes(q) ||
        r.reason.toLowerCase().includes(q)
      )
    })
  }, [returnsList, tab, search])

  const stats = useMemo(() => {
    const pending = returnsList.filter((r) => r.status === "requested").length
    const inProgress = returnsList.filter(
      (r) =>
        r.status === "approved" ||
        r.status === "return_in_transit" ||
        r.status === "received"
    ).length
    const completed = returnsList.filter((r) => r.status === "completed")
    return {
      pending,
      inProgress,
      completedCount: completed.length,
    }
  }, [returnsList])

  async function handleCreateRma(event: FormEvent) {
    event.preventDefault()
    if (!newReason.trim()) return
    setBusy(true)
    try {
      const res = await fetch("/admin/exportshop/returns", {
        method: "POST",
        credentials: "include",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          action: "create",
          orderId: newOrderId,
          lineId: newLineId,
          quantity: Number(newQty),
          unitPrice: Number(newUnitPrice),
          currency: newCurrency,
          buyerEmail: newEmail,
          reason: newReason,
        }),
      })
      const json = await res.json()
      if (!res.ok) {
        toast.error(json.message || "Failed to register RMA")
      } else {
        setCreateOpen(false)
        setNewReason("")
        await refresh()
        toast.success(
          json.reusedExisting
            ? t("returns.reusedToast")
            : t("returns.createdToast")
        )
      }
    } catch {
      toast.error("Network error")
    } finally {
      setBusy(false)
    }
  }

  async function executeRmaAction(
    payload: Record<string, unknown>,
    successMsg: string
  ) {
    setBusy(true)
    try {
      const res = await fetch("/admin/exportshop/returns", {
        method: "POST",
        credentials: "include",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(payload),
      })
      const json = await res.json()
      if (!res.ok) {
        toast.error(json.message || "Operation rejected")
      } else {
        await refresh()
        toast.success(successMsg)
      }
    } catch {
      toast.error("Network error")
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="flex flex-col gap-y-4">
      <Container className="flex items-start justify-between px-6 py-5">
        <div>
          <Heading level="h1">{t("returns.title")}</Heading>
          <Text size="small" className="text-ui-fg-subtle mt-1">
            {t("returns.subtitle")}
          </Text>
        </div>
        <Button size="small" onClick={() => setCreateOpen(true)}>
          <Plus />
          {t("returns.newRma")}
        </Button>
      </Container>

      {/* KPI Cards */}
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
        <Container className="p-5">
          <Text size="xsmall" className="text-ui-fg-subtle">
            {t("returns.kpiPending")}
          </Text>
          <Heading level="h2" className="mt-1 text-2xl">
            {stats.pending}
          </Heading>
        </Container>
        <Container className="p-5">
          <Text size="xsmall" className="text-ui-fg-subtle">
            {t("returns.kpiInProgress")}
          </Text>
          <Heading level="h2" className="mt-1 text-2xl">
            {stats.inProgress}
          </Heading>
        </Container>
        <Container className="p-5">
          <Text size="xsmall" className="text-ui-fg-subtle">
            {t("returns.kpiCompleted")}
          </Text>
          <Heading level="h2" className="mt-1 text-2xl">
            {stats.completedCount}
          </Heading>
        </Container>
      </div>

      {/* Main Queue Table with Tabs + Search */}
      <Container className="divide-y p-0">
        <div className="flex flex-wrap items-center justify-between gap-4 px-6 py-4">
          <Tabs value={tab} onValueChange={setTab}>
            <Tabs.List>
              <Tabs.Trigger value="all">{t("returns.tabAll")}</Tabs.Trigger>
              <Tabs.Trigger value="requested">
                {t("returns.tabRequested")}
              </Tabs.Trigger>
              <Tabs.Trigger value="approved">
                {t("returns.tabApproved")}
              </Tabs.Trigger>
              <Tabs.Trigger value="completed">
                {t("returns.tabCompleted")}
              </Tabs.Trigger>
              <Tabs.Trigger value="rejected">
                {t("returns.tabRejected")}
              </Tabs.Trigger>
            </Tabs.List>
          </Tabs>

          <div className="w-full sm:w-72">
            <Input
              size="small"
              type="search"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder={t("returns.searchPlaceholder")}
            />
          </div>
        </div>

        {filteredReturns.length === 0 ? (
          <div className="px-6 py-12 text-center">
            <Text size="small" className="text-ui-fg-subtle">
              {t("returns.empty")}
            </Text>
          </div>
        ) : (
          <Table>
            <Table.Header>
              <Table.Row>
                <Table.HeaderCell>{t("returns.colRma")}</Table.HeaderCell>
                <Table.HeaderCell>{t("returns.colOrder")}</Table.HeaderCell>
                <Table.HeaderCell>{t("returns.colBuyer")}</Table.HeaderCell>
                <Table.HeaderCell>{t("returns.colStatus")}</Table.HeaderCell>
                <Table.HeaderCell>{t("returns.colRefund")}</Table.HeaderCell>
                <Table.HeaderCell className="text-right">
                  {t("common.actions")}
                </Table.HeaderCell>
              </Table.Row>
            </Table.Header>
            <Table.Body>
              {filteredReturns.map((ret) => {
                const payment = paymentsList.find(
                  (p) => p.orderId === ret.orderId
                )
                return (
                  <Table.Row key={ret.id}>
                    <Table.Cell>
                      <div className="flex flex-col">
                        <Text size="small" weight="plus">
                          {ret.id}
                        </Text>
                        <Text size="xsmall" className="text-ui-fg-subtle">
                          {ret.createdAt.slice(0, 10)} · v{ret.version}
                        </Text>
                      </div>
                    </Table.Cell>
                    <Table.Cell>
                      <div className="flex flex-col">
                        <Text size="small" weight="plus">
                          {ret.orderId} · {ret.lineId} (×{ret.quantity})
                        </Text>
                        <Text size="xsmall" className="text-ui-fg-subtle">
                          {ret.reason}
                        </Text>
                      </div>
                    </Table.Cell>
                    <Table.Cell>
                      <Text size="small">{ret.buyerEmail || "—"}</Text>
                    </Table.Cell>
                    <Table.Cell>
                      <div className="flex flex-col gap-y-1">
                        <StatusBadge color={rmaStatusColor(ret.status)}>
                          {t(`returns.status.${ret.status}`, {
                            defaultValue: ret.status,
                          })}
                        </StatusBadge>
                        {ret.returnTrackingNumber && (
                          <Text size="xsmall" className="text-ui-fg-subtle">
                            {ret.returnTrackingNumber}
                          </Text>
                        )}
                      </div>
                    </Table.Cell>
                    <Table.Cell>
                      <div className="flex flex-col">
                        <Text size="small" weight="plus">
                          {ret.refundedAmount > 0
                            ? `${ret.refundedAmount} ${ret.currency}`
                            : `${ret.estimatedRefundAmount} ${ret.currency}`}
                        </Text>
                        {payment && (
                          <Text size="xsmall" className="text-ui-fg-subtle">
                            Cap: {payment.capturedAmount} {payment.currency}
                          </Text>
                        )}
                      </div>
                    </Table.Cell>
                    <Table.Cell className="text-right">
                      <Button
                        size="small"
                        variant="secondary"
                        onClick={() => openManageDrawer(ret)}
                      >
                        {t("returns.manage")}
                      </Button>
                    </Table.Cell>
                  </Table.Row>
                )
              })}
            </Table.Body>
          </Table>
        )}
      </Container>

      {/* Create RMA Drawer */}
      <Drawer open={createOpen} onOpenChange={setCreateOpen}>
        <Drawer.Content>
          <form onSubmit={handleCreateRma} className="flex h-full flex-col">
            <Drawer.Header>
              <Drawer.Title>{t("returns.drawerCreateTitle")}</Drawer.Title>
            </Drawer.Header>
            <Drawer.Body className="flex flex-1 flex-col gap-y-4 overflow-y-auto p-6">
              <div className="grid grid-cols-2 gap-4">
                <div className="flex flex-col gap-y-2">
                  <Label>{t("returns.orderId")}</Label>
                  <Input
                    value={newOrderId}
                    onChange={(e) => setNewOrderId(e.target.value)}
                    required
                  />
                </div>
                <div className="flex flex-col gap-y-2">
                  <Label>{t("returns.buyerEmail")}</Label>
                  <Input
                    type="email"
                    value={newEmail}
                    onChange={(e) => setNewEmail(e.target.value)}
                  />
                </div>
              </div>
              <div className="flex flex-col gap-y-2">
                <Label>{t("returns.lineId")}</Label>
                <Input
                  value={newLineId}
                  onChange={(e) => setNewLineId(e.target.value)}
                  required
                />
              </div>
              <div className="grid grid-cols-3 gap-4">
                <div className="flex flex-col gap-y-2">
                  <Label>{t("returns.quantity")}</Label>
                  <Input
                    type="number"
                    min={1}
                    value={newQty}
                    onChange={(e) => setNewQty(e.target.value)}
                    required
                  />
                </div>
                <div className="flex flex-col gap-y-2">
                  <Label>{t("returns.unitPrice")}</Label>
                  <Input
                    type="number"
                    step="0.01"
                    value={newUnitPrice}
                    onChange={(e) => setNewUnitPrice(e.target.value)}
                    required
                  />
                </div>
                <div className="flex flex-col gap-y-2">
                  <Label>{t("returns.currency")}</Label>
                  <Select value={newCurrency} onValueChange={setNewCurrency}>
                    <Select.Trigger>
                      <Select.Value />
                    </Select.Trigger>
                    <Select.Content>
                      {["USD", "EUR", "GBP", "JPY"].map((c) => (
                        <Select.Item key={c} value={c}>
                          {c}
                        </Select.Item>
                      ))}
                    </Select.Content>
                  </Select>
                </div>
              </div>
              <div className="flex flex-col gap-y-2">
                <Label>{t("returns.reason")}</Label>
                <Textarea
                  rows={3}
                  value={newReason}
                  onChange={(e) => setNewReason(e.target.value)}
                  required
                />
              </div>
            </Drawer.Body>
            <Drawer.Footer>
              <Drawer.Close asChild>
                <Button variant="secondary" size="small" type="button">
                  {t("common.cancel")}
                </Button>
              </Drawer.Close>
              <Button size="small" type="submit" isLoading={busy}>
                {t("returns.submitCreate")}
              </Button>
            </Drawer.Footer>
          </form>
        </Drawer.Content>
      </Drawer>

      {/* Review & Original-Payment Refund Drawer */}
      <Drawer
        open={Boolean(activeRma)}
        onOpenChange={(open) => {
          if (!open) setActiveRmaId(null)
        }}
      >
        <Drawer.Content>
          {activeRma && (
            <div className="flex h-full flex-col">
              <Drawer.Header>
                <Drawer.Title>
                  {t("returns.drawerManageTitle")} — {activeRma.id}
                </Drawer.Title>
              </Drawer.Header>
              <Drawer.Body className="flex flex-1 flex-col gap-y-5 overflow-y-auto p-6">
                <div className="flex items-center justify-between">
                  <StatusBadge color={rmaStatusColor(activeRma.status)}>
                    {t(`returns.status.${activeRma.status}`, {
                      defaultValue: activeRma.status,
                    })}
                  </StatusBadge>
                  <Badge size="small" color="grey">
                    {t("common.version")}: v{activeRma.version}
                  </Badge>
                </div>

                <div className="bg-ui-bg-subtle border-ui-border-base rounded-lg border p-4">
                  <Text size="xsmall" weight="plus" className="text-ui-fg-subtle">
                    {activeRma.orderId} · {activeRma.lineId} (×
                    {activeRma.quantity})
                  </Text>
                  <Text size="small" className="mt-1">
                    {activeRma.reason}
                  </Text>
                </div>

                {activePayment && (
                  <div className="border-ui-border-base divide-y rounded-lg border">
                    <div className="bg-ui-bg-subtle px-4 py-2.5">
                      <Text size="xsmall" weight="plus">
                        {t("returns.ledgerCard")} ({activePayment.provider} ·{" "}
                        {activePayment.providerPaymentId})
                      </Text>
                    </div>
                    <div className="grid grid-cols-3 divide-x px-4 py-3 text-center">
                      <div>
                        <Text size="xsmall" className="text-ui-fg-subtle">
                          {t("returns.captured")}
                        </Text>
                        <Text size="small" weight="plus">
                          {activePayment.capturedAmount}{" "}
                          {activePayment.currency}
                        </Text>
                      </div>
                      <div>
                        <Text size="xsmall" className="text-ui-fg-subtle">
                          {t("returns.alreadyRefunded")}
                        </Text>
                        <Text size="small" weight="plus">
                          {activePayment.refundedAmount}{" "}
                          {activePayment.currency}
                        </Text>
                      </div>
                      <div>
                        <Text size="xsmall" className="text-ui-fg-subtle">
                          {t("returns.remainingCap")}
                        </Text>
                        <Text size="small" weight="plus">
                          {Math.max(
                            0,
                            activePayment.capturedAmount -
                              activePayment.refundedAmount
                          )}{" "}
                          {activePayment.currency}
                        </Text>
                      </div>
                    </div>
                  </div>
                )}

                {activeRma.status === "requested" && (
                  <div className="flex flex-col gap-y-3">
                    <Label>{t("returns.reviewerNote")}</Label>
                    <Textarea
                      rows={3}
                      value={reviewerNote}
                      onChange={(e) => setReviewerNote(e.target.value)}
                    />
                    <div className="flex gap-x-2">
                      <Button
                        size="small"
                        isLoading={busy}
                        onClick={() =>
                          void executeRmaAction(
                            {
                              action: "approve",
                              returnId: activeRma.id,
                              expectVersion: activeRma.version,
                              reviewerNote,
                            },
                            t("returns.updatedToast")
                          )
                        }
                      >
                        {t("returns.btnApprove")}
                      </Button>
                      <Button
                        size="small"
                        variant="danger"
                        isLoading={busy}
                        onClick={() =>
                          void executeRmaAction(
                            {
                              action: "reject",
                              returnId: activeRma.id,
                              expectVersion: activeRma.version,
                              reviewerNote,
                            },
                            t("returns.updatedToast")
                          )
                        }
                      >
                        {t("returns.btnReject")}
                      </Button>
                    </div>
                  </div>
                )}

                {activeRma.status === "approved" && (
                  <div className="flex flex-col gap-y-2">
                    <Label>{t("returns.trackingNo")}</Label>
                    <div className="flex gap-x-2">
                      <Input
                        value={trackingNo}
                        onChange={(e) => setTrackingNo(e.target.value)}
                        placeholder="DHL / UPS / FedEx Tracking"
                      />
                      <Button
                        size="small"
                        variant="secondary"
                        isLoading={busy}
                        onClick={() =>
                          void executeRmaAction(
                            {
                              action: "mark_in_transit",
                              returnId: activeRma.id,
                              expectVersion: activeRma.version,
                              returnTrackingNumber: trackingNo,
                            },
                            t("returns.updatedToast")
                          )
                        }
                      >
                        {t("returns.btnInTransit")}
                      </Button>
                    </div>
                  </div>
                )}

                {(activeRma.status === "approved" ||
                  activeRma.status === "return_in_transit" ||
                  activeRma.status === "received") &&
                  activePayment && (
                    <div className="border-ui-border-base flex flex-col gap-y-3 rounded-lg border p-4">
                      <Label>
                        {t("returns.refundAmount")} ({activePayment.currency})
                      </Label>
                      <Input
                        type="number"
                        step="0.01"
                        value={customRefundAmount}
                        onChange={(e) => setCustomRefundAmount(e.target.value)}
                      />
                      <Button
                        size="small"
                        isLoading={busy}
                        onClick={() =>
                          void executeRmaAction(
                            {
                              action: "receive_and_refund",
                              returnId: activeRma.id,
                              paymentRecordId: activePayment.id,
                              expectVersion: activeRma.version,
                              refundAmount: Number(customRefundAmount),
                            },
                            t("returns.refundedToast")
                          )
                        }
                      >
                        {t("returns.btnRefund")}
                      </Button>
                    </div>
                  )}

                {activeRma.providerRefundRef && (
                  <div className="bg-ui-bg-subtle rounded-lg p-4">
                    <Text size="xsmall" className="text-ui-fg-subtle">
                      Provider Refund ID
                    </Text>
                    <Text size="small" weight="plus">
                      {activeRma.providerRefundRef} ({activeRma.refundedAmount}{" "}
                      {activeRma.currency})
                    </Text>
                  </div>
                )}
              </Drawer.Body>
              <Drawer.Footer>
                <Button
                  variant="secondary"
                  size="small"
                  onClick={() => setActiveRmaId(null)}
                >
                  {t("common.cancel")}
                </Button>
              </Drawer.Footer>
            </div>
          )}
        </Drawer.Content>
      </Drawer>
    </div>
  )
}

export const config = defineRouteConfig({
  label: "nav.returns",
  icon: ArrowPath,
  translationNs: "exportshop",
})

export default ExportShopReturnsDeskPage
