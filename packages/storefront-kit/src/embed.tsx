import {
  Component,
  useEffect,
  useState,
  useSyncExternalStore,
  type ErrorInfo,
  type ReactNode,
} from "react"
import { createRoot, type Root } from "react-dom/client"
import {
  CommerceProvider,
  useCommerce,
  type CommerceProviderProps,
} from "./commerce.js"
import { CommerceClient, type CommerceClientOptions } from "./client.js"
import { CartDrawer, type CartDrawerProps } from "./components/CartDrawer.js"
import { ProductAction, type ProductActionProps } from "./components/ProductAction.js"
import { Button, ErrorNotice } from "./components/ui.js"
import { normalizeCommerceError } from "./errors.js"
import { ES_THEME_VARIABLES, themeToStyle, type CommerceTheme } from "./theme.js"
import type {
  CartDTO,
  CommerceApiErrorLike,
  CustomerDTO,
  MarketDTO,
  ProductDTO,
} from "./types.js"
import { embedStyles } from "./embed-styles.generated.js"

export type EmbedWidgetKind = "product" | "cart-toggle"

export interface EmbedOptions {
  /** Product handle. Also accepts `handle` and data-es-product. */
  productHandle?: string
  /** Alias for productHandle. */
  handle?: string
  /** Initial variant; changing it remounts the product action. */
  initialVariantId?: string
  /** Alias for initialVariantId. */
  variantId?: string
  /** Supply a catalog product to skip the initial catalog request. */
  product?: ProductDTO | null
  /** Market ID, a market object, or data-es-market. */
  market?: string | MarketDTO | null
  marketId?: string
  locale?: string
  /** Same-origin BFF prefix; must be an absolute path such as /api/commerce. */
  basePath?: string
  headers?: HeadersInit
  fetch?: typeof fetch
  /** Inject an existing client to share its idempotency-action cache as well. */
  client?: CommerceClient
  theme?: CommerceTheme | string
  shadowDom?: boolean
  autoLoadCart?: boolean
  initialCart?: CartDTO | null
  initialMarket?: MarketDTO | null
  initialCustomer?: CustomerDTO | null
  onError?: (error: CommerceApiErrorLike, context?: string) => void
  onSuccess?: (result: unknown, context?: string) => void
  onCartChange?: (cart: CartDTO | null) => void
  onMarketChange?: CommerceProviderProps["onMarketChange"]
  onCustomerChange?: CommerceProviderProps["onCustomerChange"]
  onAdded?: (cart: CartDTO) => void
  onOpenCart?: () => void
  onCheckout?: () => void
  onVariantChange?: ProductActionProps["onVariantChange"]
  onQuantityChange?: ProductActionProps["onQuantityChange"]
  showPrice?: boolean
  showQuantity?: boolean
  showVariantSelector?: boolean
  addLabel?: string
  defaultQuantity?: number
  inquiryProps?: ProductActionProps["inquiryProps"]
  waitlistProps?: ProductActionProps["waitlistProps"]
  checkoutHref?: string
  checkoutLabel?: string
  cartTitle?: string
  cartLabel?: string
  showItemCount?: boolean
  showTax?: CartDrawerProps["showTax"]
  showDiscount?: CartDrawerProps["showDiscount"]
  showShipping?: CartDrawerProps["showShipping"]
  kind?: EmbedWidgetKind
}

export type EmbedUpdateOptions = Partial<EmbedOptions>

export interface EmbedMountHandle {
  readonly element: Element
  readonly kind: EmbedWidgetKind
  /** The shared client currently used by this mount. */
  readonly client: CommerceClient
  /** Shallow-merges options and updates the existing React root. */
  update: (options: EmbedUpdateOptions) => void
  unmount: () => void
}

interface EmbedConfigError extends CommerceApiErrorLike {
  code: string
  message: string
}

interface ResolvedEmbedOptions {
  kind: EmbedWidgetKind
  productHandle?: string
  initialVariantId?: string
  product?: ProductDTO | null
  marketId?: string
  initialMarket?: MarketDTO | null
  locale?: string
  basePath?: string
  headers?: HeadersInit
  fetch?: typeof fetch
  client?: CommerceClient
  connectionKey: string
  theme: CommerceTheme
  shadowDom: boolean
  autoLoadCart: boolean
  initialCart?: CartDTO | null
  initialCustomer?: CustomerDTO | null
  onError?: EmbedOptions["onError"]
  onSuccess?: EmbedOptions["onSuccess"]
  onCartChange?: EmbedOptions["onCartChange"]
  onMarketChange?: EmbedOptions["onMarketChange"]
  onCustomerChange?: EmbedOptions["onCustomerChange"]
  onAdded?: EmbedOptions["onAdded"]
  onOpenCart?: EmbedOptions["onOpenCart"]
  onCheckout?: EmbedOptions["onCheckout"]
  onVariantChange?: EmbedOptions["onVariantChange"]
  onQuantityChange?: EmbedOptions["onQuantityChange"]
  showPrice?: boolean
  showQuantity?: boolean
  showVariantSelector?: boolean
  addLabel?: string
  defaultQuantity: number
  inquiryProps?: EmbedOptions["inquiryProps"]
  waitlistProps?: EmbedOptions["waitlistProps"]
  checkoutHref?: string
  checkoutLabel?: string
  cartTitle?: string
  cartLabel?: string
  showItemCount?: boolean
  showTax?: boolean
  showDiscount?: boolean
  showShipping?: boolean
}

