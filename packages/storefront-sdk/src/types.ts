import type { InquiryChannel, SalesMode } from "@exportshop/tenant-config"

export interface StorefrontAddressInput {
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

export interface StorefrontCategoryDTO {
  id: string
  handle: string
  title: string
  description: string
  coverImage: string | null
  defaultSalesMode: SalesMode
  rank: number
}

export interface StorefrontVariantDTO {
  variantId: string
  sku: string
  title: string
  options: Record<string, string>
  price: number | null
  currencyCode: string
  taxInclusive: boolean
  availableQuantity: number | null
  inventoryStatus: "in_stock" | "low_stock" | "out_of_stock"
  purchasable: boolean
}

export interface StorefrontProductDTO {
  id: string
  handle: string
  externalRef: string | null
  title: string
  description: string
  thumbnail: string | null
  images: string[]
  categoryHandles: string[]
  salesMode: SalesMode
  allowedActions: Array<"add_to_cart" | "inquire" | "join_waitlist">
  currencyCode: string
  taxInclusive: boolean
  minPrice: number | null
  variants: StorefrontVariantDTO[]
}

export interface StorefrontCartLineDTO {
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

export interface StorefrontPaymentSessionDTO {
  sessionId: string
  providerId: string
  amountSnapshot: number
  currencyCode: string
  clientSecret: string
  status: "active" | "canceled"
}

export interface StorefrontCartDTO {
  id: string
  marketId: string
  locale: string
  currencyCode: string
  taxInclusive: boolean
  email: string | null
  shippingAddress: StorefrontAddressInput | null
  billingAddress: StorefrontAddressInput | null
  billingSameAsShipping: boolean
  marketingOptIn: boolean
  shippingOptionId: string | null
  shippingTotal: number
  taxTotal: number
  discountTotal: number
  itemSubtotal: number
  total: number
  items: StorefrontCartLineDTO[]
  activePaymentSession: StorefrontPaymentSessionDTO | null
  completedOrderId: string | null
}

export interface StorefrontOrderDTO {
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
  items: Array<{
    lineId: string
    variantId: string
    sku: string
    title: string
    quantity: number
    returnedQuantity: number
    unitPrice: number
  }>
  shippingAddress: Record<string, unknown>
  billingAddress: Record<string, unknown>
  createdAt: string
}

export interface StorefrontReturnDTO {
  id: string
  orderId: string
  lineId: string
  quantity: number
  reason: string
  status: "requested" | "approved" | "completed" | "canceled"
  createdAt: string
}

export interface HostBridgedUser {
  email: string
  externalUserId: string
}

export interface StorefrontUpstreamEngine {
  listCategories(params: { locale: string }): Promise<StorefrontCategoryDTO[]>
  getCategoryByHandle(params: {
    handle: string
    locale: string
  }): Promise<StorefrontCategoryDTO | null>
  listProducts(params: {
    marketId: string
    locale: string
    categoryHandle?: string
  }): Promise<StorefrontProductDTO[]>
  getProductByHandle(params: {
    handle: string
    marketId: string
    locale: string
  }): Promise<StorefrontProductDTO | null>

  getCart(cartId: string): Promise<StorefrontCartDTO | null>
  createCart(params: { marketId: string; locale: string }): Promise<StorefrontCartDTO>
  addCartItem(params: {
    cartId: string
    variantId: string
    quantity: number
  }): Promise<StorefrontCartDTO>
  setCartItemQuantity(params: {
    cartId: string
    lineId: string
    quantity: number
  }): Promise<StorefrontCartDTO>
  removeCartItem(params: {
    cartId: string
    lineId: string
  }): Promise<StorefrontCartDTO>

  setCheckoutAddresses(params: {
    cartId: string
    email: string
    shippingAddress: StorefrontAddressInput
    billingSameAsShipping?: boolean
    billingAddress?: StorefrontAddressInput
    marketingOptIn?: boolean
  }): Promise<StorefrontCartDTO>
  setShippingMethod(params: {
    cartId: string
    shippingOptionId: string
  }): Promise<StorefrontCartDTO>
  createOrReusePaymentSession(params: {
    cartId: string
    providerId: string
  }): Promise<StorefrontCartDTO>
  completeCheckout(params: {
    cartId: string
    paymentRef?: string
    customerId?: string | null
  }): Promise<StorefrontOrderDTO>

  getOrder(orderId: string): Promise<StorefrontOrderDTO | null>
  submitReturnRequest(params: {
    orderId: string
    lineId: string
    quantity: number
    reason: string
  }): Promise<{ returnRequest: StorefrontReturnDTO; reusedExisting: boolean }>

  submitWaitlist(params: {
    productHandle: string
    variantId: string
    email: string
    locale: string
  }): Promise<{ id: string; alreadyRegistered: boolean }>
  submitInquiry(params: {
    productHandle: string
    variantId: string
    channel: InquiryChannel
    contact: string
    locale: string
    pageUrl: string
  }): Promise<{ id: string; summaryText: string; redirectUrl: string; mergedExisting: boolean }>

  requestEmailOtp(params: {
    email: string
    locale: string
    purpose: "login" | "guest_order_lookup"
    orderId?: string
  }): Promise<{ challengeId: string; expiresAt: number }>
  verifyEmailOtp(params: {
    challengeId: string
    code: string
    countryCode?: string
    marketingOptIn?: boolean
    /** @internal Stable platform-internal attempt reference for safe retry. */
    attemptId?: string
  }): Promise<
    | {
        purpose: "login"
        customer: {
          id: string
          email: string
          emailVerified: boolean
          authProviders: string[]
          marketingOptIn: boolean
        }
        claimedOrderIds: string[]
      }
    | { purpose: "guest_order_lookup"; orderId: string; email: string }
  >
  authenticateVerifiedOAuthOrHostSso(params: {
    email: string
    provider: "google" | "apple" | "host_sso"
    externalUserId?: string
    countryCode?: string
    marketingOptIn?: boolean
  }): Promise<{
    customer: {
      id: string
      email: string
      emailVerified: boolean
      authProviders: string[]
      marketingOptIn: boolean
    }
    claimedOrderIds: string[]
  }>
  registerUnverifiedCustomer(params: {
    email: string
    countryCode?: string
    marketingOptIn?: boolean
  }): Promise<{
    id: string
    email: string
    emailVerified: boolean
    authProviders: string[]
    marketingOptIn: boolean
  }>
  claimGuestOrders(customerId: string): Promise<{ claimedOrderIds: string[] }>
  getCustomerProfile(customerId: string): Promise<{
    id: string
    email: string
    emailVerified: boolean
    authProviders: string[]
    marketingOptIn: boolean
    orders: StorefrontOrderDTO[]
  } | null>
}
