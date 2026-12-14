import { useEffect, useState } from "react"
import { Button } from "./ui.js"

export interface CookieConsentChoice {
  necessary: true
  analytics: boolean
  marketing: boolean
  recordedAt: string
}

export interface CookieConsentBannerProps {
  locale?: string
  storageKey?: string
  defaultAnalytics?: boolean
  defaultMarketing?: boolean
  onSave?: (choice: CookieConsentChoice) => void
  className?: string
}

/**
 * T-503: Zero-CSS-pollution Cookie Consent component compatible with
 * orestbida/cookieconsent preference categories (necessary / analytics / marketing).
 * Uses only `.es-*` classes and `--es-*` variables inside `@layer exportshop`.
 */
export function CookieConsentBanner({
  locale = "en",
  storageKey = "exportshop.cookie_consent.v1",
  defaultAnalytics = false,
  defaultMarketing = false,
  onSave,
  className,
}: CookieConsentBannerProps) {
  const isZh = locale.toLowerCase().startsWith("zh")
  const [visible, setVisible] = useState(false)
  const [expanded, setExpanded] = useState(false)
  const [analytics, setAnalytics] = useState(defaultAnalytics)
  const [marketing, setMarketing] = useState(defaultMarketing)

  useEffect(() => {
    try {
      const saved = window.localStorage.getItem(storageKey)
      if (!saved) {
        setVisible(true)
      }
    } catch {
      setVisible(true)
    }
  }, [storageKey])

  function commit(nextAnalytics: boolean, nextMarketing: boolean) {
    const choice: CookieConsentChoice = {
      necessary: true,
      analytics: nextAnalytics,
      marketing: nextMarketing,
      recordedAt: new Date().toISOString(),
    }
    try {
      window.localStorage.setItem(storageKey, JSON.stringify(choice))
    } catch {
      // ignore storage failure
    }
    setVisible(false)
    onSave?.(choice)
  }

  if (!visible) return null

  return (
    <aside
      role="dialog"
      aria-label={isZh ? "Cookie 隐私偏好设置" : "Cookie preferences"}
      className={["es-commerce", "es-panel", "es-cookie-consent", className]
        .filter(Boolean)
        .join(" ")}
    >
      <div className="es-stack">
        <strong>
          {isZh ? "我们尊重您的隐私偏好" : "We respect your privacy preferences"}
        </strong>
        <p className="es-muted">
          {isZh
            ? "我们使用必要 Cookie 以保障购物袋与结账安全；分析与营销 Cookie 默认关闭，仅在您明确同意后启用。"
            : "We use strictly necessary cookies for cart and checkout security. Analytics and marketing cookies remain off unless you opt in."}
        </p>

        {expanded ? (
          <div className="es-stack">
            <label className="es-checkbox">
              <input type="checkbox" checked disabled />
              <span>
                {isZh ? "必要 Cookie（始终启用）" : "Strictly necessary (always active)"}
              </span>
            </label>
            <label className="es-checkbox">
              <input
                type="checkbox"
                checked={analytics}
                onChange={(e) => setAnalytics(e.target.checked)}
              />
              <span>{isZh ? "站点分析（Analytics）" : "Analytics"}</span>
            </label>
            <label className="es-checkbox">
              <input
                type="checkbox"
                checked={marketing}
                onChange={(e) => setMarketing(e.target.checked)}
              />
              <span>{isZh ? "营销偏好（Marketing）" : "Marketing"}</span>
            </label>
          </div>
        ) : null}

        <div className="es-row">
          <Button
            type="button"
            className="es-button-primary"
            onClick={() => commit(true, true)}
          >
            {isZh ? "全部接受" : "Accept all"}
          </Button>
          <Button
            type="button"
            className="es-button-secondary"
            onClick={() => commit(false, false)}
          >
            {isZh ? "仅必要 Cookie" : "Necessary only"}
          </Button>
          {expanded ? (
            <Button
              type="button"
              className="es-button-secondary"
              onClick={() => commit(analytics, marketing)}
            >
              {isZh ? "保存当前偏好" : "Save preferences"}
            </Button>
          ) : (
            <Button
              type="button"
              className="es-button-secondary"
              onClick={() => setExpanded(true)}
            >
              {isZh ? "自定义设置" : "Customize"}
            </Button>
          )}
        </div>
      </div>
    </aside>
  )
}
