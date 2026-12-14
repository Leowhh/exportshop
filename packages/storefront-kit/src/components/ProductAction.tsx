import { useEffect, useMemo, useState } from "react"
import { useCommerce } from "../commerce.js"
import { cx } from "../format.js"
import { useCommerceAction, useProduct } from "../hooks/index.js"
import type { CartDTO, ProductDTO, VariantDTO } from "../types.js"
import { InquiryButton, type InquiryButtonProps } from "./InquiryButton.js"
import { WaitlistForm, type WaitlistFormProps } from "./WaitlistForm.js"
import {
  Button,
  ErrorNotice,
  LoadingNotice,
  Price,
  QuantityControl,
  Select,
  Text,
} from "./ui.js"

export interface ProductActionProps {
  product?: ProductDTO | null
  productHandle?: string
  /** Catalog/transaction market for this widget; a non-empty other-market bag is rejected by the BFF. */
  marketId?: string
  /** Optional catalog locale override. */
  locale?: string
  initialVariantId?: string
  variantId?: string
  onVariantChange?: (variant: VariantDTO) => void
  quantity?: number
  defaultQuantity?: number
  onQuantityChange?: (quantity: number) => void
  onAdded?: (cart: CartDTO) => void
  onSuccess?: (result: unknown, context: string) => void
  onError?: (error: unknown, context: string) => void
  onOpenCart?: () => void
  className?: string
  showPrice?: boolean
  showQuantity?: boolean
  showVariantSelector?: boolean
  addLabel?: string
  inquiryProps?: Partial<InquiryButtonProps>
  waitlistProps?: Partial<WaitlistFormProps>
}

type ResolvedAction = "add_to_cart" | "inquire" | "join_waitlist" | "showcase_only"

const STOCK_LABELS: Record<string, string> = {
  in_stock: "In stock",
  low_stock: "Low stock — order soon",
  out_of_stock: "Out of stock",
  unavailable: "Currently unavailable",
}

function variantIsPurchasable(variant: VariantDTO | undefined): boolean {
  return Boolean(
    variant &&
      variant.purchasable &&
      variant.price !== null &&
      variant.inventoryStatus !== "out_of_stock"
  )
}

function resolveAction(product: ProductDTO, variant: VariantDTO | undefined): ResolvedAction {
  if (!variant) return "showcase_only"
  if (product.salesMode === "showcase_only") return "showcase_only"
  if (product.salesMode === "inquiry") {
    return product.allowedActions.includes("inquire") ? "inquire" : "showcase_only"
  }
  if (product.salesMode === "waitlist") {
    return product.allowedActions.includes("join_waitlist") ? "join_waitlist" : "showcase_only"
  }

  const canAdd = product.allowedActions.includes("add_to_cart")
  const canInquire = product.allowedActions.includes("inquire")
  const canWaitlist = product.allowedActions.includes("join_waitlist")
  const purchasable = variantIsPurchasable(variant)

  if (canAdd && purchasable) return "add_to_cart"
  // Missing prices must safely degrade to inquiry before restock capture.
  if (canInquire && variant.price === null) return "inquire"
  if (canWaitlist && (variant.inventoryStatus === "out_of_stock" || !variant.purchasable)) {
    return "join_waitlist"
  }
  if (canInquire && !variant.purchasable) return "inquire"
  if (canWaitlist) return "join_waitlist"
  if (canInquire) return "inquire"
  return "showcase_only"
}