interface EmbedSnapshot {
  options: ResolvedEmbedOptions
  session: CommerceSession | null
  error: EmbedConfigError | null
  revision: number
}

interface DataOptionsResult {
  options: EmbedOptions
  error: EmbedConfigError | null
}

const instances = new Set<EmbedInstance>()
const instanceByElement = new WeakMap<Element, EmbedInstance>()
const sessions = new Map<string, CommerceSession>()
const sessionsByClient = new WeakMap<CommerceClient, CommerceSession>()
const ownedShadowRoots = new WeakSet<ShadowRoot>()
const documentStyles = new Map<Document, { style: HTMLStyleElement; references: number }>()
const fetchIds = new WeakMap<object, number>()
let nextFetchId = 1
let autoScanScheduled = false

const THEME_PRESETS: Record<string, CommerceTheme> = {
  minimal: {},
  light: {},
  dark: {
    colorText: "#f3f6f4",
    colorBackground: "#111714",
    colorPrimary: "#8bd3b6",
    colorPrimaryContrast: "#0b120f",
    colorBorder: "#35423c",
    colorMuted: "#a5b2ab",
    colorDanger: "#ffb4ab",
    colorSuccess: "#8ee2b5",
  },
  obsidian: {
    colorText: "#f4f4f5",
    colorBackground: "#09090b",
    colorPrimary: "#fafafa",
    colorPrimaryContrast: "#18181b",
    colorBorder: "#3f3f46",
    colorMuted: "#a1a1aa",
    colorDanger: "#fca5a5",
    colorSuccess: "#86efac",
  },
  warm: {
    colorText: "#2b2118",
    colorBackground: "#fbf6ee",
    colorPrimary: "#7a4d2c",
    colorPrimaryContrast: "#fff8ef",
    colorBorder: "#e2d5c5",
    colorMuted: "#7d6a58",
    colorDanger: "#a13d2d",
    colorSuccess: "#3f6b4f",
  },
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value)
}

function configurationError(message: string): EmbedConfigError {
  return { code: "EMBED_CONFIGURATION_ERROR", message }
}

function asConfigurationError(error: unknown): EmbedConfigError {
  if (
    error &&
    typeof error === "object" &&
    "code" in error &&
    typeof (error as { code: unknown }).code === "string" &&
    "message" in error &&
    typeof (error as { message: unknown }).message === "string"
  ) {
    return error as EmbedConfigError
  }
  return configurationError(error instanceof Error ? error.message : "Invalid embed configuration.")
}

function parseBoolean(value: string, name: string): boolean {
  const normalized = value.trim().toLowerCase()
  if (["", "true", "1", "yes", "on"].includes(normalized)) return true
  if (["false", "0", "no", "off"].includes(normalized)) return false
  throw configurationError(`${name} must be true or false; received "${value}".`)
}

function parseTheme(theme: EmbedOptions["theme"]): CommerceTheme {
  if (theme === undefined) return {}
  let value = theme
  if (typeof value === "string") {
    const preset = THEME_PRESETS[value.trim().toLowerCase()]
    if (preset) return { ...preset }
    try {
      value = JSON.parse(value) as unknown as CommerceTheme
    } catch {
      throw configurationError(
        "data-es-theme must be a supported preset name or a JSON object of theme tokens."
      )
    }
  }
  if (!isRecord(value)) {
    throw configurationError("theme must be an object or supported preset name.")
  }

  const variableToKey = new Map<string, keyof CommerceTheme>(
    Object.entries(ES_THEME_VARIABLES).map(([key, variable]) => [
      variable,
      key as keyof CommerceTheme,
    ])
  )
  const resolved: CommerceTheme = {}
  for (const [rawKey, rawValue] of Object.entries(value)) {
    const key = variableToKey.get(rawKey) ?? (rawKey as keyof CommerceTheme)
    if (!(key in ES_THEME_VARIABLES)) {
      throw configurationError(
        `Unsupported theme token "${rawKey}". Use CommerceTheme keys or the 12 --es-* variables.`
      )
    }
    if (typeof rawValue !== "string" || !rawValue.trim()) {
      throw configurationError(`Theme token "${rawKey}" must be a non-empty string.`)
    }
    resolved[key] = rawValue
  }
  return resolved
}

