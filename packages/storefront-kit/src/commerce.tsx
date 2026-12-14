import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
} from "react"
import { CommerceClient, type CommerceClientOptions, type MutationOptions } from "./client.js"
import { normalizeCommerceError, type CommerceApiError } from "./errors.js"
import type { IdempotentAction } from "./idempotency.js"
import type {
  CartDTO,
  CustomerDTO,
  HostCallbacks,
  MarketDTO,
  MarketResponse,
} from "./types.js"
import { themeToStyle, type CommerceTheme } from "./theme.js"
import { cx } from "./format.js"

export interface ExecuteActionOptions {
  action?: IdempotentAction
  /** Start a fresh buyer interaction even when parameters are unchanged. */
  newAction?: boolean
  /** Keep the key after success; useful for multi-step external payment retries. */
  retainAction?: boolean
  suppressSuccessCallback?: boolean
}

export interface AddCartItemInput {
  variantId: string
  quantity: number
  /** Must match the cart's transaction market; used by cross-stack catalog widgets. */
  marketId?: string
  locale?: string
}

export interface CommerceContextValue {
  client: CommerceClient
  basePath: string
  locale: string
  market: MarketDTO | null
  enabledPayments: string[]
  cart: CartDTO | null
  customer: CustomerDTO | null
  loading: boolean
  cartLoading: boolean
  accountLoading: boolean
  error: CommerceApiError | null
  setError: (error: CommerceApiError | null) => void
  clearError: () => void
  reportError: (error: unknown, context?: string) => CommerceApiError
  setCart: (cart: CartDTO | null) => void
  setCustomer: (customer: CustomerDTO | null) => void
  setMarket: (market: MarketDTO | null, locale?: string) => void
  refreshCart: (options?: { silent?: boolean }) => Promise<CartDTO | null>
  refreshMarket: () => Promise<MarketResponse>
  refreshAccount: () => Promise<CustomerDTO | null>
  execute: <T>(
    scope: string,
    parameters: unknown,
    operation: (action: IdempotentAction) => Promise<T>,
    options?: ExecuteActionOptions
  ) => Promise<T>
  addItem: (input: AddCartItemInput, options?: MutationOptions) => Promise<{ cart: CartDTO }>
  setItemQuantity: (
    lineId: string,
    quantity: number,
    options?: MutationOptions
  ) => Promise<{ cart: CartDTO }>
  removeItem: (lineId: string, options?: MutationOptions) => Promise<{ cart: CartDTO }>
}

const CommerceContext = createContext<CommerceContextValue | null>(null)

export interface CommerceProviderProps extends HostCallbacks, CommerceClientOptions {
  children: ReactNode
  client?: CommerceClient
  theme?: CommerceTheme
  className?: string
  style?: CSSProperties
  /** Controlled cart; omit to let the provider own shopping-bag state. */
  cart?: CartDTO | null
  initialCart?: CartDTO | null
  onCartChange?: (cart: CartDTO | null) => void
  market?: MarketDTO | null
  initialMarket?: MarketDTO | null
  initialLocale?: string
  onMarketChange?: (market: MarketDTO | null, locale: string) => void
  customer?: CustomerDTO | null
  initialCustomer?: CustomerDTO | null
  onCustomerChange?: (customer: CustomerDTO | null) => void
  /** Load the signed-cookie bag on mount. Defaults to false to avoid unexpected requests. */
  autoLoadCart?: boolean
  /** Load market metadata on mount. Defaults to false. */
  autoLoadMarket?: boolean
  /** Load the current OTP/SSO customer on mount. Defaults to false. */
  autoLoadAccount?: boolean
}

