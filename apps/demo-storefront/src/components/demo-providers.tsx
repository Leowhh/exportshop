"use client"

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from "react"
import { CommerceProvider } from "@exportshop/storefront-kit"
import {
  DEFAULT_THEME_ID,
  getThemeDefinition,
  readStoredTheme,
  storeTheme,
  type ThemeId,
} from "../lib/themes"
import type { DemoUpstreamMode } from "../lib/payments"

interface DemoUiContextValue {
  themeId: ThemeId
  setThemeId: (theme: ThemeId) => void
  cartOpen: boolean
  setCartOpen: (open: boolean) => void
  openCart: () => void
  upstreamMode: DemoUpstreamMode
}

const DemoUiContext = createContext<DemoUiContextValue | null>(null)

export interface DemoProvidersProps {
  children: ReactNode
  upstreamMode: DemoUpstreamMode
}

export function DemoProviders({ children, upstreamMode }: DemoProvidersProps) {
  const [themeId, setThemeIdState] = useState<ThemeId>(DEFAULT_THEME_ID)
  const [cartOpen, setCartOpen] = useState(false)

  useEffect(() => {
    const stored = readStoredTheme(globalThis.localStorage)
    setThemeIdState(stored)
    document.documentElement.dataset.theme = stored
  }, [])

  const setThemeId = useCallback((next: ThemeId) => {
    setThemeIdState(next)
    storeTheme(globalThis.localStorage, next)
    document.documentElement.dataset.theme = next
  }, [])

  useEffect(() => {
    document.documentElement.dataset.theme = themeId
  }, [themeId])

  const openCart = useCallback(() => setCartOpen(true), [])
  const theme = getThemeDefinition(themeId).commerce

  const value = useMemo<DemoUiContextValue>(
    () => ({ themeId, setThemeId, cartOpen, setCartOpen, openCart, upstreamMode }),
    [themeId, setThemeId, cartOpen, openCart, upstreamMode]
  )

  return (
    <CommerceProvider
      basePath="/api/commerce"
      initialLocale="en"
      theme={theme}
      autoLoadCart
      autoLoadMarket
      className="demo-commerce-provider"
    >
      <DemoUiContext.Provider value={value}>{children}</DemoUiContext.Provider>
    </CommerceProvider>
  )
}

export function useDemoUi(): DemoUiContextValue {
  const value = useContext(DemoUiContext)
  if (!value) throw new Error("useDemoUi must be used inside DemoProviders")
  return value
}
