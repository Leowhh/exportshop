"use client"

import { useEffect } from "react"

export default function DemoErrorBoundary({
  error,
  reset,
}: {
  error: Error & { digest?: string }
  reset: () => void
}) {
  useEffect(() => {
    // Next.js surfaces this in its own diagnostics; do not display secrets or
    // request bodies here.
    console.error("demo-storefront route error", error.digest ?? error.name)
  }, [error])

  return (
    <div className="page-container">
      <div className="empty-state-large" role="alert">
        <span className="eyebrow">Unexpected route error</span>
        <h1>The demo could not render this page.</h1>
        <p>Your signed-cookie bag is handled by the BFF and was not intentionally cleared.</p>
        <button type="button" className="button-link button-primary" onClick={reset}>Try again</button>
      </div>
    </div>
  )
}