export function CommerceProvider({
  children,
  client: injectedClient,
  basePath,
  fetch: fetchImpl,
  marketId,
  locale,
  headers,
  theme,
  className,
  style,
  cart: controlledCart,
  initialCart = null,
  onCartChange,
  market: controlledMarket,
  initialMarket = null,
  initialLocale = "",
  onMarketChange,
  customer: controlledCustomer,
  initialCustomer = null,
  onCustomerChange,
  autoLoadCart = false,
  autoLoadMarket = false,
  autoLoadAccount = false,
  onError,
  onSuccess,
}: CommerceProviderProps) {
  const client = useMemo(() => {
    if (injectedClient) return injectedClient
    return new CommerceClient({
      ...(basePath !== undefined ? { basePath } : {}),
      ...(fetchImpl !== undefined ? { fetch: fetchImpl } : {}),
      ...(marketId !== undefined ? { marketId } : {}),
      ...(locale !== undefined ? { locale } : {}),
      ...(headers !== undefined ? { headers } : {}),
    })
  }, [injectedClient, basePath, fetchImpl, marketId, locale, headers])

  const [internalCart, setInternalCart] = useState<CartDTO | null>(initialCart)
  const [internalMarket, setInternalMarket] = useState<MarketDTO | null>(initialMarket)
  const [internalLocale, setInternalLocale] = useState(initialLocale || locale || "")
  const [enabledPayments, setEnabledPayments] = useState<string[]>([])
  const [internalCustomer, setInternalCustomer] = useState<CustomerDTO | null>(initialCustomer)
  const [pendingMutations, setPendingMutations] = useState(0)
  const [cartLoading, setCartLoading] = useState(false)
  const [accountLoading, setAccountLoading] = useState(false)
  const [error, setError] = useState<CommerceApiError | null>(null)
  const mounted = useRef(true)
  const loadedRef = useRef({ cart: false, market: false, account: false })

  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
    }
  }, [])

  const cart = controlledCart !== undefined ? controlledCart : internalCart
  const market = controlledMarket !== undefined ? controlledMarket : internalMarket
  const customer = controlledCustomer !== undefined ? controlledCustomer : internalCustomer

  const reportError = useCallback(
    (errorValue: unknown, context?: string) => {
      const normalized = normalizeCommerceError(errorValue)
      setError(normalized)
      onError?.(normalized, context)
      return normalized
    },
    [onError]
  )

  const updateCart = useCallback(
    (next: CartDTO | null) => {
      if (controlledCart === undefined) setInternalCart(next)
      onCartChange?.(next)
    },
    [controlledCart, onCartChange]
  )

  const updateCustomer = useCallback(
    (next: CustomerDTO | null) => {
      if (controlledCustomer === undefined) setInternalCustomer(next)
      onCustomerChange?.(next)
    },
    [controlledCustomer, onCustomerChange]
  )

  const updateMarket = useCallback(
    (next: MarketDTO | null, nextLocale?: string) => {
      if (controlledMarket === undefined) setInternalMarket(next)
      if (nextLocale !== undefined) setInternalLocale(nextLocale)
      onMarketChange?.(next, nextLocale ?? internalLocale)
    },
    [controlledMarket, internalLocale, onMarketChange]
  )

  const refreshCart = useCallback(
    async (options: { silent?: boolean } = {}) => {
      if (!options.silent) setCartLoading(true)
      try {
        const response = await client.getCart()
        updateCart(response.cart)
        return response.cart
      } catch (errorValue) {
        reportError(errorValue, "cart.read")
        throw normalizeCommerceError(errorValue)
      } finally {
        if (!options.silent && mounted.current) setCartLoading(false)
      }
    },
    [client, reportError, updateCart]
  )

  const refreshMarket = useCallback(async () => {
    try {
      const response = await client.getMarket()
      updateMarket(response.market, response.locale)
      setEnabledPayments(response.enabledPayments ?? [])
      return response
    } catch (errorValue) {
      reportError(errorValue, "market.read")
      throw normalizeCommerceError(errorValue)
    }
  }, [client, reportError, updateMarket])

  const refreshAccount = useCallback(async () => {
    setAccountLoading(true)
    try {
      const response = await client.getAccount()
      updateCustomer(response.customer)
      return response.customer
    } catch (errorValue) {
      reportError(errorValue, "account.read")
      throw normalizeCommerceError(errorValue)
    } finally {
      setAccountLoading(false)
    }
  }, [client, reportError, updateCustomer])

  useEffect(() => {
    if (autoLoadCart && !loadedRef.current.cart) {
      loadedRef.current.cart = true
      void refreshCart().catch(() => undefined)
    }
  }, [autoLoadCart, refreshCart])

  useEffect(() => {
    if (autoLoadMarket && !loadedRef.current.market) {
      loadedRef.current.market = true
      void refreshMarket().catch(() => undefined)
    }
  }, [autoLoadMarket, refreshMarket])

  useEffect(() => {
    if (autoLoadAccount && !loadedRef.current.account) {
      loadedRef.current.account = true
      void refreshAccount().catch(() => undefined)
    }
  }, [autoLoadAccount, refreshAccount])

  const execute = useCallback(
    async <T,>(
      scope: string,
      parameters: unknown,
      operation: (action: IdempotentAction) => Promise<T>,
      options: ExecuteActionOptions = {}
    ): Promise<T> => {
      const action = options.action
        ? options.action
        : options.newAction
          ? client.beginAction(scope, parameters)
          : client.actionFor(scope, parameters)
      setPendingMutations((count) => count + 1)
      setError(null)
      try {
        const result = await operation(action)
        if (!options.retainAction) client.completeAction(action)
        if (!options.suppressSuccessCallback) onSuccess?.(result, scope)
        return result
      } catch (errorValue) {
        // Keep the action in client.currentActions so an unchanged retry uses
        // the same key; changed parameters select a different action above.
        reportError(errorValue, scope)
        throw normalizeCommerceError(errorValue)
      } finally {
        setPendingMutations((count) => Math.max(0, count - 1))
      }
    },
    [client, onSuccess, reportError]
  )

  const addItem = useCallback(
    async (input: AddCartItemInput, options?: MutationOptions) => {
      const response = await execute(
        "cart.add_item",
        input,
        (action) => client.addCartItem(input, { ...options, action }),
        options?.action ? { action: options.action } : undefined
      )
      updateCart(response.cart)
      return response
    },
    [client, execute, updateCart]
  )

  const setItemQuantity = useCallback(
    async (lineId: string, quantity: number, options?: MutationOptions) => {
      const parameters = { lineId, quantity }
      const response = await execute(
        "cart.set_quantity",
        parameters,
        (action) => client.setCartItemQuantity(lineId, quantity, { ...options, action }),
        options?.action ? { action: options.action } : undefined
      )
      updateCart(response.cart)
      return response
    },
    [client, execute, updateCart]
  )

  const removeItem = useCallback(
    async (lineId: string, options?: MutationOptions) => {
      const parameters = { lineId }
      const response = await execute(
        "cart.remove_item",
        parameters,
        (action) => client.removeCartItem(lineId, { ...options, action }),
        options?.action ? { action: options.action } : undefined
      )
      updateCart(response.cart)
      return response
    },
    [client, execute, updateCart]
  )

  const value = useMemo<CommerceContextValue>(
    () => ({
      client,
      basePath: client.basePath,
      locale: internalLocale || locale || "",
      market,
      enabledPayments,
      cart,
      customer,
      loading: pendingMutations > 0,
      cartLoading,
      accountLoading,
      error,
      setError,
      clearError: () => setError(null),
      reportError,
      setCart: updateCart,
      setCustomer: updateCustomer,
      setMarket: updateMarket,
      refreshCart,
      refreshMarket,
      refreshAccount,
      execute,
      addItem,
      setItemQuantity,
      removeItem,
    }),
    [
      client,
      internalLocale,
      locale,
      market,
      enabledPayments,
      cart,
      customer,
      pendingMutations,
      cartLoading,
      accountLoading,
      error,
      reportError,
      updateCart,
      updateCustomer,
      updateMarket,
      refreshCart,
      refreshMarket,
      refreshAccount,
      execute,
      addItem,
      setItemQuantity,
      removeItem,
    ]
  )

  return (
    <CommerceContext.Provider value={value}>
      <div
        className={cx("es-commerce", className)}
        style={{ ...themeToStyle(theme), ...style }}
        data-es-kit="react"
      >
        {children}
      </div>
    </CommerceContext.Provider>
  )
}

export function useCommerce(): CommerceContextValue {
  const context = useContext(CommerceContext)
  if (!context) throw new Error("useCommerce must be used inside <CommerceProvider>")
  return context
}

export function useOptionalCommerce(): CommerceContextValue | null {
  return useContext(CommerceContext)
}
