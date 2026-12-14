"use client"

import { useCommerce } from "@exportshop/storefront-kit"
import { translate, type CopyKey } from "../lib/i18n"
import { normalizeLocale } from "../lib/markets"

export function useDemoCopy() {
  const commerce = useCommerce()
  const locale = normalizeLocale(commerce.locale)
  return {
    locale,
    t: (key: CopyKey) => translate(locale, key),
  }
}