function dataOptions(element: Element): DataOptionsResult {
  const value = (name: string): string | undefined => {
    const attribute = element.getAttribute(name)
    return attribute === null ? undefined : attribute
  }
  const options: EmbedOptions = {}
  let error: EmbedConfigError | null = null

  try {
    if (element.hasAttribute("data-es-cart-toggle")) options.kind = "cart-toggle"
    else if (element.hasAttribute("data-es-product")) options.kind = "product"

    const productValue = value("data-es-product")
    const handle =
      value("data-es-product-handle") ??
      value("data-es-handle") ??
      (productValue && productValue !== "true" ? productValue : undefined)
    if (handle) options.productHandle = handle

    const variant = value("data-es-variant") ?? value("data-es-variant-id")
    if (variant) options.initialVariantId = variant
    const market = value("data-es-market")
    if (market) options.marketId = market

    const locale = value("data-es-locale")
    if (locale) options.locale = locale
    const basePath = value("data-es-base-path")
    if (basePath) options.basePath = basePath
    const theme = value("data-es-theme")
    if (theme) options.theme = theme
    const checkoutHref = value("data-es-checkout-href")
    if (checkoutHref !== undefined) options.checkoutHref = checkoutHref
    const checkoutLabel = value("data-es-checkout-label")
    if (checkoutLabel) options.checkoutLabel = checkoutLabel
    const cartLabel = value("data-es-cart-label")
    if (cartLabel) options.cartLabel = cartLabel
    const cartTitle = value("data-es-cart-title")
    if (cartTitle) options.cartTitle = cartTitle

    const shadow = value("data-es-shadow")
    if (shadow !== undefined) options.shadowDom = parseBoolean(shadow, "data-es-shadow")
    const autoLoadCart = value("data-es-auto-load-cart")
    if (autoLoadCart !== undefined) {
      options.autoLoadCart = parseBoolean(autoLoadCart, "data-es-auto-load-cart")
    }
    const showCount = value("data-es-show-item-count")
    if (showCount !== undefined) {
      options.showItemCount = parseBoolean(showCount, "data-es-show-item-count")
    }
  } catch (caught) {
    error = asConfigurationError(caught)
  }

  return { options, error }
}

