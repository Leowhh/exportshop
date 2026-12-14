import { useMemo, useState, type FormEvent } from "react"
import { useCommerce } from "../commerce.js"
import { useCommerceAction } from "../hooks/index.js"
import type { OrderDTO, OrderItemDTO, ReturnDTO } from "../types.js"
import { Button, ErrorNotice, Field, Input, Select, SuccessNotice, Textarea } from "./ui.js"

export interface ReturnRequestProps {
  orderId: string
  order?: OrderDTO | null
  lines?: OrderItemDTO[]
  lineId?: string
  quantity?: number
  reason?: string
  allowGuestOtp?: boolean
  defaultGuestEmail?: string
  onLineIdChange?: (lineId: string) => void
  onQuantityChange?: (quantity: number) => void
  onReasonChange?: (reason: string) => void
  onSuccess?: (result: { returnRequest: ReturnDTO; reusedExisting: boolean }) => void
  onError?: (error: unknown) => void
  className?: string
}

export function ReturnRequest({
  orderId,
  order,
  lines,
  lineId: controlledLineId,
  quantity: controlledQuantity,
  reason: controlledReason,
  allowGuestOtp = false,
  defaultGuestEmail = "",
  onLineIdChange,
  onQuantityChange,
  onReasonChange,
  onSuccess,
  onError,
  className,
}: ReturnRequestProps) {
  const commerce = useCommerce()
  const [verifiedGuestOrder, setVerifiedGuestOrder] = useState<OrderDTO | null>(null)
  const [guestEmail, setGuestEmail] = useState(defaultGuestEmail)
  const [guestOtpCode, setGuestOtpCode] = useState("")
  const [guestChallengeId, setGuestChallengeId] = useState<string | null>(null)

  const effectiveOrder = order ?? verifiedGuestOrder
  const availableLines = useMemo(
    () => lines ?? effectiveOrder?.items ?? [],
    [lines, effectiveOrder?.items]
  )
  const [internalLineId, setInternalLineId] = useState(controlledLineId ?? availableLines[0]?.lineId ?? "")
  const [internalQuantity, setInternalQuantity] = useState(controlledQuantity ?? 1)
  const [internalReason, setInternalReason] = useState(controlledReason ?? "")
  const lineId = controlledLineId ?? (internalLineId || availableLines[0]?.lineId || "")
  const quantity = controlledQuantity ?? internalQuantity
  const reason = controlledReason ?? internalReason
  const selectedLine = availableLines.find((line) => line.lineId === lineId)
  const maxQuantity = selectedLine
    ? Math.max(1, selectedLine.quantity - selectedLine.returnedQuantity)
    : 99

  const requestGuestOtpAction = useCommerceAction(
    "orders.guest_otp_request",
    (input: { email: string; orderId: string }, act) =>
      commerce.client.requestGuestOrderOtp(input, { action: act }),
    {
      onSuccess: (challenge) => setGuestChallengeId(challenge.challengeId),
      onError,
    }
  )

  const verifyGuestOtpAction = useCommerceAction(
    "orders.guest_otp_verify",
    (input: { challengeId: string; code: string }, act) =>
      commerce.client.verifyGuestOrderOtp(input, { action: act }),
    {
      onSuccess: (res) => {
        setVerifiedGuestOrder(res.order)
        if (controlledLineId === undefined && res.order.items[0]) {
          setInternalLineId(res.order.items[0].lineId)
        }
      },
      onError,
    }
  )

  const action = useCommerceAction(
    "returns.create",
    (input: { orderId: string; lineId: string; quantity: number; reason: string }, action) =>
      commerce.client.submitReturn(input, { action }),
    { onSuccess, onError }
  )

  function submitGuestOtpRequest(event: FormEvent) {
    event.preventDefault()
    if (!orderId || !guestEmail.trim()) return
    void requestGuestOtpAction
      .execute({ email: guestEmail.trim(), orderId })
      .catch(() => undefined)
  }

  function submitGuestOtpVerify(event: FormEvent) {
    event.preventDefault()
    if (!guestChallengeId || !guestOtpCode.trim()) return
    void verifyGuestOtpAction
      .execute({ challengeId: guestChallengeId, code: guestOtpCode.trim() })
      .catch(() => undefined)
  }

  function submit(event: FormEvent) {
    event.preventDefault()
    if (!lineId || !reason.trim()) return
    void action
      .execute({ orderId, lineId, quantity, reason: reason.trim() })
      .catch(() => undefined)
  }

  const needsGuestOtp = allowGuestOtp && !effectiveOrder && availableLines.length === 0

  if (needsGuestOtp) {
    return (
      <div className={["es-form", "es-return-request", "es-return-guest-otp", className].filter(Boolean).join(" ")}>
        <form className="es-form" onSubmit={submitGuestOtpRequest}>
          <Field label="Order email">
            <Input
              type="email"
              value={guestEmail}
              onChange={(event) => setGuestEmail(event.target.value)}
              placeholder="you@example.com"
              required
            />
          </Field>
          <ErrorNotice
            error={requestGuestOtpAction.error}
            onRetry={() => void requestGuestOtpAction.retry().catch(() => undefined)}
          />
          <Button
            type="submit"
            className="es-button-secondary"
            disabled={requestGuestOtpAction.loading || !guestEmail.trim()}
          >
            {requestGuestOtpAction.loading ? "Sending code…" : "Send 6-digit verification code"}
          </Button>
        </form>

        {guestChallengeId ? (
          <form className="es-form" onSubmit={submitGuestOtpVerify}>
            <Field label="6-digit verification code">
              <Input
                value={guestOtpCode}
                onChange={(event) => setGuestOtpCode(event.target.value)}
                placeholder="123456"
                inputMode="numeric"
                required
              />
            </Field>
            <ErrorNotice
              error={verifyGuestOtpAction.error}
              onRetry={() => void verifyGuestOtpAction.retry().catch(() => undefined)}
            />
            <Button
              type="submit"
              className="es-button-primary"
              disabled={verifyGuestOtpAction.loading || !guestOtpCode.trim()}
            >
              {verifyGuestOtpAction.loading ? "Verifying…" : "Verify & load order"}
            </Button>
          </form>
        ) : null}
      </div>
    )
  }

  return (
    <form className={["es-form", "es-return-request", className].filter(Boolean).join(" ")} onSubmit={submit}>
      <Field label="Order line">
        {availableLines.length > 0 ? (
          <Select
            value={lineId}
            onChange={(event) => {
              if (controlledLineId === undefined) setInternalLineId(event.target.value)
              onLineIdChange?.(event.target.value)
            }}
            disabled={controlledLineId !== undefined && !onLineIdChange}
            required
          >
            {availableLines.map((line) => (
              <option key={line.lineId} value={line.lineId} disabled={line.quantity - line.returnedQuantity <= 0}>
                {line.title} — returnable {Math.max(0, line.quantity - line.returnedQuantity)}
              </option>
            ))}
          </Select>
        ) : (
          <Input
            value={lineId}
            onChange={(event) => {
              if (controlledLineId === undefined) setInternalLineId(event.target.value)
              onLineIdChange?.(event.target.value)
            }}
            placeholder="Order line ID"
            required
          />
        )}
      </Field>
      <Field label="Quantity to return">
        <Input
          type="number"
          min={1}
          max={maxQuantity}
          value={quantity}
          onChange={(event) => {
            const next = Number(event.target.value)
            if (controlledQuantity === undefined) setInternalQuantity(next)
            onQuantityChange?.(next)
          }}
          required
        />
      </Field>
      <Field label="Reason">
        <Textarea
          rows={4}
          value={reason}
          onChange={(event) => {
            if (controlledReason === undefined) setInternalReason(event.target.value)
            onReasonChange?.(event.target.value)
          }}
          placeholder="Tell us why this item is being returned"
          required
        />
      </Field>
      <ErrorNotice error={action.error} onRetry={() => void action.retry().catch(() => undefined)} />
      {action.data ? (
        <SuccessNotice>
          Return request {action.data.returnRequest.id} is {action.data.returnRequest.status}.
          {action.data.reusedExisting ? " An existing request was reused." : ""}
        </SuccessNotice>
      ) : null}
      <Button type="submit" className="es-button-primary" disabled={action.loading || !lineId || !reason.trim()}>
        {action.loading ? "Submitting…" : "Request return"}
      </Button>
    </form>
  )
}
