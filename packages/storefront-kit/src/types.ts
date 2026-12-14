/**
 * Structural copies of the public storefront-sdk DTOs.
 * This package intentionally has no workspace/server dependency.
 */

export type SalesMode = "online_purchase" | "inquiry" | "waitlist" | "showcase_only"
export type InquiryChannel = "email" | "whatsapp" | "wechat"
export type InventoryStatus = "in_stock" | "low_stock" | "out_of_stock"
export type ProductActionName = "add_to_cart" | "inquire" | "join_waitlist"

export interface AddressInput {
  firstName: string
  lastName: string
  address1: string
  address2?: string
  city: string
  province?: string
  postalCode: string
  countryCode: string
  phone?: string
  company?: string
}

export interface VariantDTO {
  variantId: string
  sku: string
  title: string
  options: Record<string, string>
  price: number | null
  currencyCode: string
  taxInclusive: boolean
  availableQuantity: number | null
  inventoryStatus: InventoryStatus
  purchasable: boolean
}

export interface ProductDTO {
  id: string
  handle: string
  externalRef?: string | null
  title: string
  description: string
  thumbnail?: string | null
  images?: string[]
  categoryHandles?: string[]
  salesMode: SalesMode
  allowedActions: ProductActionName[]
  currencyCode: string
  taxInclusive: boolean
  minPrice: number | null
  variants: VariantDTO[]
}

export interface CartLineDTO {
  id: string
  productId: string
  productHandle: string
  variantId: string
  sku: string
  title: string
  variantTitle: string
  quantity: number
  unitPrice: number
  subtotal: number
}

export interface PaymentSessionDTO {
  sessionId: string
  providerId: string
  amountSnapshot: number
  currencyCode: string
  clientSecret: string
  status: "active" | "canceled"
}

export interface CartDTO {
  id: string
  marketId: string
  locale: string
  currencyCode: string
  taxInclusive: boolean
  email: string | null
  shippingAddress: AddressInput | null
  billingAddress: AddressInput | null
  billingSameAsShipping: boolean
  marketingOptIn: boolean
  shippingOptionId: string | null
  shippingTotal: number
  taxTotal: number
  discountTotal: number
  itemSubtotal: number
  total: number
  items: CartLineDTO[]
  activePaymentSession: PaymentSessionDTO | null
  completedOrderId: string | null
}

export interface OrderItemDTO {
  lineId: string
  variantId: string
  sku: string
  title: string
  quantity: number
  returnedQuantity: number
  unitPrice: number
}

export interface OrderDTO {
  id: string
  cartId: string
  email: string
  customerId: string | null
  locale: string
  currencyCode: string
  totalAmount: number
  paymentStatus: "captured" | "awaiting_async_confirmation" | "refunded"
  fulfillmentStatus: "not_fulfilled" | "shipped" | "delivered"
  platformStatus: "confirmed" | "payment_received_pending_review" | "manual_hold"
  items: OrderItemDTO[]
  shippingAddress: Record<string, unknown>
  billingAddress: Record<string, unknown>
  createdAt: string
}

export interface ReturnDTO {
  id: string
  orderId: string
  lineId: string
  quantity: number
  reason: string
  status: "requested" | "approved" | "completed" | "canceled"
  createdAt: string
}

export interface CustomerDTO {
  id: string
  email: string
  emailVerified: boolean
  authProviders: string[]
  marketingOptIn: boolean
  orders?: OrderDTO[]
}

export interface MarketDTO {
  id: string
  name?: string
  currencyCode: string
  countries: string[]
  taxInclusive?: boolean
  requiresExplicitMarketingOptIn?: boolean
}

export interface MarketResponse {
  market: MarketDTO
  locale: string
  availableMarkets?: MarketDTO[]
  availableLocales?: string[]
  enabledPayments?: string[]
}

export interface Money {
  amount: number | null | undefined
  currencyCode: string | null | undefined
}

export interface ActionResult<T> {
  data: T | null
  error: CommerceApiErrorLike | null
  loading: boolean
}

export interface CommerceApiErrorLike {
  code: string
  message: string
  status?: number
}

export interface CheckoutAddressInput {
  email: string
  shippingAddress: AddressInput
  billingSameAsShipping: boolean
  billingAddress?: AddressInput
  marketingOptIn: boolean
}

export interface OtpChallenge {
  challengeId: string
  expiresAt: number
}

export type OtpVerification =
  | {
      purpose: "login"
      customer: CustomerDTO
      claimedOrderIds: string[]
    }
  | { purpose: "guest_order_lookup"; orderId: string; email: string }

export interface PaymentSessionHostInfo {
  cart: CartDTO
  paymentSession: PaymentSessionDTO | null
}

export interface CompleteCheckoutInput {
  paymentRef?: string
}

export interface InquiryInput {
  productHandle: string
  variantId: string
  channel: InquiryChannel
  contact: string
  locale?: string
  pageUrl?: string
}

export interface WaitlistInput {
  productHandle: string
  variantId: string
  email: string
  locale?: string
}

export interface ReturnInput {
  orderId: string
  lineId: string
  quantity: number
  reason: string
}

export interface ClassNameProps {
  className?: string
}

export interface HostCallbacks {
  onError?: (error: CommerceApiErrorLike, context?: string) => void
  onSuccess?: (result: unknown, context?: string) => void
}