function resolveOptions(raw: EmbedOptions): ResolvedEmbedOptions {
  const kind = raw.kind ?? "product"
  if (kind !== "product" && kind !== "cart-toggle") {
    throw configurationError('kind must be "product" or "cart-toggle".')
  }

  const defaultQuantity = raw.defaultQuantity ?? 1
  if (!Number.isInteger(defaultQuantity) || defaultQuantity < 1 || defaultQuantity > 99) {
    throw configurationError("defaultQuantity must be an integer between 1 and 99.")
  }

  const marketObject = raw.market && typeof raw.market === "object" ? raw.market : null
  const marketId =
    raw.marketId ??
    (typeof raw.market === "string" && raw.market ? raw.market : undefined) ??
    marketObject?.id
  const productHandle = raw.productHandle ?? raw.handle
  const initialVariantId = raw.initialVariantId ?? raw.variantId
  if (kind === "product" && !raw.product && !productHandle) {
    throw configurationError(
      'A product handle is required. Set data-es-product="your-handle" or options.productHandle.'
    )
  }

  const fetchImpl = raw.fetch ?? globalThis.fetch
  if (typeof fetchImpl !== "function") {
    throw configurationError("A fetch implementation is required for ExportShop.")
  }
  let fetchId = fetchIds.get(fetchImpl)
  if (!fetchId) {
    fetchId = nextFetchId++
    fetchIds.set(fetchImpl, fetchId)
  }
  // A BFF connection owns one signed-cookie cart. Market/locale are catalog
  // query preferences for this widget, not separate buyer sessions.
  const connectionKey = JSON.stringify({
    basePath: raw.basePath ?? "/api/commerce",
    headers: headersKey(raw.headers),
    fetchId,
  })

  return {
    kind,
    ...(productHandle ? { productHandle } : {}),
    ...(initialVariantId ? { initialVariantId } : {}),
    ...(raw.product !== undefined ? { product: raw.product } : {}),
    ...(marketId ? { marketId } : {}),
    ...(raw.initialMarket !== undefined
      ? { initialMarket: raw.initialMarket }
      : marketObject
        ? { initialMarket: marketObject }
        : {}),
    ...(raw.locale !== undefined ? { locale: raw.locale } : {}),
    ...(raw.basePath !== undefined ? { basePath: raw.basePath } : {}),
    ...(raw.headers !== undefined ? { headers: raw.headers } : {}),
    ...(raw.fetch !== undefined ? { fetch: raw.fetch } : {}),
    ...(raw.client !== undefined ? { client: raw.client } : {}),
    connectionKey,
    theme: parseTheme(raw.theme),
    shadowDom: raw.shadowDom ?? false,
    autoLoadCart: raw.autoLoadCart ?? false,
    ...(raw.initialCart !== undefined ? { initialCart: raw.initialCart } : {}),
    ...(raw.initialCustomer !== undefined ? { initialCustomer: raw.initialCustomer } : {}),
    ...(raw.onError !== undefined ? { onError: raw.onError } : {}),
    ...(raw.onSuccess !== undefined ? { onSuccess: raw.onSuccess } : {}),
    ...(raw.onCartChange !== undefined ? { onCartChange: raw.onCartChange } : {}),
    ...(raw.onMarketChange !== undefined ? { onMarketChange: raw.onMarketChange } : {}),
    ...(raw.onCustomerChange !== undefined ? { onCustomerChange: raw.onCustomerChange } : {}),
    ...(raw.onAdded !== undefined ? { onAdded: raw.onAdded } : {}),
    ...(raw.onOpenCart !== undefined ? { onOpenCart: raw.onOpenCart } : {}),
    ...(raw.onCheckout !== undefined ? { onCheckout: raw.onCheckout } : {}),
    ...(raw.onVariantChange !== undefined ? { onVariantChange: raw.onVariantChange } : {}),
    ...(raw.onQuantityChange !== undefined ? { onQuantityChange: raw.onQuantityChange } : {}),
    ...(raw.showPrice !== undefined ? { showPrice: raw.showPrice } : {}),
    ...(raw.showQuantity !== undefined ? { showQuantity: raw.showQuantity } : {}),
    ...(raw.showVariantSelector !== undefined
      ? { showVariantSelector: raw.showVariantSelector }
      : {}),
    ...(raw.addLabel !== undefined ? { addLabel: raw.addLabel } : {}),
    defaultQuantity,
    ...(raw.inquiryProps !== undefined ? { inquiryProps: raw.inquiryProps } : {}),
    ...(raw.waitlistProps !== undefined ? { waitlistProps: raw.waitlistProps } : {}),
    ...(raw.checkoutHref !== undefined ? { checkoutHref: raw.checkoutHref } : {}),
    ...(raw.checkoutLabel !== undefined ? { checkoutLabel: raw.checkoutLabel } : {}),
    ...(raw.cartTitle !== undefined ? { cartTitle: raw.cartTitle } : {}),
    ...(raw.cartLabel !== undefined ? { cartLabel: raw.cartLabel } : {}),
    ...(raw.showItemCount !== undefined ? { showItemCount: raw.showItemCount } : {}),
    ...(raw.showTax !== undefined ? { showTax: raw.showTax } : {}),
    ...(raw.showDiscount !== undefined ? { showDiscount: raw.showDiscount } : {}),
    ...(raw.showShipping !== undefined ? { showShipping: raw.showShipping } : {}),
  }
}

function fallbackOptions(raw: EmbedOptions): ResolvedEmbedOptions {
  return {
    kind: raw.kind ?? "product",
    connectionKey: "",
    theme: {},
    shadowDom: raw.shadowDom ?? false,
    autoLoadCart: raw.autoLoadCart ?? false,
    defaultQuantity: raw.defaultQuantity ?? 1,
  }
}

function headersKey(headers: HeadersInit | undefined): string {
  if (!headers) return ""
  const normalized: Array<[string, string]> = []
  new Headers(headers).forEach((value, key) => normalized.push([key, value]))
  return JSON.stringify(normalized.sort(([a], [b]) => a.localeCompare(b)))
}

let nextSessionId = 1

class CommerceSession {
  readonly id = nextSessionId++
  readonly client: CommerceClient
  cart: CartDTO | null
  private readonly listeners = new Set<() => void>()
  private references = 0
  private autoLoadClaimed = false

  constructor(client: CommerceClient, initialCart: CartDTO | null) {
    this.client = client
    this.cart = initialCart
  }

  retain(): void {
    this.references += 1
  }

  release(): boolean {
    this.references = Math.max(0, this.references - 1)
    return this.references === 0
  }

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }

  getCart = (): CartDTO | null => this.cart

  setCart = (cart: CartDTO | null): void => {
    if (this.cart === cart) return
    this.cart = cart
    for (const listener of this.listeners) listener()
  }

  claimAutoLoad(): boolean {
    if (this.autoLoadClaimed) return false
    this.autoLoadClaimed = true
    return true
  }
}

