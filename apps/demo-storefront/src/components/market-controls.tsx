"use client"

import { useState } from "react"
import { useCommerce } from "@exportshop/storefront-kit"
import { DEMO_MARKET_DEFINITIONS, type DemoMarketId } from "../lib/markets"
import { useDemoCopy } from "./use-demo-copy"

export function MarketControls() {
  const commerce = useCommerce()
  const { t, locale } = useDemoCopy()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const currentMarket = commerce.market?.id === "eu" ? "eu" : "us"

  async function switchMarket(nextId: DemoMarketId) {
    if (nextId === currentMarket || busy) return
    setBusy(true)
    setError(null)
    try {
      const response = await commerce.execute(
        "market.switch",
        { marketId: nextId, locale },
        (action) => commerce.client.switchMarket({ marketId: nextId, locale }, { action })
      )
      commerce.setMarket(
        {
          id: response.market.id,
          name: response.market.name,
          currencyCode: response.market.currencyCode,
          countries: response.market.countries,
          taxInclusive: response.market.taxInclusive,
        },
        response.locale
      )

      if (nextId !== currentMarket) {
        const input = { marketId: nextId, locale: response.locale, reset: true }
        const next = await commerce.execute("cart.create", input, (action) =>
          commerce.client.createCart(input, { action })
        )
        commerce.setCart(next.cart)
      } else {
        await commerce.refreshCart({ silent: true }).catch(() => null)
      }
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Market switch failed")
    } finally {
      setBusy(false)
    }
  }

  async function switchLocale(nextLocale: "en" | "zh") {
    if (nextLocale === locale || busy) return
    setBusy(true)
    setError(null)
    try {
      const marketId = currentMarket
      const response = await commerce.execute(
        "market.switch",
        { marketId, locale: nextLocale },
        (action) => commerce.client.switchMarket({ marketId, locale: nextLocale }, { action })
      )
      commerce.setMarket(commerce.market, response.locale)
      if (typeof document !== "undefined") {
        document.documentElement.lang = nextLocale === "zh" ? "zh-CN" : "en"
      }
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Language switch failed")
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="market-controls" data-busy={busy}>
      <div className="control-group" aria-label={t("market")}>
        <span className="control-label">{t("market")}</span>
        <div className="segmented-control">
          {(Object.keys(DEMO_MARKET_DEFINITIONS) as DemoMarketId[]).map((id) => {
            return (
              <button
                key={id}
                type="button"
                className="segment-button"
                aria-pressed={currentMarket === id}
                disabled={busy}
                onClick={() => void switchMarket(id)}
              >
                {id === "us" ? t("marketUs") : t("marketEu")}
              </button>
            )
          })}
        </div>
      </div>
      <div className="control-group">
        <span className="control-label">{t("language")}</span>
        <div className="segmented-control">
          <button
            type="button"
            className="segment-button"
            aria-pressed={locale === "en"}
            disabled={busy}
            onClick={() => void switchLocale("en")}
          >
            EN
          </button>
          <button
            type="button"
            className="segment-button"
            aria-pressed={locale === "zh"}
            disabled={busy}
            onClick={() => void switchLocale("zh")}
          >
            中文
          </button>
        </div>
      </div>
      {error ? <span className="control-error" role="alert">{error}</span> : null}
    </div>
  )
}
