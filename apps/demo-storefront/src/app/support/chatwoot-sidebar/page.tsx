"use client"

import { Suspense, useCallback, useEffect, useState, type FormEvent } from "react"
import { useSearchParams } from "next/navigation"
import {
  ChatwootOrderSidebar,
  type ChatwootSidebarOrder,
} from "@exportshop/storefront-kit"
import { useDemoCopy } from "../../../components/use-demo-copy"

interface SidebarApiResponse {
  customerEmail: string
  readOnly: true
  orderCount: number
  orders: ChatwootSidebarOrder[]
}

function ChatwootSidebarInner() {
  const searchParams = useSearchParams()
  const { locale } = useDemoCopy()
  const isZh = locale === "zh"

  const initialEmail =
    searchParams.get("email")?.trim() || "elena.vance@studio-ny.example"
  const [emailInput, setEmailInput] = useState(initialEmail)
  const [activeEmail, setActiveEmail] = useState(initialEmail)
  const [orders, setOrders] = useState<ChatwootSidebarOrder[]>([])
  const [loading, setLoading] = useState(false)
  const [chatwootContextDetected, setChatwootContextDetected] = useState(false)

  const loadOrders = useCallback(async (email: string) => {
    if (!email.trim()) return
    setLoading(true)
    try {
      const res = await fetch(
        `/api/support/chatwoot-orders?email=${encodeURIComponent(email.trim())}`,
        { credentials: "same-origin" }
      )
      if (res.ok) {
        const json = (await res.json()) as SidebarApiResponse
        setOrders(json.orders)
        setActiveEmail(json.customerEmail)
      }
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    void loadOrders(initialEmail)
  }, [initialEmail, loadOrders])

  // Listen to official Chatwoot Dashboard App postMessage `appContext` events
  useEffect(() => {
    function handleMessage(event: MessageEvent) {
      try {
        const data =
          typeof event.data === "string" ? JSON.parse(event.data) : event.data
        if (data?.event === "appContext") {
          const contactEmail = data?.data?.contact?.email
          if (typeof contactEmail === "string" && contactEmail.trim()) {
            setChatwootContextDetected(true)
            setEmailInput(contactEmail.trim())
            void loadOrders(contactEmail.trim())
          }
        }
      } catch {
        // ignore non-JSON messages
      }
    }
    window.addEventListener("message", handleMessage)
    // Request current conversation context from parent Chatwoot window
    window.parent?.postMessage("chatwoot-dashboard-app:fetch-info", "*")
    return () => window.removeEventListener("message", handleMessage)
  }, [loadOrders])

  function handleSearch(event: FormEvent) {
    event.preventDefault()
    void loadOrders(emailInput)
  }

  return (
    <div className="page-container" style={{ maxWidth: "640px", paddingTop: "32px" }}>
      <div style={{ marginBottom: "20px" }}>
        <span className="eyebrow">
          Chatwoot Dashboard App ·{" "}
          {chatwootContextDetected
            ? isZh
              ? "已连接会话上下文"
              : "Live Conversation Linked"
            : isZh
              ? "独立预览 / 可嵌入 iframe"
              : "Standalone Preview / iframe Ready"}
        </span>
        <h1 style={{ margin: "6px 0", fontSize: "22px" }}>
          {isZh ? "Chatwoot 客服侧边栏 · 实时订单查询" : "Chatwoot Agent Sidebar · Live Orders"}
        </h1>
        <p className="muted" style={{ fontSize: "13px", margin: 0 }}>
          {isZh
            ? "在 Chatwoot 后台 Settings → Integrations → Dashboard Apps 中填入本页 URL，客服聊天时自动识别买家邮箱并展示只读订单与物流轨迹。"
            : "Configure this URL in Chatwoot Settings → Integrations → Dashboard Apps to automatically display customer orders and shipment tracking beside every conversation."}
        </p>
      </div>

      <form
        onSubmit={handleSearch}
        style={{ display: "flex", gap: "8px", marginBottom: "16px" }}
      >
        <input
          type="email"
          value={emailInput}
          onChange={(e) => setEmailInput(e.target.value)}
          placeholder="elena.vance@studio-ny.example"
          style={{
            flex: 1,
            padding: "9px 12px",
            borderRadius: "6px",
            border: "1px solid var(--host-line)",
            background: "var(--host-surface-strong)",
            color: "var(--host-text)",
          }}
        />
        <button
          type="submit"
          disabled={loading}
          style={{
            padding: "9px 16px",
            borderRadius: "6px",
            border: "none",
            background: "var(--host-accent)",
            color: "var(--host-accent-contrast)",
            fontWeight: 600,
            cursor: "pointer",
          }}
        >
          {loading ? (isZh ? "查询中…" : "Loading…") : isZh ? "查单" : "Lookup"}
        </button>
      </form>

      <ChatwootOrderSidebar
        customerEmail={activeEmail}
        orders={orders}
        locale={locale}
      />
    </div>
  )
}

export default function ChatwootSidebarPage() {
  return (
    <Suspense fallback={<div className="page-container">Loading…</div>}>
      <ChatwootSidebarInner />
    </Suspense>
  )
}