function createSession(options: ResolvedEmbedOptions): CommerceSession {
  if (options.client) {
    const existing = sessionsByClient.get(options.client)
    if (existing) return existing
    const created = new CommerceSession(options.client, options.initialCart ?? null)
    sessionsByClient.set(options.client, created)
    return created
  }

  const existing = sessions.get(options.connectionKey)
  if (existing) return existing
  const clientOptions: CommerceClientOptions = {
    ...(options.basePath !== undefined ? { basePath: options.basePath } : {}),
    ...(options.fetch !== undefined ? { fetch: options.fetch } : {}),
    ...(options.headers !== undefined ? { headers: options.headers } : {}),
  }
  const created = new CommerceSession(
    new CommerceClient(clientOptions),
    options.initialCart ?? null
  )
  sessions.set(options.connectionKey, created)
  return created
}

function acquireSession(options: ResolvedEmbedOptions): CommerceSession {
  const session = createSession(options)
  session.retain()
  return session
}

function releaseSession(session: CommerceSession): void {
  if (!session.release()) return
  sessionsByClient.delete(session.client)
  for (const [key, candidate] of sessions) {
    if (candidate === session) sessions.delete(key)
  }
}

function retainDocumentStyles(document: Document): HTMLStyleElement | null {
  if (typeof document.createElement !== "function" || !document.head) return null
  const existing = documentStyles.get(document)
  if (existing) {
    existing.references += 1
    return existing.style
  }
  const style = document.createElement("style")
  style.setAttribute("data-es-embed-styles", "document")
  style.textContent = embedStyles
  document.head.append(style)
  documentStyles.set(document, { style, references: 1 })
  return style
}

function releaseDocumentStyles(document: Document): void {
  const entry = documentStyles.get(document)
  if (!entry) return
  entry.references -= 1
  if (entry.references > 0) return
  entry.style.remove()
  documentStyles.delete(document)
}

class EmbedErrorBoundary extends Component<
  {
    resetKey: number
    theme: CommerceTheme
    onError?: EmbedOptions["onError"]
    children: ReactNode
  },
  { error: Error | null }
> {
  state = { error: null as Error | null }

  static getDerivedStateFromError(error: Error): { error: Error } {
    return { error }
  }

  componentDidUpdate(previous: Readonly<{ resetKey: number }>): void {
    if (previous.resetKey !== this.props.resetKey && this.state.error) {
      this.setState({ error: null })
    }
  }

  componentDidCatch(error: Error, info: ErrorInfo): void {
    this.props.onError?.(
      normalizeCommerceError(error),
      `embed.render:${info.componentStack ?? ""}`
    )
  }

  render(): ReactNode {
    if (this.state.error) {
      return (
        <EmbedErrorShell
          error={configurationError(this.state.error.message || "Embed rendering failed.")}
          theme={this.props.theme}
        />
      )
    }
    return this.props.children
  }
}

function EmbedErrorShell({
  error,
  theme,
}: {
  error: EmbedConfigError
  theme: CommerceTheme
}) {
  return (
    <div
      className="es-commerce es-embed-error-shell"
      style={themeToStyle(theme)}
      data-es-kit="embed-error"
    >
      <ErrorNotice error={error} />
    </div>
  )
}

function CartAutoLoad({ session, enabled }: { session: CommerceSession; enabled: boolean }) {
  const commerce = useCommerce()
  useEffect(() => {
    if (!enabled || !session.claimAutoLoad()) return
    void commerce.refreshCart().catch(() => undefined)
  }, [commerce, enabled, session])
  return null
}

function CartToggle({
  label = "Shopping bag",
  showItemCount = true,
  onOpen,
}: {
  label?: string
  showItemCount?: boolean
  onOpen: () => void
}) {
  const commerce = useCommerce()
  const count = commerce.cart?.items.reduce((sum, line) => sum + line.quantity, 0) ?? 0
  return (
    <Button
      className="es-button-secondary es-cart-toggle"
      aria-label={`${label}${showItemCount && count > 0 ? `, ${count} item${count === 1 ? "" : "s"}` : ""}`}
      onClick={onOpen}
    >
      <span>{label}</span>
      {showItemCount && count > 0 ? (
        <span className="es-badge" data-es-cart-count={count}>
          {count}
        </span>
      ) : null}
    </Button>
  )
}

function sameConnection(
  previous: ResolvedEmbedOptions,
  next: ResolvedEmbedOptions
): boolean {
  if (previous.client || next.client) return previous.client === next.client
  return previous.connectionKey === next.connectionKey
}

