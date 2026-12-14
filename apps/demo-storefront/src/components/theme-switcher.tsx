"use client"

import { THEME_IDS } from "../lib/themes"
import { useDemoUi } from "./demo-providers"
import { useDemoCopy } from "./use-demo-copy"

export function ThemeSwitcher() {
  const { themeId, setThemeId } = useDemoUi()
  const { t, locale } = useDemoCopy()
  const themeLabel = (id: (typeof THEME_IDS)[number]) => {
    if (id === "minimal") return t("themeMinimal")
    if (id === "obsidian") return t("themeObsidian")
    return t("themeWarm")
  }
  return (
    <label className="theme-switcher">
      <span className="control-label">{t("theme")}</span>
      <select
        aria-label={locale === "zh" ? "站点主题" : "Storefront theme"}
        value={themeId}
        onChange={(event) => {
          const next = event.target.value
          if (THEME_IDS.includes(next as (typeof THEME_IDS)[number])) {
            setThemeId(next as Parameters<typeof setThemeId>[0])
          }
        }}
      >
        {THEME_IDS.map((id) => (
          <option key={id} value={id}>
            {themeLabel(id)}
          </option>
        ))}
      </select>
    </label>
  )
}
