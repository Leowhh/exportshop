"use client"

import Link from "next/link"
import { useEffect, useState, type FormEvent } from "react"
import { ChatwootWidget, useCommerce } from "@exportshop/storefront-kit"
import { useDemoCopy } from "./use-demo-copy"

interface ChatwootConfigResponse {
  mode: "chatwoot" | "local_preview"
  baseUrl: string
  websiteToken: string | null
  hmacEnabled: boolean
  identifierHash?: string
}

interface LocalMessage {
  id: string
  sender: "agent" | "buyer"
  text: string
  time: string
}

export function StorefrontChatwoot() {
  const commerce = useCommerce()
  const { locale } = useDemoCopy()
  const isZh = locale === "zh"

  const [config, setConfig] = useState<ChatwootConfigResponse | null>(null)
  const [open, setOpen] = useState(false)
  const [draft, setDraft] = useState("")
  const [messages, setMessages] = useState<LocalMessage[]>([
    {
      id: "welcome",
      sender: "agent",
      text: isZh
        ? "您好！这里是 ExportShop × Chatwoot 客服通道。请问有什么可以帮您？（例如查询物流轨迹、定制尺寸或售后退货）"
        : "Hello! Welcome to ExportShop × Chatwoot live support. How can we help with sizing, shipping, or returns?",
      time: "Now",
    },
  ])

  const customer = commerce.customer

  useEffect(() => {
    let active = true
    const query = customer?.id
      ? `?identifier=${encodeURIComponent(customer.id)}`
      : ""
    fetch(`/api/support/chatwoot-config${query}`, { credentials: "same-origin" })
      .then((res) => (res.ok ? (res.json() as Promise<ChatwootConfigResponse>) : null))
      .then((json) => {
        if (active && json) setConfig(json)
      })
      .catch(() => undefined)
    return () => {
      active = false
    }
  }, [customer?.id])

  // Mode 1: Real Chatwoot server configured via CHATWOOT_BASE_URL + CHATWOOT_WEBSITE_TOKEN
  if (config?.mode === "chatwoot" && config.websiteToken) {
    return (
      <ChatwootWidget
        baseUrl={config.baseUrl}
        websiteToken={config.websiteToken}
        locale={locale}
        {...(customer
          ? {
              user: {
                identifier: customer.id,
                email: customer.email,
                ...(config.identifierHash
                  ? { identifierHash: config.identifierHash }
                  : {}),
              },
            }
          : {})}
      />
    )
  }

  function sendMessage(event: FormEvent) {
    event.preventDefault()
    const text = draft.trim()
    if (!text) return
    const nowTime = new Date().toLocaleTimeString([], {
      hour: "2-digit",
      minute: "2-digit",
    })
    setMessages((prev) => [
      ...prev,
      { id: `b_${Date.now()}`, sender: "buyer", text, time: nowTime },
      {
        id: `a_${Date.now() + 1}`,
        sender: "agent",
        text: isZh
          ? "已收到您的消息！当前为本地 Chatwoot 预览模式；执行 `docker compose --profile chatwoot up -d` 并配置 `CHATWOOT_WEBSITE_TOKEN` 后，消息将直连真实 Chatwoot 客服工作台。"
          : "Message received! Running in local preview mode; start `docker compose --profile chatwoot up -d` and set `CHATWOOT_WEBSITE_TOKEN` to route directly to live Chatwoot agents.",
        time: nowTime,
      },
    ])
    setDraft("")
  }

  return (
    <div
      style={{
        position: "fixed",
        right: "20px",
        bottom: "20px",
        zIndex: 90,
        display: "flex",
        flexDirection: "column",
        alignItems: "flex-end",
        gap: "12px",
      }}
    >
      {open && (
        <section
          aria-label={isZh ? "Chatwoot 在线客服窗口" : "Chatwoot live chat"}
          style={{
            width: "min(360px, calc(100vw - 32px))",
            background: "var(--host-surface-strong, #ffffff)",
            color: "var(--host-text, #191916)",
            border: "1px solid var(--host-line, #d8d2c6)",
            borderRadius: "12px",
            boxShadow: "var(--host-shadow, 0 20px 50px rgba(0,0,0,0.16))",
            overflow: "hidden",
            display: "flex",
            flexDirection: "column",
          }}
        >
          <div
            style={{
              background: "var(--host-accent, #191916)",
              color: "var(--host-accent-contrast, #ffffff)",
              padding: "14px 16px",
              display: "flex",
              justifyContent: "space-between",
              alignItems: "center",
            }}
          >
            <div>
              <div style={{ fontWeight: 600, fontSize: "14px" }}>
                {isZh ? "在线客服 · Chatwoot" : "Live Support · Chatwoot"}
              </div>
              <div style={{ fontSize: "11px", opacity: 0.8 }}>
                {customer?.email
                  ? customer.email
                  : isZh
                    ? "本地预览模式（支持订单侧边栏联调）"
                    : "Local preview (sidebar order lookup ready)"}
              </div>
            </div>
            <button
              type="button"
              onClick={() => setOpen(false)}
              aria-label={isZh ? "关闭客服窗口" : "Close support chat"}
              style={{
                background: "transparent",
                border: "none",
                color: "inherit",
                fontSize: "18px",
                cursor: "pointer",
                padding: "2px 6px",
              }}
            >
              ×
            </button>
          </div>

          <div
            style={{
              padding: "14px",
              maxHeight: "280px",
              overflowY: "auto",
              display: "flex",
              flexDirection: "column",
              gap: "10px",
              background: "var(--host-surface, #fbfaf6)",
            }}
          >
            {messages.map((m) => (
              <div
                key={m.id}
                style={{
                  alignSelf: m.sender === "buyer" ? "flex-end" : "flex-start",
                  maxWidth: "85%",
                  padding: "9px 12px",
                  borderRadius: "10px",
                  fontSize: "13px",
                  lineHeight: 1.5,
                  background:
                    m.sender === "buyer"
                      ? "var(--host-accent, #191916)"
                      : "var(--host-surface-strong, #ffffff)",
                  color:
                    m.sender === "buyer"
                      ? "var(--host-accent-contrast, #ffffff)"
                      : "var(--host-text, #191916)",
                  border:
                    m.sender === "buyer"
                      ? "none"
                      : "1px solid var(--host-line, #d8d2c6)",
                }}
              >
                <div>{m.text}</div>
                <div style={{ fontSize: "10px", opacity: 0.65, marginTop: "4px" }}>
                  {m.time}
                </div>
              </div>
            ))}
          </div>

          <div
            style={{
              padding: "8px 14px",
              borderTop: "1px solid var(--host-line, #d8d2c6)",
              background: "var(--host-surface, #fbfaf6)",
              fontSize: "11px",
              display: "flex",
              justifyContent: "space-between",
              alignItems: "center",
            }}
          >
            <span style={{ color: "var(--host-muted, #6f6a61)" }}>
              {isZh ? "客服侧边栏查单面板：" : "Agent sidebar app:"}
            </span>
            <Link
              href={`/support/chatwoot-sidebar?email=${encodeURIComponent(customer?.email ?? "elena.vance@studio-ny.example")}`}
              style={{ textDecoration: "underline", fontWeight: 600 }}
            >
              {isZh ? "打开侧边栏预览 →" : "Open sidebar →"}
            </Link>
          </div>

          <form
            onSubmit={sendMessage}
            style={{
              display: "flex",
              gap: "8px",
              padding: "10px 12px",
              borderTop: "1px solid var(--host-line, #d8d2c6)",
              background: "var(--host-surface-strong, #ffffff)",
            }}
          >
            <input
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              placeholder={isZh ? "输入咨询内容…" : "Type your message…"}
              style={{
                flex: 1,
                border: "1px solid var(--host-line, #d8d2c6)",
                borderRadius: "8px",
                padding: "8px 10px",
                fontSize: "13px",
                background: "var(--host-surface, #fbfaf6)",
                color: "var(--host-text, #191916)",
              }}
            />
            <button
              type="submit"
              style={{
                background: "var(--host-accent, #191916)",
                color: "var(--host-accent-contrast, #ffffff)",
                border: "none",
                borderRadius: "8px",
                padding: "8px 14px",
                fontSize: "13px",
                fontWeight: 600,
                cursor: "pointer",
              }}
            >
              {isZh ? "发送" : "Send"}
            </button>
          </form>
        </section>
      )}

      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
        style={{
          background: "var(--host-accent, #191916)",
          color: "var(--host-accent-contrast, #ffffff)",
          border: "1px solid var(--host-line, #d8d2c6)",
          borderRadius: "999px",
          padding: "11px 18px",
          fontSize: "13px",
          fontWeight: 600,
          boxShadow: "0 10px 28px rgba(0,0,0,0.18)",
          cursor: "pointer",
          display: "inline-flex",
          alignItems: "center",
          gap: "8px",
        }}
      >
        <span aria-hidden="true">💬</span>
        <span>{isZh ? "在线客服" : "Live Support"}</span>
      </button>
    </div>
  )
}