function EmbedWidget({ instance }: { instance: EmbedInstance }) {
  const snapshot = useSyncExternalStore(
    instance.subscribe,
    instance.getSnapshot,
    instance.getSnapshot
  )
  const { options, session, error, revision } = snapshot
  const [cartOpen, setCartOpen] = useState(false)
  const previousCart = useRefValue<CartDTO | null | undefined>(undefined)
  const cart = useSyncExternalStore(
    session?.subscribe ?? noopSubscribe,
    session?.getCart ?? emptyCart,
    session?.getCart ?? emptyCart
  )

  useEffect(() => {
    if (previousCart.current === undefined) {
      previousCart.current = cart
      return
    }
    if (previousCart.current !== cart) options.onCartChange?.(cart)
    previousCart.current = cart
  }, [cart, options])

  const productKey = [
    options.productHandle ?? "",
    options.marketId ?? "",
    options.locale ?? "",
    options.initialVariantId ?? "",
    options.defaultQuantity,
  ].join("\u0000")

  return (
    <EmbedErrorBoundary resetKey={revision} theme={options.theme} onError={options.onError}>
      {error || !session ? (
        <EmbedErrorShell
          error={error ?? configurationError("Embed session is unavailable.")}
          theme={options.theme}
        />
      ) : (
        <CommerceProvider
          key={`${session.id}:${options.locale ?? ""}:${options.marketId ?? ""}`}
          client={session.client}
          theme={options.theme}
          {...(options.initialMarket !== undefined
            ? { initialMarket: options.initialMarket }
            : {})}
          {...(options.locale !== undefined ? { initialLocale: options.locale } : {})}
          {...(options.initialCustomer !== undefined
            ? { initialCustomer: options.initialCustomer }
            : {})}
          cart={cart}
          onCartChange={session.setCart}
          {...(options.onMarketChange !== undefined
            ? { onMarketChange: options.onMarketChange }
            : {})}
          {...(options.onCustomerChange !== undefined
            ? { onCustomerChange: options.onCustomerChange }
            : {})}
          {...(options.onError !== undefined ? { onError: options.onError } : {})}
          {...(options.onSuccess !== undefined ? { onSuccess: options.onSuccess } : {})}
          autoLoadCart={false}
        >
          <CartAutoLoad session={session} enabled={options.autoLoadCart} />
          {options.kind === "product" ? (
            <ProductAction
              key={productKey}
              {...(options.product !== undefined ? { product: options.product } : {})}
              {...(options.productHandle !== undefined
                ? { productHandle: options.productHandle }
                : {})}
              {...(options.marketId !== undefined ? { marketId: options.marketId } : {})}
              {...(options.locale !== undefined ? { locale: options.locale } : {})}
              {...(options.initialVariantId !== undefined
                ? { initialVariantId: options.initialVariantId }
                : {})}
              {...(options.showPrice !== undefined ? { showPrice: options.showPrice } : {})}
              {...(options.showQuantity !== undefined
                ? { showQuantity: options.showQuantity }
                : {})}
              {...(options.showVariantSelector !== undefined
                ? { showVariantSelector: options.showVariantSelector }
                : {})}
              {...(options.addLabel !== undefined ? { addLabel: options.addLabel } : {})}
              defaultQuantity={options.defaultQuantity}
              {...(options.inquiryProps !== undefined
                ? { inquiryProps: options.inquiryProps }
                : {})}
              {...(options.waitlistProps !== undefined
                ? { waitlistProps: options.waitlistProps }
                : {})}
              {...(options.onVariantChange !== undefined
                ? { onVariantChange: options.onVariantChange }
                : {})}
              {...(options.onQuantityChange !== undefined
                ? { onQuantityChange: options.onQuantityChange }
                : {})}
              {...(options.onAdded !== undefined ? { onAdded: options.onAdded } : {})}
              onOpenCart={() => {
                setCartOpen(true)
                options.onOpenCart?.()
              }}
            />
          ) : (
            <CartToggle
              {...(options.cartLabel !== undefined ? { label: options.cartLabel } : {})}
              {...(options.showItemCount !== undefined
                ? { showItemCount: options.showItemCount }
                : {})}
              onOpen={() => setCartOpen(true)}
            />
          )}
          <CartDrawer
            open={cartOpen}
            onOpenChange={setCartOpen}
            {...(options.cartTitle !== undefined ? { title: options.cartTitle } : {})}
            {...(options.checkoutHref !== undefined
              ? { checkoutHref: options.checkoutHref }
              : {})}
            {...(options.checkoutLabel !== undefined
              ? { checkoutLabel: options.checkoutLabel }
              : {})}
            {...(options.showTax !== undefined ? { showTax: options.showTax } : {})}
            {...(options.showDiscount !== undefined
              ? { showDiscount: options.showDiscount }
              : {})}
            {...(options.showShipping !== undefined
              ? { showShipping: options.showShipping }
              : {})}
            {...(options.onCheckout !== undefined
              ? { onCheckout: options.onCheckout }
              : {})}
          />
        </CommerceProvider>
      )}
    </EmbedErrorBoundary>
  )
}

// Avoid recreating external-store fallbacks on every render.
const noopSubscribe = () => () => undefined
const emptyCart = () => null
function useRefValue<T>(initial: T): { current: T } {
  const [ref] = useState(() => ({ current: initial }))
  return ref
}