export function ProductAction({
  product: suppliedProduct,
  productHandle,
  marketId,
  locale,
  initialVariantId,
  variantId: controlledVariantId,
  onVariantChange,
  quantity: controlledQuantity,
  defaultQuantity = 1,
  onQuantityChange,
  onAdded,
  onSuccess,
  onError,
  onOpenCart,
  className,
  showPrice = true,
  showQuantity = true,
  showVariantSelector = true,
  addLabel = "Add to shopping bag",
  inquiryProps,
  waitlistProps,
}: ProductActionProps) {
  const commerce = useCommerce()
  const handle = suppliedProduct?.handle ?? productHandle ?? null
  const catalog = useProduct(
    handle,
    { ...(marketId ? { marketId } : {}), ...(locale ? { locale } : {}) },
    { enabled: !suppliedProduct && Boolean(handle) }
  )
  const product = suppliedProduct ?? catalog.product
  const [internalVariantId, setInternalVariantId] = useState(
    controlledVariantId ?? initialVariantId ?? ""
  )
  const [internalQuantity, setInternalQuantity] = useState(defaultQuantity)
  const quantity = controlledQuantity ?? internalQuantity

  const variants = product?.variants ?? []
  const selectedVariant =
    variants.find((variant) => variant.variantId === (controlledVariantId ?? internalVariantId)) ??
    variants[0]

  useEffect(() => {
    if (!product) return
    const currentId = controlledVariantId ?? internalVariantId
    if (!variants.some((variant) => variant.variantId === currentId) && variants[0]) {
      setInternalVariantId(variants[0].variantId)
    }
  }, [product, variants, controlledVariantId, internalVariantId])

  const optionNames = useMemo(() => {
    const names: string[] = []
    for (const variant of variants) {
      for (const name of Object.keys(variant.options ?? {})) {
        if (!names.includes(name)) names.push(name)
      }
    }
    return names
  }, [variants])

  const addToCart = useCommerceAction(
    "cart.add_item",
    async (input: {
      variantId: string
      quantity: number
      marketId?: string
      locale?: string
    }, action) => {
      const response = await commerce.client.addCartItem(input, { action })
      commerce.setCart(response.cart)
      return response
    },
    {
      onSuccess: (response) => {
        onAdded?.(response.cart)
        onSuccess?.(response, "cart.add_item")
        onOpenCart?.()
      },
      onError: (error) => onError?.(error, "cart.add_item"),
    }
  )

  function selectVariant(next: VariantDTO) {
    if (controlledVariantId === undefined) setInternalVariantId(next.variantId)
    onVariantChange?.(next)
  }

  function selectOption(name: string, value: string) {
    if (!selectedVariant) return
    const nextOptions = { ...selectedVariant.options, [name]: value }
    const match =
      variants.find((variant) =>
        Object.entries(nextOptions).every(([key, candidate]) => variant.options?.[key] === candidate)
      ) ??
      variants.find((variant) => variant.options?.[name] === value)
    if (match) selectVariant(match)
  }

  function updateQuantity(next: number) {
    if (controlledQuantity === undefined) setInternalQuantity(next)
    onQuantityChange?.(next)
  }

  if (!suppliedProduct && catalog.loading) return <LoadingNotice>Loading product availability…</LoadingNotice>
  if (!suppliedProduct && catalog.error) {
    return (
      <ErrorNotice
        error={catalog.error}
        onRetry={catalog.reload}
        retryLabel="Reload product"
      />
    )
  }
  if (!product) {
    return <Text tone="muted">Product information is unavailable.</Text>
  }

  const action = resolveAction(product, selectedVariant)
  const stockState = !selectedVariant
    ? "unavailable"
    : selectedVariant.purchasable === false && selectedVariant.inventoryStatus !== "out_of_stock"
      ? "unavailable"
      : selectedVariant.inventoryStatus
  const displayPrice = selectedVariant?.price ?? product.minPrice
  const currency = selectedVariant?.currencyCode ?? product.currencyCode
  const contact = inquiryProps?.contact
  const waitlistEmail = waitlistProps?.email

  return (
    <div className={cx("es-product-action", className)} data-es-sales-mode={product.salesMode}>
      {showPrice ? (
        <div className="es-product-price-row">
          <Price amount={displayPrice} currencyCode={currency} />
          {product.taxInclusive ? <Text tone="muted">Tax included</Text> : null}
        </div>
      ) : null}

      {showVariantSelector && variants.length > 1 ? (
        <div className="es-options">
          {optionNames.length > 0
            ? optionNames.map((name) => {
                const values = [
                  ...new Set(
                    variants
                      .map((variant) => variant.options?.[name])
                      .filter((value): value is string => Boolean(value))
                  ),
                ]
                return (
                  <label className="es-field" key={name}>
                    <span className="es-label">{name}</span>
                    <Select
                      value={selectedVariant?.options?.[name] ?? ""}
                      onChange={(event) => selectOption(name, event.target.value)}
                      aria-label={name}
                    >
                      {values.map((value) => (
                        <option key={value} value={value}>
                          {value}
                        </option>
                      ))}
                    </Select>
                  </label>
                )
              })
            : (
              <label className="es-field">
                <span className="es-label">Option</span>
                <Select
                  value={selectedVariant?.variantId ?? ""}
                  onChange={(event) => {
                    const match = variants.find((variant) => variant.variantId === event.target.value)
                    if (match) selectVariant(match)
                  }}
                  aria-label="Product variant"
                >
                  {variants.map((variant) => (
                    <option key={variant.variantId} value={variant.variantId}>
                      {variant.title || variant.sku}
                    </option>
                  ))}
                </Select>
              </label>
            )}
        </div>
      ) : null}

      <div className="es-stock-row" data-es-inventory={stockState}>
        <span className={cx("es-stock-dot", `es-stock-${stockState}`)} aria-hidden="true" />
        <Text tone={stockState === "out_of_stock" || stockState === "unavailable" ? "danger" : stockState === "low_stock" ? undefined : "success"}>
          {STOCK_LABELS[stockState] ?? STOCK_LABELS.unavailable}
        </Text>
        {selectedVariant?.sku ? <Text tone="muted">SKU {selectedVariant.sku}</Text> : null}
      </div>

      <ErrorNotice
        error={addToCart.error}
        onRetry={() => void addToCart.retry().catch(() => undefined)}
      />

      {action === "add_to_cart" ? (
        <div className="es-add-row">
          {showQuantity ? (
            <QuantityControl
              value={quantity}
              min={1}
              max={Math.max(1, Math.min(99, selectedVariant?.availableQuantity ?? 99))}
              onChange={updateQuantity}
              label={product.title}
              disabled={addToCart.loading}
            />
          ) : null}
          <Button
            className="es-button-primary es-add-button"
            disabled={!variantIsPurchasable(selectedVariant) || addToCart.loading}
            onClick={() => {
              if (!selectedVariant) return
              void addToCart
                .execute({
                  variantId: selectedVariant.variantId,
                  quantity,
                  ...(marketId ? { marketId } : {}),
                  ...(locale ? { locale } : {}),
                })
                .catch(() => undefined)
            }}
          >
            {addToCart.loading ? "Adding…" : addLabel}
          </Button>
        </div>
      ) : null}

      {action === "inquire" && selectedVariant ? (
        <InquiryButton
          {...inquiryProps}
          productHandle={product.handle}
          variantId={selectedVariant.variantId}
          contact={contact}
          onSuccess={(result) => {
            inquiryProps?.onSuccess?.(result)
            onSuccess?.(result, "inquiry.submit")
          }}
          onError={(error) => {
            inquiryProps?.onError?.(error)
            onError?.(error, "inquiry.submit")
          }}
        />
      ) : null}

      {action === "join_waitlist" && selectedVariant ? (
        <WaitlistForm
          {...waitlistProps}
          productHandle={product.handle}
          variantId={selectedVariant.variantId}
          email={waitlistEmail}
          onSuccess={(result) => {
            waitlistProps?.onSuccess?.(result)
            onSuccess?.(result, "waitlist.register")
          }}
          onError={(error) => {
            waitlistProps?.onError?.(error)
            onError?.(error, "waitlist.register")
          }}
        />
      ) : null}

      {action === "showcase_only" ? (
        <Text tone="muted">
          {product.salesMode === "showcase_only"
            ? "View only"
            : "This product is currently unavailable for online actions."}
        </Text>
      ) : null}

      {addToCart.data ? (
        <Text tone="success" className="es-added-message">
          Added to your shopping bag.
        </Text>
      ) : null}
    </div>
  )
}
