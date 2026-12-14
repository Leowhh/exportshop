import type { CommerceTheme } from "@exportshop/storefront-kit"

export const THEME_STORAGE_KEY = "exportshop.demo-storefront.theme.v1"
export const DEFAULT_THEME_ID = "minimal" as const

export type ThemeId = "minimal" | "obsidian" | "warm"

export interface DemoThemeDefinition {
  id: ThemeId
  label: string
  shortLabel: string
  description: string
  commerce: Required<CommerceTheme>
}

/**
 * All twelve supported --es-* variables are intentionally explicit for every
 * theme. Host-only colors live in globals.css under the same data-theme id.
 */
export const DEMO_THEMES: Readonly<Record<ThemeId, DemoThemeDefinition>> = {
  minimal: {
    id: "minimal",
    label: "Minimal Gallery",
    shortLabel: "Gallery",
    description: "Warm white, quiet type and precise gallery spacing.",
    commerce: {
      colorText: "#171714",
      colorBackground: "#f7f5f0",
      colorPrimary: "#171714",
      colorPrimaryContrast: "#ffffff",
      colorBorder: "#d9d5cc",
      colorMuted: "#6f6b63",
      colorDanger: "#a13b2c",
      colorSuccess: "#2f6b4f",
      fontFamily: '"Helvetica Neue", Helvetica, Arial, sans-serif',
      fontSize: "15px",
      radius: "2px",
      spaceUnit: "4px",
    },
  },
  obsidian: {
    id: "obsidian",
    label: "Obsidian Tech",
    shortLabel: "Obsidian",
    description: "Dark surfaces, luminous accents and technical grids.",
    commerce: {
      colorText: "#edf2f7",
      colorBackground: "#0d1014",
      colorPrimary: "#b8f36b",
      colorPrimaryContrast: "#0b0f07",
      colorBorder: "#2b333d",
      colorMuted: "#9aa6b5",
      colorDanger: "#ff9288",
      colorSuccess: "#79e2a5",
      fontFamily: "Inter, ui-sans-serif, system-ui, -apple-system, sans-serif",
      fontSize: "15px",
      radius: "10px",
      spaceUnit: "4px",
    },
  },
  warm: {
    id: "warm",
    label: "Warm Editorial",
    shortLabel: "Editorial",
    description: "Sand paper, terracotta and serif magazine typography.",
    commerce: {
      colorText: "#38251d",
      colorBackground: "#f3e7d3",
      colorPrimary: "#8b3f2c",
      colorPrimaryContrast: "#fff8ee",
      colorBorder: "#d5bda1",
      colorMuted: "#7b6455",
      colorDanger: "#9e2f25",
      colorSuccess: "#526b3b",
      fontFamily: 'Georgia, "Times New Roman", serif',
      fontSize: "16px",
      radius: "0px",
      spaceUnit: "5px",
    },
  },
}

export const THEME_IDS = Object.keys(DEMO_THEMES) as ThemeId[]

export function isThemeId(value: unknown): value is ThemeId {
  return typeof value === "string" && Object.hasOwn(DEMO_THEMES, value)
}

export function getThemeDefinition(value: unknown): DemoThemeDefinition {
  return isThemeId(value) ? DEMO_THEMES[value] : DEMO_THEMES[DEFAULT_THEME_ID]
}

export function readStoredTheme(storage: Storage | null | undefined): ThemeId {
  if (!storage) return DEFAULT_THEME_ID
  try {
    const value = storage.getItem(THEME_STORAGE_KEY)
    return isThemeId(value) ? value : DEFAULT_THEME_ID
  } catch {
    return DEFAULT_THEME_ID
  }
}

export function storeTheme(storage: Storage | null | undefined, theme: ThemeId): void {
  if (!storage) return
  try {
    storage.setItem(THEME_STORAGE_KEY, theme)
  } catch {
    // Storage can be unavailable in private or hardened browser contexts.
  }
}
