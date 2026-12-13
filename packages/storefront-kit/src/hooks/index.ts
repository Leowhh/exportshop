import { useCallback, useEffect, useMemo, useRef, useState } from "react"
import { useCommerce, type ExecuteActionOptions } from "../commerce.js"
import { normalizeCommerceError, type CommerceApiError } from "../errors.js"
import type { IdempotentAction } from "../idempotency.js"
import type {
  CustomerDTO,
  MarketDTO,
  OrderDTO,
  OtpChallenge,
  ProductDTO,
} from "../types.js"
import type { ProductListQuery } from "../client.js"

export function useCart() {
  const commerce = useCommerce()
  const itemCount = useMemo(
    () => commerce.cart?.items.reduce((sum, line) => sum + line.quantity, 0) ?? 0,
    [commerce.cart]
  )
  return {
    cart: commerce.cart,
    items: commerce.cart?.items ?? [],
    itemCount,
    subtotal: commerce.cart?.itemSubtotal ?? 0,
    total: commerce.cart?.total ?? 0,
    currencyCode: commerce.cart?.currencyCode ?? "",
    loading: commerce.cartLoading || commerce.loading,
    error: commerce.error,
    refresh: commerce.refreshCart,
    addItem: commerce.addItem,
    setQuantity: commerce.setItemQuantity,
    removeItem: commerce.removeItem,
    setCart: commerce.setCart,
    clearError: commerce.clearError,
  }
}

export function useMarket() {
  const commerce = useCommerce()
  const [switching, setSwitching] = useState(false)

  const switchMarket = useCallback(
    async (input: { marketId?: string; locale?: string }) => {
      setSwitching(true)
      try {
        const response = await commerce.execute("market.switch", input, (action) =>
          commerce.client.switchMarket(input, { action })
        )
        commerce.setMarket(
          {
            ...(commerce.market ?? { id: response.market.id, countries: [] }),
            ...response.market,
          },
          response.locale
        )
        await commerce.refreshCart({ silent: true }).catch(() => null)
        return response
      } finally {
        setSwitching(false)
      }
    },
    [commerce]
  )

  return {
    market: commerce.market,
    locale: commerce.locale,
    availablePayments: commerce.enabledPayments,
    switching,
    switchMarket,
    refresh: commerce.refreshMarket,
    setMarket: commerce.setMarket,
  }
}

export function useCustomer() {
  const commerce = useCommerce()
  return {
    customer: commerce.customer,
    orders: commerce.customer?.orders ?? [],
    refresh: commerce.refreshAccount,
    setCustomer: commerce.setCustomer,
    isAuthenticated: Boolean(commerce.customer?.emailVerified),
  }
}

export function useCommerceError() {
  const { error, clearError, setError } = useCommerce()
  return { error, clearError, setError }
}

export interface CommerceActionState<T> {
  data: T | null
  error: CommerceApiError | null
  loading: boolean
}

export interface UseCommerceActionOptions<T> {
  onSuccess?: (result: T) => void
  onError?: (error: CommerceApiError) => void
}

