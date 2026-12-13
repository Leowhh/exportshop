import {
  forwardRef,
  type ButtonHTMLAttributes,
  type InputHTMLAttributes,
  type ReactNode,
  type SelectHTMLAttributes,
  type TextareaHTMLAttributes,
} from "react"
import type { CommerceApiError } from "../errors.js"
import { cx, formatMoney } from "../format.js"

export const Button = forwardRef<HTMLButtonElement, ButtonHTMLAttributes<HTMLButtonElement>>(
  function Button({ className, type = "button", ...props }, ref) {
    return <button ref={ref} type={type} className={cx("es-button", className)} {...props} />
  }
)

export function Panel({
  children,
  className,
  as: Tag = "section",
}: {
  children: ReactNode
  className?: string
  as?: "section" | "div" | "article" | "aside"
}) {
  return <Tag className={cx("es-panel", className)}>{children}</Tag>
}

export function Heading({
  children,
  level = 2,
  className,
}: {
  children: ReactNode
  level?: 1 | 2 | 3 | 4
  className?: string
}) {
  const Tag = `h${level}` as "h2"
  return <Tag className={cx("es-heading", `es-heading-${level}`, className)}>{children}</Tag>
}

export function Text({
  children,
  tone,
  className,
}: {
  children: ReactNode
  tone?: "muted" | "danger" | "success"
  className?: string
}) {
  return (
    <span className={cx("es-text", tone && `es-text-${tone}`, className)}>{children}</span>
  )
}

export function Price({
  amount,
  currencyCode,
  className,
}: {
  amount: number | null | undefined
  currencyCode?: string | null
  className?: string
}) {
  return (
    <span className={cx("es-price", className)}>
      {formatMoney(amount, currencyCode)}
    </span>
  )
}

export function ErrorNotice({
  error,
  onRetry,
  retryLabel = "Try again with the same request",
  className,
}: {
  error: unknown
  onRetry?: () => void
  retryLabel?: string
  className?: string
}) {
  if (!error) return null
  const commerceError = error as Partial<CommerceApiError>
  return (
    <div className={cx("es-notice", "es-notice-error", className)} role="alert">
      <span>{commerceError.message || "Commerce request failed."}</span>
      {commerceError.code ? <code className="es-error-code">{commerceError.code}</code> : null}
      {onRetry ? (
        <Button className="es-button-small" onClick={onRetry}>
          {retryLabel}
        </Button>
      ) : null}
    </div>
  )
}

export function SuccessNotice({
  children,
  className,
}: {
  children: ReactNode
  className?: string
}) {
  return (
    <div className={cx("es-notice", "es-notice-success", className)} role="status">
      {children}
    </div>
  )
}

export function LoadingNotice({ children = "Loading…" }: { children?: ReactNode }) {
  return (
    <div className="es-loading" role="status" aria-live="polite">
      <span className="es-spinner" aria-hidden="true" />
      <span>{children}</span>
    </div>
  )
}

export function Field({
  label,
  children,
  className,
  hint,
}: {
  label: string
  children: ReactNode
  className?: string
  hint?: string
}) {
  return (
    <label className={cx("es-field", className)}>
      <span className="es-label">{label}</span>
      {children}
      {hint ? <span className="es-hint">{hint}</span> : null}
    </label>
  )
}

export function Input({ className, ...props }: InputHTMLAttributes<HTMLInputElement>) {
  return <input className={cx("es-input", className)} {...props} />
}

export function Select({ className, ...props }: SelectHTMLAttributes<HTMLSelectElement>) {
  return <select className={cx("es-select", className)} {...props} />
}

export function Textarea({ className, ...props }: TextareaHTMLAttributes<HTMLTextAreaElement>) {
  return <textarea className={cx("es-textarea", className)} {...props} />
}

export function Checkbox({
  label,
  className,
  ...props
}: InputHTMLAttributes<HTMLInputElement> & { label: ReactNode }) {
  return (
    <label className={cx("es-checkbox-field", className)}>
      <input className="es-checkbox" type="checkbox" {...props} />
      <span>{label}</span>
    </label>
  )
}

export function QuantityControl({
  value,
  onChange,
  min = 1,
  max = 99,
  disabled,
  label,
  size = "default",
}: {
  value: number
  onChange: (quantity: number) => void
  min?: number
  max?: number
  disabled?: boolean
  label: string
  size?: "default" | "small"
}) {
  return (
    <div className={cx("es-quantity", size === "small" && "es-quantity-small")}>
      <Button
        className="es-quantity-button"
        aria-label={`Decrease quantity for ${label}`}
        disabled={disabled || value <= min}
        onClick={() => onChange(Math.max(min, value - 1))}
      >
        −
      </Button>
      <Input
        className="es-quantity-input"
        type="number"
        inputMode="numeric"
        min={min}
        max={max}
        value={value}
        disabled={disabled}
        aria-label={`Quantity for ${label}`}
        onChange={(event) => {
          const next = Number(event.target.value)
          if (Number.isInteger(next) && next >= min && next <= max) onChange(next)
        }}
      />
      <Button
        className="es-quantity-button"
        aria-label={`Increase quantity for ${label}`}
        disabled={disabled || value >= max}
        onClick={() => onChange(Math.min(max, value + 1))}
      >
        +
      </Button>
    </div>
  )
}