class EmbedInstance implements EmbedMountHandle {
  readonly element: Element
  private rawOptions: EmbedOptions
  private snapshotValue: EmbedSnapshot
  private readonly listeners = new Set<() => void>()
  private readonly root: Root
  private readonly container: HTMLDivElement
  private readonly document: Document
  private readonly shadowRoot: ShadowRoot | null
  private readonly originalNodes: ChildNode[]
  private readonly documentStyle: HTMLStyleElement | null
  private unmounted = false

  constructor(element: Element, rawOptions: EmbedOptions, dataError: EmbedConfigError | null) {
    this.element = element
    this.rawOptions = rawOptions
    this.document = element.ownerDocument
    const initial = this.resolve(rawOptions)
    if (dataError) initial.error = dataError
    const shadowDom = initial.options?.shadowDom ?? rawOptions.shadowDom ?? false

    let shadowRoot: ShadowRoot | null = null
    let documentStyle: HTMLStyleElement | null = null
    let originalNodes: ChildNode[] = []
    const container = this.document.createElement("div")
    container.className = "es-embed-root"
    container.dataset.esEmbed = initial.options?.kind ?? rawOptions.kind ?? "product"

    if (shadowDom) {
      if (element.shadowRoot && !ownedShadowRoots.has(element.shadowRoot)) {
        throw configurationError(
          "The target already has a shadow root not created by ExportShop. Use an empty element or unmount the other owner first."
        )
      }
      shadowRoot = element.shadowRoot ?? element.attachShadow({ mode: "open" })
      ownedShadowRoots.add(shadowRoot)
      shadowRoot.replaceChildren()
      const style = this.document.createElement("style")
      style.setAttribute("data-es-embed-styles", "shadow")
      style.textContent = embedStyles
      shadowRoot.append(style)
      shadowRoot.append(container)
    } else {
      documentStyle = retainDocumentStyles(this.document)
      originalNodes = Array.from(element.childNodes)
      element.replaceChildren(container)
    }

    this.shadowRoot = shadowRoot
    this.documentStyle = documentStyle
    this.originalNodes = originalNodes
    this.container = container

    let session: CommerceSession | null = null
    if (initial.options && !initial.error) {
      try {
        session = acquireSession(initial.options)
      } catch (error) {
        initial.error = asConfigurationError(error)
      }
    }

    const options = initial.options ?? fallbackOptions(rawOptions)
    this.snapshotValue = {
      options,
      session,
      error: initial.error,
      revision: 0,
    }
    if (initial.error) options.onError?.(initial.error, "embed.mount")

    this.root = createRoot(container)
    this.root.render(<EmbedWidget instance={this} />)
  }

  private resolve(raw: EmbedOptions): {
    options: ResolvedEmbedOptions | null
    error: EmbedConfigError | null
  } {
    try {
      return { options: resolveOptions(raw), error: null }
    } catch (error) {
      return { options: null, error: asConfigurationError(error) }
    }
  }

  get kind(): EmbedWidgetKind {
    return this.snapshotValue.options.kind
  }

  get client(): CommerceClient {
    if (!this.snapshotValue.session) {
      throw new Error("Embed client is unavailable because the configuration is invalid.")
    }
    return this.snapshotValue.session.client
  }

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }

  getSnapshot = (): EmbedSnapshot => this.snapshotValue

  update(patch: EmbedUpdateOptions): void {
    if (this.unmounted) return
    const entries = Object.entries(patch) as Array<[keyof EmbedOptions, unknown]>
    if (entries.every(([key, value]) => Object.is(this.rawOptions[key], value))) return

    const nextRaw = { ...this.rawOptions, ...patch }
    const next = this.resolve(nextRaw)
    const previous = this.snapshotValue
    let error = next.error
    let options = next.options
    let session = previous.session

    if (options && options.shadowDom !== (this.shadowRoot !== null)) {
      error = configurationError(
        "shadowDom cannot change during update(). Unmount this target and mount it again with the new mode."
      )
      options = null
    }

    if (options && !error) {
      try {
        if (!previous.session || !sameConnection(previous.options, options)) {
          session = acquireSession(options)
        }
      } catch (caught) {
        error = asConfigurationError(caught)
        options = null
      }
    }

    if (error || !options) {
      options = previous.options
      session = previous.session
      options.onError?.(error ?? configurationError("Invalid embed update."), "embed.update")
    } else if (session && previous.session && session !== previous.session) {
      releaseSession(previous.session)
    }

    this.rawOptions = nextRaw
    this.snapshotValue = {
      options,
      session,
      error,
      revision: previous.revision + 1,
    }
    this.container.dataset.esEmbed = options.kind
    for (const listener of this.listeners) listener()
  }

  unmount(): void {
    if (this.unmounted) return
    this.unmounted = true
    this.root.unmount()
    if (this.snapshotValue.session) releaseSession(this.snapshotValue.session)
    this.container.remove()

    if (this.shadowRoot) {
      this.shadowRoot.replaceChildren()
    } else {
      if (this.documentStyle) releaseDocumentStyles(this.document)
      this.element.replaceChildren(...this.originalNodes)
    }

    instanceByElement.delete(this.element)
    instances.delete(this)
  }
}

