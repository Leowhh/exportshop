// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen } from "@testing-library/react"
import { afterEach, beforeEach, describe, expect, it } from "vitest"
import { useCommerce, type CartDTO } from "@exportshop/storefront-kit"
import { DemoProviders } from "./demo-providers"
import { ThemeSwitcher } from "./theme-switcher"
import { DEMO_THEMES, THEME_STORAGE_KEY } from "../lib/themes"

beforeEach(() => {
  window.localStorage.clear()
  document.documentElement.dataset.theme = "minimal"
})

afterEach(() => {
  cleanup()
  window.localStorage.clear()
})

describe("DemoProviders theme switching", () => {
  it("updates live without replacing the Commerce client or losing cart state", () => {
    let nextClientId = 0

    function Probe() {
      const commerce = useCommerce()
      const client = commerce.client as unknown as { __probeId?: number }
      if (!client.__probeId) client.__probeId = ++nextClientId
      return (
        <div>
          <span data-testid="client-id">{client.__probeId}</span>
          <span data-testid="cart-id">{commerce.cart?.id ?? "empty"}</span>
          <button
            type="button"
            onClick={() =>
              commerce.setCart({
                id: "cart-preserved",
                items: [],
                currencyCode: "USD",
                taxInclusive: false,
              } as CartDTO)
            }
          >
            Seed bag
          </button>
        </div>
      )
    }

    const view = render(
      <DemoProviders upstreamMode="demo">
        <ThemeSwitcher />
        <Probe />
      </DemoProviders>
    )

    fireEvent.click(screen.getByRole("button", { name: "Seed bag" }))
    expect(screen.getByTestId("cart-id").textContent).toBe("cart-preserved")
    const clientId = screen.getByTestId("client-id").textContent

    const select = screen.getByRole("combobox", { name: "Storefront theme" })
    fireEvent.change(select, { target: { value: "obsidian" } })

    expect((screen.getByRole("combobox", { name: "Storefront theme" }) as HTMLSelectElement).value).toBe("obsidian")
    expect(document.documentElement.dataset.theme).toBe("obsidian")
    expect(window.localStorage.getItem(THEME_STORAGE_KEY)).toBe("obsidian")
    expect(screen.getByTestId("client-id").textContent).toBe(clientId)
    expect(screen.getByTestId("cart-id").textContent).toBe("cart-preserved")

    const provider = document.querySelector('[data-es-kit="react"]') as HTMLElement
    expect(provider.style.getPropertyValue("--es-color-background")).toBe(
      DEMO_THEMES.obsidian.commerce.colorBackground
    )

    fireEvent.change(select, { target: { value: "warm" } })
    expect(document.documentElement.dataset.theme).toBe("warm")
    expect(window.localStorage.getItem(THEME_STORAGE_KEY)).toBe("warm")
    expect(screen.getByTestId("client-id").textContent).toBe(clientId)
    expect(screen.getByTestId("cart-id").textContent).toBe("cart-preserved")

    view.unmount()
  })
})
