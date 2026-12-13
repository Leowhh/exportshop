/**
 * ISO-4217 decimal places and cross-border marketing compliance helpers.
 * All platform amounts are stored in major currency units (e.g., 98 USD, 15000 JPY)
 * and rounded strictly according to currency decimal precision.
 */

const ZERO_DECIMAL_CURRENCIES = new Set([
  "bif",
  "clp",
  "djf",
  "gnf",
  "isk",
  "jpy",
  "kmf",
  "krw",
  "mga",
  "pyg",
  "rwf",
  "ugx",
  "vnd",
  "vuv",
  "xaf",
  "xof",
  "xpf",
])

const THREE_DECIMAL_CURRENCIES = new Set([
  "bhd",
  "iqd",
  "jod",
  "kwd",
  "lyd",
  "omr",
  "tnd",
])

const SUPPORTED_ISO_CURRENCIES = new Set([
  "usd",
  "eur",
  "gbp",
  "cad",
  "aud",
  "nzd",
  "chf",
  "sek",
  "nok",
  "dkk",
  "pln",
  "czk",
  "huf",
  "hkd",
  "sgd",
  "jpy",
  "krw",
  "twd",
  "thb",
  "myr",
  "php",
  "idr",
  "vnd",
  "aed",
  "sar",
  "bhd",
  "kwd",
  "omr",
  "mxn",
  "brl",
  "clp",
  "cny",
])

/**
 * EU/EEA + UK + Canada countries where GDPR / UK-GDPR / CASL require explicit
 * unchecked-by-default marketing opt-in checkboxes.
 */
const STRICT_OPT_IN_COUNTRIES = new Set([
  // EU 27 + EEA
  "at",
  "be",
  "bg",
  "hr",
  "cy",
  "cz",
  "dk",
  "ee",
  "fi",
  "fr",
  "de",
  "gr",
  "hu",
  "ie",
  "it",
  "lv",
  "lt",
  "lu",
  "mt",
  "nl",
  "pl",
  "pt",
  "ro",
  "sk",
  "si",
  "es",
  "se",
  "is",
  "li",
  "no",
  // UK & Switzerland & Canada (CASL)
  "gb",
  "ch",
  "ca",
])

export function isSupportedCurrency(currencyCode: string): boolean {
  if (!currencyCode || typeof currencyCode !== "string") return false
  return SUPPORTED_ISO_CURRENCIES.has(currencyCode.trim().toLowerCase())
}

export function getCurrencyDecimals(currencyCode: string): 0 | 2 | 3 {
  const code = String(currencyCode || "").trim().toLowerCase()
  if (ZERO_DECIMAL_CURRENCIES.has(code)) return 0
  if (THREE_DECIMAL_CURRENCIES.has(code)) return 3
  return 2
}

export function normalizeMajorCurrencyAmount(amount: number, currencyCode: string): number {
  if (!Number.isFinite(amount)) {
    throw new RangeError(`Invalid currency amount: ${String(amount)}`)
  }
  const decimals = getCurrencyDecimals(currencyCode)
  const factor = 10 ** decimals
  return Math.round((amount + Number.EPSILON) * factor) / factor
}

export function toMinorCurrencyUnits(amountMajor: number, currencyCode: string): number {
  const normalized = normalizeMajorCurrencyAmount(amountMajor, currencyCode)
  const decimals = getCurrencyDecimals(currencyCode)
  return Math.round(normalized * 10 ** decimals)
}

export function requiresExplicitMarketingOptIn(
  countryCode: string,
  customOverrides?: readonly string[]
): boolean {
  const normalized = String(countryCode || "").trim().toLowerCase()
  if (!normalized) return true
  if (customOverrides?.length) {
    const customSet = new Set(customOverrides.map((c) => c.trim().toLowerCase()))
    if (customSet.has(normalized)) return true
  }
  return STRICT_OPT_IN_COUNTRIES.has(normalized)
}