function reportTargetError(options: EmbedOptions, error: CommerceApiErrorLike): void {
  options.onError?.(error, "embed.mount")
}

function resolveTarget(target: string | Element): Element | null {
  if (typeof target !== "string") return target
  if (typeof document === "undefined") return null
  return document.querySelector(target)
}

export function mount(target: string | Element, options: EmbedOptions = {}): EmbedMountHandle {
  let element: Element | null
  try {
    element = resolveTarget(target)
  } catch (error) {
    const mountError = asConfigurationError(error)
    reportTargetError(options, mountError)
    throw mountError
  }

  if (!element) {
    const mountError = configurationError(
      typeof target === "string"
        ? `No embed target matched selector "${target}".`
        : "Embed target is missing."
    )
    reportTargetError(options, mountError)
    throw mountError
  }

  const existing = instanceByElement.get(element)
  if (existing) {
    existing.update(options)
    return existing
  }

  const data = dataOptions(element)
  const merged = { ...data.options, ...options }
  try {
    const instance = new EmbedInstance(element, merged, data.error)
    instanceByElement.set(element, instance)
    instances.add(instance)
    return instance
  } catch (error) {
    const mountError = asConfigurationError(error)
    reportTargetError(merged, mountError)
    throw mountError
  }
}

function isParentNode(value: unknown): value is ParentNode {
  return Boolean(
    value &&
      typeof value === "object" &&
      "querySelectorAll" in value &&
      typeof (value as ParentNode).querySelectorAll === "function"
  )
}

export function scan(
  rootOrOptions?: ParentNode | EmbedOptions,
  globalOptions: EmbedOptions = {}
): EmbedMountHandle[] {
  let root: ParentNode
  let defaults: EmbedOptions
  if (isParentNode(rootOrOptions)) {
    root = rootOrOptions
    defaults = globalOptions
  } else {
    root = typeof document !== "undefined" ? document : (null as unknown as ParentNode)
    defaults = rootOrOptions ?? {}
  }
  if (!root) return []

  const selector = "[data-es-product], [data-es-cart-toggle]"
  const elements = new Set<Element>()
  const rootElement = root as Element
  if (
    rootElement.nodeType === 1 &&
    typeof rootElement.matches === "function" &&
    rootElement.matches(selector)
  ) {
    elements.add(rootElement)
  }
  for (const element of root.querySelectorAll(selector)) elements.add(element)

  const mounted: EmbedMountHandle[] = []
  for (const element of elements) {
    const existing = instanceByElement.get(element)
    if (existing) {
      mounted.push(existing)
      continue
    }
    try {
      mounted.push(mount(element, defaults))
    } catch (error) {
      const normalized = normalizeCommerceError(error)
      defaults.onError?.(normalized, "embed.scan")
    }
  }
  return mounted
}

export function unmount(target?: string | Element | EmbedMountHandle): void {
  if (
    target &&
    typeof target === "object" &&
    "unmount" in target &&
    typeof target.unmount === "function" &&
    !("nodeType" in target)
  ) {
    target.unmount()
    return
  }

  if (target === undefined) {
    for (const instance of [...instances]) instance.unmount()
    return
  }

  if (typeof target === "string") {
    if (typeof document === "undefined") return
    for (const element of document.querySelectorAll(target)) {
      instanceByElement.get(element)?.unmount()
    }
    return
  }

  if (!("nodeType" in target)) return
  instanceByElement.get(target)?.unmount()
}

export interface ExportShopGlobalConfig extends EmbedOptions {}

declare global {
  interface Window {
    ExportShop?: typeof ExportShop
    ExportShopConfig?: ExportShopGlobalConfig
  }
}

function scheduleAutoScan(): void {
  if (autoScanScheduled || typeof document === "undefined") return
  autoScanScheduled = true
  const run = () => {
    const config = globalThis as typeof globalThis & {
      ExportShopConfig?: ExportShopGlobalConfig
    }
    scan(config.ExportShopConfig ?? {})
  }
  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", run, { once: true })
  } else {
    queueMicrotask(run)
  }
}

export const ExportShop = {
  mount,
  unmount,
  scan,
} as const

if (typeof window !== "undefined") {
  window.ExportShop = ExportShop
}

scheduleAutoScan()

export default ExportShop