export function useCommerceAction<TInput, TResult>(
  scope: string,
  operation: (input: TInput, action: IdempotentAction) => Promise<TResult>,
  callbacks: UseCommerceActionOptions<TResult> = {}
) {
  const commerce = useCommerce()
  const [state, setState] = useState<CommerceActionState<TResult>>({
    data: null,
    error: null,
    loading: false,
  })
  const operationRef = useRef(operation)
  const callbacksRef = useRef(callbacks)
  const mounted = useRef(true)
  const lastInput = useRef<TInput | undefined>(undefined)
  const lastOptions = useRef<ExecuteActionOptions | undefined>(undefined)
  const lastAction = useRef<IdempotentAction | undefined>(undefined)

  operationRef.current = operation
  callbacksRef.current = callbacks

  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
    }
  }, [])

  const perform = useCallback(
    async (
      input: TInput,
      options?: ExecuteActionOptions,
      retryAction?: IdempotentAction
    ): Promise<TResult> => {
      if (mounted.current) {
        setState((previous) => ({ ...previous, loading: true, error: null }))
      }
      try {
        const result = await commerce.execute<TResult>(
          scope,
          input,
          (action) => {
            lastAction.current = action
            return operationRef.current(input, action)
          },
          retryAction ? { ...options, action: retryAction } : options
        )
        if (mounted.current) setState({ data: result, error: null, loading: false })
        callbacksRef.current.onSuccess?.(result)
        return result
      } catch (errorValue) {
        const normalized = normalizeCommerceError(errorValue)
        if (mounted.current) {
          setState((previous) => ({ ...previous, error: normalized, loading: false }))
        }
        callbacksRef.current.onError?.(normalized)
        throw normalized
      }
    },
    [commerce, scope]
  )

  const execute = useCallback(
    async (input: TInput, options?: ExecuteActionOptions) => {
      lastInput.current = input
      lastOptions.current = options
      lastAction.current = undefined
      return perform(input, options)
    },
    [perform]
  )

  const retry = useCallback(async () => {
    if (lastInput.current === undefined) {
      throw new Error("Cannot retry a commerce action before its first execution")
    }
    return perform(lastInput.current, lastOptions.current, lastAction.current)
  }, [perform])

  const reset = useCallback(() => {
    if (mounted.current) setState({ data: null, error: null, loading: false })
  }, [])

  return { ...state, execute, retry, reset }
}

export function useAddToCart(callbacks: UseCommerceActionOptions<{ cart: import("../types.js").CartDTO }> = {}) {
  const { client, setCart } = useCommerce()
  return useCommerceAction(
    "cart.add_item",
    async (input: { variantId: string; quantity: number }, action) => {
      const response = await client.addCartItem(input, { action })
      setCart(response.cart)
      return response
    },
    callbacks
  )
}

export function useProducts(query: ProductListQuery = {}, options: { enabled?: boolean } = {}) {
  const { client, reportError } = useCommerce()
  const [products, setProducts] = useState<ProductDTO[]>([])
  const [loading, setLoading] = useState(options.enabled !== false)
  const [error, setError] = useState<CommerceApiError | null>(null)
  const [reloadToken, setReloadToken] = useState(0)
  const reportErrorRef = useRef(reportError)
  reportErrorRef.current = reportError
  const { category, marketId, locale } = query
  const enabled = options.enabled !== false
  const reload = useCallback(() => setReloadToken((token) => token + 1), [])

  useEffect(() => {
    if (!enabled) return
    let cancelled = false
    setLoading(true)
    setError(null)
    client
      .listProducts({ category, marketId, locale })
      .then((response) => {
        if (!cancelled) setProducts(response.products)
      })
      .catch((errorValue: unknown) => {
        if (!cancelled) {
          const normalized = normalizeCommerceError(errorValue)
          setError(normalized)
          reportErrorRef.current(normalized, "catalog.products")
        }
      })
      .finally(() => {
        if (!cancelled) setLoading(false)
      })
    return () => {
      cancelled = true
    }
  }, [client, category, marketId, locale, enabled, reloadToken])

  return {
    products,
    loading,
    error,
    reload,
  }
}

export function useProduct(
  handle: string | null | undefined,
  query: Omit<ProductListQuery, "category"> = {},
  options: { enabled?: boolean } = {}
) {
  const { client, reportError } = useCommerce()
  const [product, setProduct] = useState<ProductDTO | null>(null)
  const [loading, setLoading] = useState(Boolean(handle) && options.enabled !== false)
  const [error, setError] = useState<CommerceApiError | null>(null)
  const [reloadToken, setReloadToken] = useState(0)
  const reportErrorRef = useRef(reportError)
  reportErrorRef.current = reportError
  const { marketId, locale } = query
  const enabled = options.enabled !== false
  const reload = useCallback(() => setReloadToken((token) => token + 1), [])

  useEffect(() => {
    if (!handle || !enabled) {
      setLoading(false)
      return
    }
    let cancelled = false
    setLoading(true)
    setError(null)
    client
      .getProduct(handle, { marketId, locale })
      .then((response) => {
        if (!cancelled) setProduct(response.product)
      })
      .catch((errorValue: unknown) => {
        if (!cancelled) {
          const normalized = normalizeCommerceError(errorValue)
          setError(normalized)
          reportErrorRef.current(normalized, "catalog.product")
        }
      })
      .finally(() => {
        if (!cancelled) setLoading(false)
      })
    return () => {
      cancelled = true
    }
  }, [client, handle, marketId, locale, enabled, reloadToken])

  return {
    product,
    loading,
    error,
    reload,
  }
}

