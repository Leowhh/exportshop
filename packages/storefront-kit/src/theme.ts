import type { CSSProperties } from "react"

export const ES_THEME_VARIABLES = {
  colorText: "--es-color-text",
  colorBackground: "--es-color-background",
  colorPrimary: "--es-color-primary",
  colorPrimaryContrast: "--es-color-primary-contrast",
  colorBorder: "--es-color-border",
  colorMuted: "--es-color-muted",
  colorDanger: "--es-color-danger",
  colorSuccess: "--es-color-success",
  fontFamily: "--es-font-family",
  fontSize: "--es-font-size",
  radius: "--es-radius",
  spaceUnit: "--es-space-unit",
} as const

export type CommerceTheme = Partial<Record<keyof typeof ES_THEME_VARIABLES, string>>
export type CommerceThemeVariable = (typeof ES_THEME_VARIABLES)[keyof typeof ES_THEME_VARIABLES]
export type HostThemeMapping = Partial<Record<keyof CommerceTheme, string>>

/** Maps common host design tokens; override any mapping for your design system. */
export const DEFAULT_HOST_THEME_MAPPING: Readonly<Record<keyof CommerceTheme, string>> = {
  colorText: "--color-text",
  colorBackground: "--color-background",
  colorPrimary: "--color-primary",
  colorPrimaryContrast: "--color-primary-contrast",
  colorBorder: "--color-border",
  colorMuted: "--color-muted",
  colorDanger: "--color-danger",
  colorSuccess: "--color-success",
  fontFamily: "--font-family",
  fontSize: "--font-size",
  radius: "--radius",
  spaceUnit: "--space-unit",
}

/**
 * Converts a host's CSS custom-property map (for example from getComputedStyle)
 * into the scoped ExportShop theme. Only the 12 supported variables are emitted.
 */
export function mapHostTheme(
  hostStyles: Record<string, string | undefined>,
  mapping: HostThemeMapping = DEFAULT_HOST_THEME_MAPPING
): CommerceTheme {
  const theme: CommerceTheme = {}
  for (const key of Object.keys(ES_THEME_VARIABLES) as Array<keyof CommerceTheme>) {
    const hostVariable = mapping[key] ?? DEFAULT_HOST_THEME_MAPPING[key]
    const value =
      hostStyles[hostVariable] ??
      hostStyles[hostVariable.replace(/^--/, "")] ??
      hostStyles[ES_THEME_VARIABLES[key]]
    if (value !== undefined && value.trim()) theme[key] = value.trim()
  }
  return theme
}

export function readHostTheme(
  element: Element,
  mapping: HostThemeMapping = DEFAULT_HOST_THEME_MAPPING
): CommerceTheme {
  const computed = globalThis.getComputedStyle?.(element)
  if (!computed) return {}
  const values: Record<string, string> = {}
  const variables = new Set<string>([
    ...Object.values(DEFAULT_HOST_THEME_MAPPING),
    ...Object.values(mapping).filter((value): value is string => Boolean(value)),
  ])
  for (const variable of variables) {
    values[variable] = computed.getPropertyValue(variable)
  }
  return mapHostTheme(values, mapping)
}

export function themeToStyle(theme?: CommerceTheme): CSSProperties {
  const style: Record<string, string> = {}
  if (!theme) return style as CSSProperties
  for (const [key, variable] of Object.entries(ES_THEME_VARIABLES)) {
    const value = theme[key as keyof CommerceTheme]
    if (value !== undefined) style[variable] = value
  }
  return style as CSSProperties
}
