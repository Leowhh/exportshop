import { useEffect, useState, type FormEvent, type ReactNode } from "react"
import { useCommerce } from "../commerce.js"
import { useCommerceAction } from "../hooks/index.js"
import type { InquiryChannel } from "../types.js"
import { Button, ErrorNotice, Field, Input, Select, SuccessNotice } from "./ui.js"

export interface InquiryResult {
  id: string
  summaryText: string
  redirectUrl: string
  mergedExisting: boolean
}

export interface InquiryButtonProps {
  productHandle: string
  variantId: string
  channel?: InquiryChannel
  contact?: string
  defaultContact?: string
  onContactChange?: (contact: string) => void
  locale?: string
  pageUrl?: string
  autoRedirect?: boolean
  onInquiry?: (result: InquiryResult) => void
  onSuccess?: (result: InquiryResult) => void
  onError?: (error: unknown) => void
  children?: ReactNode
  className?: string
  disabled?: boolean
  showContactField?: boolean
}

const CHANNELS: InquiryChannel[] = ["email", "whatsapp", "wechat"]

function safeRedirect(url: string): string | null {
  try {
    const parsed = new URL(url, globalThis.location?.origin || "http://localhost")
    return ["https:", "http:", "mailto:"].includes(parsed.protocol) ? parsed.toString() : null
  } catch {
    return null
  }
}

export function InquiryButton({
  productHandle,
  variantId,
  channel: controlledChannel,
  contact: controlledContact,
  defaultContact = "",
  onContactChange,
  locale,
  pageUrl,
  autoRedirect = false,
  onInquiry,
  onSuccess,
  onError,
  children = "Request a quote",
  className,
  disabled,
  showContactField = true,
}: InquiryButtonProps) {
  const commerce = useCommerce()
  const [internalContact, setInternalContact] = useState(defaultContact)
  const [internalChannel, setInternalChannel] = useState<InquiryChannel>(
    controlledChannel ?? "email"
  )
  const contact = controlledContact ?? internalContact
  const channel = controlledChannel ?? internalChannel
  const inquiry = useCommerceAction(
    "inquiry.submit",
    (input: {
      productHandle: string
      variantId: string
      channel: InquiryChannel
      contact: string
      locale?: string
      pageUrl?: string
    }, action) => commerce.client.submitInquiry(input, { action }),
    {
      onSuccess: (result) => {
        onInquiry?.(result)
        onSuccess?.(result)
        if (autoRedirect) {
          const destination = safeRedirect(result.redirectUrl)
          if (destination && typeof globalThis.location?.assign === "function") {
            globalThis.location.assign(destination)
          }
        }
      },
      onError,
    }
  )

  useEffect(() => {
    if (controlledChannel) setInternalChannel(controlledChannel)
  }, [controlledChannel])

  function updateContact(next: string) {
    if (controlledContact === undefined) setInternalContact(next)
    onContactChange?.(next)
  }

  function submit(event?: FormEvent) {
    event?.preventDefault()
    if (!contact.trim() || disabled || inquiry.loading) return
    void inquiry
      .execute({
        productHandle,
        variantId,
        channel,
        contact: contact.trim(),
        ...(locale ?? commerce.locale ? { locale: locale ?? commerce.locale } : {}),
        ...(pageUrl ?? globalThis.location?.href ? { pageUrl: pageUrl ?? globalThis.location.href } : {}),
      })
      .catch(() => undefined)
  }

  const redirect = inquiry.data?.redirectUrl ? safeRedirect(inquiry.data.redirectUrl) : null

  return (
    <div className={["es-inquiry", className].filter(Boolean).join(" ")}>
      {showContactField ? (
        <form className="es-form" onSubmit={submit}>
          <div className="es-form-row">
            <Field label="Contact">
              <Input
                name="contact"
                autoComplete="email"
                required
                value={contact}
                onChange={(event) => updateContact(event.target.value)}
                placeholder="Email, WhatsApp or WeChat ID"
              />
            </Field>
            {controlledChannel === undefined ? (
              <Field label="Channel">
                <Select
                  name="channel"
                  value={channel}
                  onChange={(event) => setInternalChannel(event.target.value as InquiryChannel)}
                >
                  {CHANNELS.map((item) => (
                    <option key={item} value={item}>
                      {item === "email" ? "Email" : item === "whatsapp" ? "WhatsApp" : "WeChat"}
                    </option>
                  ))}
                </Select>
              </Field>
            ) : null}
          </div>
          <Button
            type="submit"
            className="es-button-primary"
            disabled={disabled || inquiry.loading || !contact.trim()}
          >
            {inquiry.loading ? "Submitting…" : children}
          </Button>
        </form>
      ) : (
        <Button
          className={["es-button-primary", className].filter(Boolean).join(" ")}
          disabled={disabled || inquiry.loading || !contact.trim()}
          onClick={() => submit()}
        >
          {inquiry.loading ? "Submitting…" : children}
        </Button>
      )}
      <ErrorNotice error={inquiry.error} onRetry={() => void inquiry.retry().catch(() => undefined)} />
      {inquiry.data ? (
        <SuccessNotice>
          <span>{inquiry.data.summaryText || "Your inquiry has been received."}</span>
          {redirect ? (
            <a className="es-link" href={redirect} rel="noreferrer">
              Continue to {channel}
            </a>
          ) : null}
        </SuccessNotice>
      ) : null}
    </div>
  )
}
