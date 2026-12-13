import { useState, type FormEvent } from "react"
import { useCommerce } from "../commerce.js"
import { useCommerceAction } from "../hooks/index.js"
import { Button, ErrorNotice, Field, Input, SuccessNotice } from "./ui.js"

export interface WaitlistResult {
  id: string
  alreadyRegistered: boolean
}

export interface WaitlistFormProps {
  productHandle: string
  variantId: string
  email?: string
  defaultEmail?: string
  onEmailChange?: (email: string) => void
  locale?: string
  onSuccess?: (result: WaitlistResult) => void
  onError?: (error: unknown) => void
  className?: string
  submitLabel?: string
}

export function WaitlistForm({
  productHandle,
  variantId,
  email: controlledEmail,
  defaultEmail = "",
  onEmailChange,
  locale,
  onSuccess,
  onError,
  className,
  submitLabel = "Notify me when available",
}: WaitlistFormProps) {
  const commerce = useCommerce()
  const [internalEmail, setInternalEmail] = useState(defaultEmail)
  const email = controlledEmail ?? internalEmail
  const waitlist = useCommerceAction(
    "waitlist.register",
    (input: { productHandle: string; variantId: string; email: string; locale?: string }, action) =>
      commerce.client.submitWaitlist(input, { action }),
    { onSuccess, onError }
  )

  function updateEmail(next: string) {
    if (controlledEmail === undefined) setInternalEmail(next)
    onEmailChange?.(next)
  }

  function submit(event: FormEvent) {
    event.preventDefault()
    if (!email.trim() || waitlist.loading) return
    void waitlist
      .execute({
        productHandle,
        variantId,
        email: email.trim(),
        ...((locale ?? commerce.locale) ? { locale: locale ?? commerce.locale } : {}),
      })
      .catch(() => undefined)
  }

  return (
    <form className={["es-form", "es-waitlist", className].filter(Boolean).join(" ")} onSubmit={submit}>
      <Field label="Email for restock notification">
        <Input
          name="email"
          type="email"
          autoComplete="email"
          required
          value={email}
          onChange={(event) => updateEmail(event.target.value)}
          placeholder="you@example.com"
        />
      </Field>
      <Button type="submit" className="es-button-primary" disabled={waitlist.loading || !email.trim()}>
        {waitlist.loading ? "Registering…" : submitLabel}
      </Button>
      <ErrorNotice error={waitlist.error} onRetry={() => void waitlist.retry().catch(() => undefined)} />
      {waitlist.data ? (
        <SuccessNotice>
          {waitlist.data.alreadyRegistered
            ? "This email is already registered for this variant."
            : "You are on the restock notification list."}
        </SuccessNotice>
      ) : null}
    </form>
  )
}