export function useOrder(orderId: string | null | undefined, options: { enabled?: boolean } = {}) {
  const { client, reportError } = useCommerce()
  const enabled = options.enabled !== false
  const queryKey = orderId ?? null
  const requestSequence = useRef(0)
  const [query, setQuery] = useState<{
    key: string | null
    enabled: boolean
    order: OrderDTO | null
    error: CommerceApiError | null
    loading: boolean
  }>({ key: null, enabled, order: null, error: null, loading: false })
  const [reloadToken, setReloadToken] = useState(0)
  const reportErrorRef = useRef(reportError)
  reportErrorRef.current = reportError
  const reload = useCallback(() => setReloadToken((token) => token + 1), [])

  // Invalidate in the render phase as soon as the identity changes, before any
  // effect runs. A late response is additionally rejected by sequence below.
  if (query.key !== queryKey || query.enabled !== enabled) {
    setQuery({
      key: queryKey,
      enabled,
      order: null,
      error: null,
      loading: enabled && Boolean(queryKey),
    })
  }

  useEffect(() => {
    if (!queryKey || !enabled) {
      requestSequence.current += 1
      setQuery((previous) => ({
        ...previous,
        order: null,
        error: null,
        loading: false,
      }))
      return
    }

    const sequence = ++requestSequence.current
    let active = true
    setQuery((previous) => ({
      key: queryKey,
      enabled,
      // Reloading the same order may keep its data visible until success;
      // changing identity already cleared it in render above.
      order: previous.key === queryKey ? previous.order : null,
      error: null,
      loading: true,
    }))

    client
      .getOrder(queryKey)
      .then((response) => {
        if (!active || sequence !== requestSequence.current) return
        setQuery({
          key: queryKey,
          enabled,
          order: response.order,
          error: null,
          loading: false,
        })
      })
      .catch((errorValue: unknown) => {
        if (!active || sequence !== requestSequence.current) return
        const normalized = normalizeCommerceError(errorValue)
        // A failed refresh must not continue showing the previous order.
        setQuery({ key: queryKey, enabled, order: null, error: normalized, loading: false })
        reportErrorRef.current(normalized, "orders.get")
      })

    return () => {
      active = false
    }
  }, [client, queryKey, enabled, reloadToken])

  const isCurrent = query.key === queryKey && query.enabled === enabled
  return {
    order: enabled && isCurrent ? query.order : null,
    error: enabled && isCurrent ? query.error : null,
    loading: enabled && Boolean(queryKey) && (!isCurrent || query.loading),
    reload,
  }
}

export function useOtp() {
  const { client } = useCommerce()
  const [challenge, setChallenge] = useState<OtpChallenge | null>(null)
  const request = useCommerceAction(
    "account.otp_request",
    (input: { email: string }, action) => client.requestAccountOtp(input, { action })
  )
  const verify = useCommerceAction(
    "account.otp_verify",
    (input: { challengeId: string; code: string; marketingOptIn?: boolean }, action) =>
      client.verifyAccountOtp(input, { action })
  )
  return {
    challenge,
    requestChallenge: async (email: string) => {
      const result = await request.execute({ email })
      setChallenge(result)
      return result
    },
    verify: verify.execute,
    requesting: request.loading,
    verifying: verify.loading,
    requestError: request.error,
    verifyError: verify.error,
    retryRequest: request.retry,
    retryVerify: verify.retry,
  }
}

export type { CustomerDTO, MarketDTO, OrderDTO, ProductDTO }
