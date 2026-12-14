import { useEffect } from "react"

export interface ChatwootWidgetProps {
  baseUrl: string
  websiteToken: string
  locale?: string
  user?: {
    identifier: string
    identifierHash?: string
    email: string
    name?: string
  }
}

declare global {
  interface Window {
    chatwootSDK?: {
      run: (config: { websiteToken: string; baseUrl: string }) => void
    }
    $chatwoot?: {
      setUser?: (
        identifier: string,
        user: { email: string; name?: string; identifier_hash?: string }
      ) => void
      setLocale?: (locale: string) => void
    }
  }
}

/**
 * T-502: Lightweight Chatwoot Web Widget loader with verified customer identity sync.
 */
export function ChatwootWidget({
  baseUrl,
  websiteToken,
  locale = "en",
  user,
}: ChatwootWidgetProps) {
  useEffect(() => {
    if (typeof document === "undefined" || !baseUrl || !websiteToken) return
    const normalizedBase = baseUrl.replace(/\/+$/, "")
    const scriptId = "es-chatwoot-sdk"
    let script = document.getElementById(scriptId) as HTMLScriptElement | null

    const initSdk = () => {
      window.chatwootSDK?.run({
        websiteToken,
        baseUrl: normalizedBase,
      })
      window.$chatwoot?.setLocale?.(locale.startsWith("zh") ? "zh_CN" : "en")
      if (user) {
        window.$chatwoot?.setUser?.(user.identifier, {
          email: user.email,
          ...(user.name ? { name: user.name } : {}),
          ...(user.identifierHash
            ? { identifier_hash: user.identifierHash }
            : {}),
        })
      }
    }

    if (!script) {
      script = document.createElement("script")
      script.id = scriptId
      script.src = `${normalizedBase}/packs/js/sdk.js`
      script.async = true
      script.defer = true
      script.onload = initSdk
      document.body.appendChild(script)
    } else {
      initSdk()
    }
  }, [baseUrl, websiteToken, locale, user])

  return null
}

export interface ChatwootSidebarOrder {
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
}

export interface ChatwootOrderSidebarProps {
  customerEmail: string
  orders: ChatwootSidebarOrder[]
  locale?: string
  className?: string
}

/**
 * T-502: Read-only order & tracking sidebar panel for Chatwoot Dashboard App.
 */
export function ChatwootOrderSidebar({
  customerEmail,
  orders,
  locale = "en",
  className,
}: ChatwootOrderSidebarProps) {
  const isZh = locale.toLowerCase().startsWith("zh")
  return (
    <section
      className={["es-commerce", "es-panel", "es-chatwoot-sidebar", className]
        .filter(Boolean)
        .join(" ")}
    >
      <div className="es-stack">
        <strong>
          {isZh ? "买家历史订单与物流（只读）" : "Customer Orders & Tracking (Read-Only)"}
        </strong>
        <span className="es-muted">{customerEmail}</span>
        {orders.length === 0 ? (
          <p className="es-muted">
            {isZh ? "该邮箱暂无关联订单。" : "No orders found for this customer."}
          </p>
        ) : (
          <div className="es-stack">
            {orders.map((order) => (
              <article key={order.orderId} className="es-card">
                <div className="es-row">
                  <strong>{order.displayId}</strong>
                  <span>{order.status}</span>
                </div>
                <div className="es-muted">
                  {order.total} {order.currency} · {order.createdAt.slice(0, 10)}
                </div>
                {order.trackingSummary.map((trk) => (
                  <div key={trk.packageId} className="es-muted">
                    {trk.carrier}: {trk.trackingNumber ?? (isZh ? "待揽收" : "Pending")} ({trk.status})
                  </div>
                ))}
              </article>
            ))}
          </div>
        )}
      </div>
    </section>
  )
}
