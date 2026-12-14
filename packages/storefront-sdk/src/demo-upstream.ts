import crypto from "node:crypto"
import {
  BusinessLockManager,
  CartCompletionOrchestrator,
  ExternalOperationLedger,
  ImmutableOrderSnapshotStore,
  InquiryLeadService,
  OutboxService,
  OverseasAccountService,
  PlatformError,
  WaitlistService,
  resolveEffectiveSalesMode,
} from "@exportshop/commerce-core"
import {
  normalizeMajorCurrencyAmount,
  requiresExplicitMarketingOptIn,
  type InquiryChannel,
  type SalesMode,
  type TenantConfig,
} from "@exportshop/tenant-config"
import type {
  StorefrontAddressInput,
  StorefrontCartDTO,
  StorefrontCategoryDTO,
  StorefrontOrderDTO,
  StorefrontProductDTO,
  StorefrontReturnDTO,
  StorefrontUpstreamEngine,
} from "./types.js"

interface SeedCategory {
  id: string
  handle: string
  translations: Record<string, { title: string; description: string }>
  coverImage: string | null
  defaultSalesMode: SalesMode
  rank: number
}

interface SeedProduct {
  id: string
  handle: string
  externalRef: string | null
  categoryHandles: string[]
  salesMode?: SalesMode
  published: boolean
  translations: Record<string, { title: string; description: string }>
  thumbnail: string | null
  images: string[]
  variants: Array<{
    variantId: string
    sku: string
    title: string
    options: Record<string, string>
    pricesByCurrency: Record<string, number>
    stock: number
  }>
}

const DEFAULT_DEMO_CATEGORIES: SeedCategory[] = [
  {
    id: "cat_essentials",
    handle: "essentials",
    translations: {
      en: {
        title: "Everyday Objects",
        description: "Ready-to-ship architectural objects for daily use.",
      },
      zh: {
        title: "日常器物",
        description: "现货直发的现代建筑感生活器物。",
      },
    },
    coverImage: "/demo/cat-essentials.jpg",
    defaultSalesMode: "online_purchase",
    rank: 1,
  },
  {
    id: "cat_bespoke",
    handle: "bespoke",
    translations: {
      en: {
        title: "Bespoke Commissions",
        description: "Made-to-order collectible pieces via private consultation.",
      },
      zh: {
        title: "高定私洽",
        description: "按需定制的收藏级作品，支持专属顾问询价。",
      },
    },
    coverImage: "/demo/cat-bespoke.jpg",
    defaultSalesMode: "inquiry",
    rank: 2,
  },
  {
    id: "cat_editions",
    handle: "limited-editions",
    translations: {
      en: {
        title: "Limited Editions",
        description: "Small-batch releases with restock notifications.",
      },
      zh: {
        title: "限量发售",
        description: "小批量发售系列，支持缺货到货通知登记。",
      },
    },
    coverImage: "/demo/cat-editions.jpg",
    defaultSalesMode: "waitlist",
    rank: 3,
  },
  {
    id: "cat_archive",
    handle: "archive",
    translations: {
      en: {
        title: "Exhibition Archive",
        description: "Museum & gallery archive works on display.",
      },
      zh: {
        title: "典藏档案",
        description: "展览馆藏非卖展品陈列。",
      },
    },
    coverImage: "/demo/cat-archive.jpg",
    defaultSalesMode: "showcase_only",
    rank: 4,
  },
]

const DEFAULT_DEMO_PRODUCTS: SeedProduct[] = [
  {
    id: "prod_lamp_01",
    handle: "travertine-desk-lamp",
    externalRef: "atelier-lamp-01",
    categoryHandles: ["essentials"],
    published: true,
    translations: {
      en: {
        title: "Travertine Monolith Lamp",
        description: "Hand-honed Italian travertine desk lamp with warm dimmable LED.",
      },
      zh: {
        title: "洞石方碑台灯",
        description: "手工打磨意大利天然洞石台灯，无极暖光调光。",
      },
    },
    thumbnail: "/demo/lamp-thumb.jpg",
    images: ["/demo/lamp-1.jpg", "/demo/lamp-2.jpg"],
    variants: [
      {
        variantId: "var_lamp_standard",
        sku: "AT-LAMP-STD",
        title: "220V / 110V Universal · Natural Stone",
        options: { Finish: "Natural Stone" },
        pricesByCurrency: { usd: 280, eur: 260, gbp: 225, jpy: 42000 },
        stock: 8,
      },
      {
        variantId: "var_lamp_last_one",
        sku: "AT-LAMP-BRASS",
        title: "Aged Brass Edition",
        options: { Finish: "Aged Brass" },
        pricesByCurrency: { usd: 340, eur: 315, gbp: 275, jpy: 51000 },
        stock: 1,
      },
    ],
  },
  {
    id: "prod_table_bespoke",
    handle: "monolith-dining-table",
    externalRef: "atelier-table-01",
    categoryHandles: ["bespoke"],
    published: true,
    translations: {
      en: {
        title: "Solid Walnut Architectural Table",
        description: "Custom dimensions from 2.2m to 3.6m, crafted to order.",
      },
      zh: {
        title: "北美黑胡桃木建筑长桌",
        description: "支持 2.2 米至 3.6 米尺寸定制，私洽排期制作。",
      },
    },
    thumbnail: "/demo/table-thumb.jpg",
    images: ["/demo/table-1.jpg"],
    variants: [
      {
        variantId: "var_table_custom",
        sku: "AT-TBL-CUSTOM",
        title: "Bespoke Size",
        options: { Size: "Custom" },
        pricesByCurrency: {},
        stock: 0,
      },
    ],
  },
  {
    id: "prod_vessel_waitlist",
    handle: "cast-bronze-vessel-04",
    externalRef: "atelier-vessel-04",
    categoryHandles: ["limited-editions"],
    salesMode: "waitlist",
    published: true,
    translations: {
      en: {
        title: "Cast Bronze Vessel No. 04",
        description: "Batch 01 sold out. Register for Batch 02 restock notification.",
      },
      zh: {
        title: "青铜铸造器皿 04 号",
        description: "首批已售罄，登记邮箱以获取第二批补货通知。",
      },
    },
    thumbnail: "/demo/vessel-thumb.jpg",
    images: ["/demo/vessel-1.jpg"],
    variants: [
      {
        variantId: "var_vessel_04",
        sku: "AT-VSL-04",
        title: "Patina Bronze",
        options: { Edition: "Batch 02" },
        pricesByCurrency: { usd: 490, eur: 460, gbp: 395, jpy: 74000 },
        stock: 0,
      },
    ],
  },
  {
    id: "prod_sculpture_archive",
    handle: "basalt-study-2024",
    externalRef: "archive-2024-01",
    categoryHandles: ["archive"],
    salesMode: "showcase_only",
    published: true,
    translations: {
      en: {
        title: "Basalt Equilibrium Study (2024)",
        description: "Permanent collection archive piece. Not for sale.",
      },
      zh: {
        title: "玄武岩平衡习作（2024）",
        description: "永久馆藏档案作品，仅作展示。",
      },
    },
    thumbnail: "/demo/basalt-thumb.jpg",
    images: ["/demo/basalt-1.jpg"],
    variants: [
      {
        variantId: "var_basalt_archive",
        sku: "ARC-2024-01",
        title: "Unique Piece",
        options: { Edition: "1 of 1" },
        pricesByCurrency: {},
        stock: 0,
      },
    ],
  },
]

const SHIPPING_RATES_BY_CURRENCY: Record<string, Record<string, number>> = {
  ship_standard: { usd: 15, eur: 12, gbp: 10, jpy: 1800 },
  ship_express: { usd: 35, eur: 30, gbp: 25, jpy: 4500 },
}

export class DemoAtelierUpstreamEngine implements StorefrontUpstreamEngine {
  public readonly locks = new BusinessLockManager()
  public readonly outbox = new OutboxService()
  public readonly snapshots = new ImmutableOrderSnapshotStore()
  public readonly externalLedger = new ExternalOperationLedger()
  public readonly cartOrchestrator = new CartCompletionOrchestrator(
    this.locks,
    this.snapshots,
    this.outbox,
    this.externalLedger
  )
  public readonly inquiries = new InquiryLeadService()
  public readonly waitlist = new WaitlistService(this.outbox)
  public readonly accounts = new OverseasAccountService(
    this.outbox,
    this.cartOrchestrator
  )

  private readonly categories: SeedCategory[] = structuredClone(DEFAULT_DEMO_CATEGORIES)
  private readonly products: SeedProduct[] = structuredClone(DEFAULT_DEMO_PRODUCTS)
  private readonly carts = new Map<string, StorefrontCartDTO>()
  private readonly orders = new Map<string, StorefrontOrderDTO>()
  private readonly returns = new Map<string, StorefrontReturnDTO>()
  public lastIssuedOtpCodeForTest: string | null = null

  constructor(private readonly tenant: TenantConfig) {}

  private resolveMarket(marketId: string) {
    const found =
      this.tenant.markets.find((m) => m.id === marketId) ??
      this.tenant.markets[0]!
    return found
  }

  private pickTranslation(
    map: Record<string, { title: string; description: string }>,
    locale: string
  ): { title: string; description: string } {
    const lang = locale.trim().toLowerCase()
    return (
      map[lang] ??
      map[this.tenant.locales[0] ?? "en"] ??
      Object.values(map)[0]!
    )
  }

  async listCategories(params: { locale: string }): Promise<StorefrontCategoryDTO[]> {
    return [...this.categories]
      .sort((a, b) => a.rank - b.rank)
      .map((c) => {
        const t = this.pickTranslation(c.translations, params.locale)
        return {
          id: c.id,
          handle: c.handle,
          title: t.title,
          description: t.description,
          coverImage: c.coverImage,
          defaultSalesMode: c.defaultSalesMode,
          rank: c.rank,
        }
      })
  }

  async getCategoryByHandle(params: {
    handle: string
    locale: string
  }): Promise<StorefrontCategoryDTO | null> {
    const all = await this.listCategories({ locale: params.locale })
    return all.find((c) => c.handle === params.handle) ?? null
  }

  private mapSeedProduct(p: SeedProduct, marketId: string, locale: string): StorefrontProductDTO {
    const market = this.resolveMarket(marketId)
    const currency = market.currency.toLowerCase()
    const catDefaults = p.categoryHandles
      .map((ch) => this.categories.find((c) => c.handle === ch)?.defaultSalesMode)
      .filter(Boolean)

    const variants = p.variants.map((v) => {
      const rawPrice = v.pricesByCurrency[currency]
      const price =
        rawPrice !== undefined
          ? normalizeMajorCurrencyAmount(rawPrice, currency)
          : null
      const inventoryStatus =
        v.stock <= 0 ? "out_of_stock" : v.stock <= 3 ? "low_stock" : "in_stock"
      return {
        variantId: v.variantId,
        sku: v.sku,
        title: v.title,
        options: { ...v.options },
        price,
        currencyCode: currency,
        taxInclusive: market.tax.inclusive,
        availableQuantity: v.stock,
        inventoryStatus: inventoryStatus as "in_stock" | "low_stock" | "out_of_stock",
        purchasable: price !== null && v.stock > 0,
      }
    })

    const pricedValues = variants
      .map((v) => v.price)
      .filter((v): v is number => v !== null)
    const minPrice = pricedValues.length > 0 ? Math.min(...pricedValues) : null

    const resolvedMode = resolveEffectiveSalesMode({
      productSalesMode: p.salesMode ?? null,
      categoryDefaultSalesModels: catDefaults,
      hasValidPrice: minPrice !== null,
    })

    const t = this.pickTranslation(p.translations, locale)

    return {
      id: p.id,
      handle: p.handle,
      externalRef: p.externalRef,
      title: t.title,
      description: t.description,
      thumbnail: p.thumbnail,
      images: [...p.images],
      categoryHandles: [...p.categoryHandles],
      salesMode: resolvedMode.effectiveMode,
      allowedActions: resolvedMode.allowedActions,
      currencyCode: currency,
      taxInclusive: market.tax.inclusive,
      minPrice,
      variants,
    }
  }

  async listProducts(params: {
    marketId: string
    locale: string
    categoryHandle?: string
  }): Promise<StorefrontProductDTO[]> {
    return this.products
      .filter((p) => p.published)
      .filter(
        (p) =>
          !params.categoryHandle ||
          p.categoryHandles.includes(params.categoryHandle)
      )
      .map((p) => this.mapSeedProduct(p, params.marketId, params.locale))
  }

  async getProductByHandle(params: {
    handle: string
    marketId: string
    locale: string
  }): Promise<StorefrontProductDTO | null> {
    const found = this.products.find(
      (p) => p.published && p.handle === params.handle
    )
    return found ? this.mapSeedProduct(found, params.marketId, params.locale) : null
  }

  private recalculateCart(cart: StorefrontCartDTO): StorefrontCartDTO {
    const currency = cart.currencyCode
    const itemSubtotal = normalizeMajorCurrencyAmount(
      cart.items.reduce(
        (acc, it) =>
          acc + normalizeMajorCurrencyAmount(it.unitPrice * it.quantity, currency),
        0
      ),
      currency
    )
    const shippingRate = cart.shippingOptionId
      ? SHIPPING_RATES_BY_CURRENCY[cart.shippingOptionId]?.[currency] ?? 0
      : 0
    const shippingTotal =
      cart.items.length > 0
        ? normalizeMajorCurrencyAmount(shippingRate, currency)
        : 0

    // US tax-exclusive adds 8% sales tax at checkout once US address is set; EU/UK/JP are tax-inclusive
    const taxTotal =
      !cart.taxInclusive && cart.shippingAddress
        ? normalizeMajorCurrencyAmount(itemSubtotal * 0.08, currency)
        : 0

    const total = normalizeMajorCurrencyAmount(
      itemSubtotal + shippingTotal + taxTotal - cart.discountTotal,
      currency
    )

    cart.itemSubtotal = itemSubtotal
    cart.shippingTotal = shippingTotal
    cart.taxTotal = taxTotal
    cart.total = total
    return cart
  }

  async getCart(cartId: string): Promise<StorefrontCartDTO | null> {
    const found = this.carts.get(cartId)
    if (!found || found.completedOrderId) return null
    return structuredClone(found)
  }

  async createCart(params: {
    marketId: string
    locale: string
  }): Promise<StorefrontCartDTO> {
    const market = this.resolveMarket(params.marketId)
    const cart: StorefrontCartDTO = {
      id: `cart_${crypto.randomUUID()}`,
      marketId: market.id,
      locale: params.locale,
      currencyCode: market.currency.toLowerCase(),
      taxInclusive: market.tax.inclusive,
      email: null,
      shippingAddress: null,
      billingAddress: null,
      billingSameAsShipping: true,
      marketingOptIn: false,
      shippingOptionId: null,
      shippingTotal: 0,
      taxTotal: 0,
      discountTotal: 0,
      itemSubtotal: 0,
      total: 0,
      items: [],
      activePaymentSession: null,
      completedOrderId: null,
    }
    this.carts.set(cart.id, cart)
    return structuredClone(cart)
  }

  private findProductVariant(variantId: string) {
    for (const p of this.products) {
      const v = p.variants.find((item) => item.variantId === variantId)
      if (v) return { product: p, variant: v }
    }
    return null
  }

  async addCartItem(params: {
    cartId: string
    variantId: string
    quantity: number
  }): Promise<StorefrontCartDTO> {
    return this.locks.withLocks([`cart:${params.cartId}`], async () => {
      const cart = this.carts.get(params.cartId)
      if (!cart || cart.completedOrderId) {
        throw new PlatformError("PRODUCT_UNAVAILABLE", "Active cart not found.", 404)
      }

      const found = this.findProductVariant(params.variantId)
      if (!found) {
        throw new PlatformError(
          "VARIANT_NOT_FOUND",
          `Variant "${params.variantId}" does not exist.`,
          404
        )
      }

      const mapped = this.mapSeedProduct(found.product, cart.marketId, cart.locale)
      if (!found.product.published || mapped.salesMode !== "online_purchase") {
        throw new PlatformError(
          "PRODUCT_UNAVAILABLE",
          `Product "${found.product.handle}" cannot be purchased online (mode: ${mapped.salesMode}).`,
          409
        )
      }

      const mappedVar = mapped.variants.find((v) => v.variantId === params.variantId)!
      if (mappedVar.price === null) {
        throw new PlatformError(
          "PRODUCT_UNAVAILABLE",
          `Variant "${params.variantId}" has no price in ${cart.currencyCode.toUpperCase()}.`,
          409
        )
      }

      const existingLine = cart.items.find((it) => it.variantId === params.variantId)
      const nextQty = (existingLine?.quantity ?? 0) + params.quantity
      if (found.variant.stock < nextQty) {
        throw new PlatformError(
          "INSUFFICIENT_INVENTORY",
          `Insufficient stock for SKU ${found.variant.sku}. Available: ${found.variant.stock}.`,
          409
        )
      }

      if (existingLine) {
        existingLine.quantity = nextQty
        existingLine.subtotal = normalizeMajorCurrencyAmount(
          existingLine.unitPrice * nextQty,
          cart.currencyCode
        )
      } else {
        cart.items.push({
          id: `line_${crypto.randomUUID()}`,
          productId: found.product.id,
          productHandle: found.product.handle,
          variantId: found.variant.variantId,
          sku: found.variant.sku,
          title: mapped.title,
          variantTitle: found.variant.title,
          quantity: params.quantity,
          unitPrice: mappedVar.price,
          subtotal: normalizeMajorCurrencyAmount(
            mappedVar.price * params.quantity,
            cart.currencyCode
          ),
        })
      }

      this.recalculateCart(cart)
      return structuredClone(cart)
    })
  }

  /**
   * Scenario I-01: Quantity update strictly uses "set to N" semantics (not "+N").
   */
  async setCartItemQuantity(params: {
    cartId: string
    lineId: string
    quantity: number
  }): Promise<StorefrontCartDTO> {
    return this.locks.withLocks([`cart:${params.cartId}`], async () => {
      const cart = this.carts.get(params.cartId)
      if (!cart || cart.completedOrderId) {
        throw new PlatformError("PRODUCT_UNAVAILABLE", "Active cart not found.", 404)
      }

      const idx = cart.items.findIndex((it) => it.id === params.lineId)
      if (idx < 0) {
        throw new PlatformError("VARIANT_NOT_FOUND", "Cart line item not found.", 404)
      }

      if (params.quantity === 0) {
        cart.items.splice(idx, 1)
        this.recalculateCart(cart)
        return structuredClone(cart)
      }

      const line = cart.items[idx]!
      const found = this.findProductVariant(line.variantId)
      if (!found || found.variant.stock < params.quantity) {
        throw new PlatformError(
          "INSUFFICIENT_INVENTORY",
          "Requested quantity exceeds available inventory.",
          409
        )
      }

      line.quantity = params.quantity
      line.subtotal = normalizeMajorCurrencyAmount(
        line.unitPrice * params.quantity,
        cart.currencyCode
      )
      this.recalculateCart(cart)
      return structuredClone(cart)
    })
  }

  async removeCartItem(params: {
    cartId: string
    lineId: string
  }): Promise<StorefrontCartDTO> {
    return this.setCartItemQuantity({ ...params, quantity: 0 })
  }

  async setCheckoutAddresses(params: {
    cartId: string
    email: string
    shippingAddress: StorefrontAddressInput
    billingSameAsShipping?: boolean
    billingAddress?: StorefrontAddressInput
    marketingOptIn?: boolean
  }): Promise<StorefrontCartDTO> {
    return this.locks.withLocks([`cart:${params.cartId}`], async () => {
      const cart = this.carts.get(params.cartId)
      if (!cart || cart.completedOrderId) {
        throw new PlatformError("PRODUCT_UNAVAILABLE", "Active cart not found.", 404)
      }

      const market = this.resolveMarket(cart.marketId)
      const shipCountry = params.shippingAddress.countryCode.trim().toLowerCase()
      if (!market.countries.map((c) => c.toLowerCase()).includes(shipCountry)) {
        throw new PlatformError(
          "SHIPPING_UNAVAILABLE",
          `Country "${shipCountry.toUpperCase()}" is not served in market "${market.id}".`,
          422
        )
      }

      const sameAsShipping = params.billingSameAsShipping !== false
      const resolvedBilling = sameAsShipping
        ? { ...params.shippingAddress }
        : params.billingAddress ?? { ...params.shippingAddress }

      // GDPR / CASL safeguard: EU/UK/CA require explicit boolean true opt-in
      const strictOptIn = requiresExplicitMarketingOptIn(
        shipCountry,
        this.tenant.compliance?.explicitMarketingOptInCountries
      )
      const optedIn = strictOptIn
        ? params.marketingOptIn === true
        : Boolean(params.marketingOptIn)

      cart.email = params.email.trim().toLowerCase()
      cart.shippingAddress = { ...params.shippingAddress, countryCode: shipCountry }
      cart.billingSameAsShipping = sameAsShipping
      cart.billingAddress = resolvedBilling
      cart.marketingOptIn = optedIn

      this.recalculateCart(cart)
      return structuredClone(cart)
    })
  }

  async setShippingMethod(params: {
    cartId: string
    shippingOptionId: string
  }): Promise<StorefrontCartDTO> {
    return this.locks.withLocks([`cart:${params.cartId}`], async () => {
      const cart = this.carts.get(params.cartId)
      if (!cart || cart.completedOrderId) {
        throw new PlatformError("PRODUCT_UNAVAILABLE", "Active cart not found.", 404)
      }
      if (!SHIPPING_RATES_BY_CURRENCY[params.shippingOptionId]) {
        throw new PlatformError(
          "SHIPPING_UNAVAILABLE",
          `Shipping option "${params.shippingOptionId}" is unavailable.`,
          422
        )
      }
      cart.shippingOptionId = params.shippingOptionId
      this.recalculateCart(cart)
      return structuredClone(cart)
    })
  }

  /**
   * Scenario I-03 & I-04:
   * - Reuses active payment session when same provider & amount match;
   * - Cancels prior session when switching payment providers;
   * - Freezes `amountSnapshot` on session creation.
   */
  async createOrReusePaymentSession(params: {
    cartId: string
    providerId: string
  }): Promise<StorefrontCartDTO> {
    return this.locks.withLocks([`cart:${params.cartId}`], async () => {
      const cart = this.carts.get(params.cartId)
      if (!cart || cart.completedOrderId) {
        throw new PlatformError("PRODUCT_UNAVAILABLE", "Active cart not found.", 404)
      }
      if (cart.items.length === 0) {
        throw new PlatformError("PRODUCT_UNAVAILABLE", "Cannot pay for an empty cart.", 409)
      }

      const provider = params.providerId.trim().toLowerCase()
      if (!this.tenant.payments.map((p) => p.toLowerCase()).includes(provider)) {
        throw new PlatformError(
          "PAYMENT_PROVIDER_UNAVAILABLE",
          `Payment provider "${provider}" is not enabled for this tenant.`,
          503
        )
      }

      this.recalculateCart(cart)

      if (
        cart.activePaymentSession &&
        cart.activePaymentSession.status === "active" &&
        cart.activePaymentSession.providerId === provider &&
        cart.activePaymentSession.amountSnapshot === cart.total
      ) {
        return structuredClone(cart)
      }

      const sessionId = `ps_${provider}_${crypto.randomUUID()}`
      cart.activePaymentSession = {
        sessionId,
        providerId: provider,
        amountSnapshot: cart.total,
        currencyCode: cart.currencyCode,
        clientSecret: `cs_${provider}_${sessionId}`,
        status: "active",
      }

      return structuredClone(cart)
    })
  }

  async completeCheckout(params: {
    cartId: string
    paymentRef?: string
    customerId?: string | null
  }): Promise<StorefrontOrderDTO> {
    const cart = this.carts.get(params.cartId)
    if (!cart) {
      throw new PlatformError("PRODUCT_UNAVAILABLE", "Cart not found.", 404)
    }

    if (cart.completedOrderId) {
      const existingOrd = this.orders.get(cart.completedOrderId)
      if (existingOrd) return structuredClone(existingOrd)
    }

    if (!cart.email || !cart.shippingAddress || !cart.shippingOptionId) {
      throw new PlatformError(
        "SHIPPING_UNAVAILABLE",
        "Shipping address, email, and shipping method are required before completing checkout.",
        422
      )
    }
    if (!cart.activePaymentSession) {
      throw new PlatformError(
        "PAYMENT_FAILED",
        "No active payment session initialized on cart.",
        402
      )
    }

    const session = cart.activePaymentSession
    const paymentRef = params.paymentRef ?? `pay_${session.sessionId}`

    const completeState = {
      cartId: cart.id,
      email: cart.email,
      customerId: params.customerId ?? null,
      locale: cart.locale,
      currencyCode: cart.currencyCode,
      currentCartTotal: cart.total,
      lockedPaymentSnapshotAmount: session.amountSnapshot,
      items: cart.items.map((it) => {
        const pv = this.findProductVariant(it.variantId)
        const mapped = pv
          ? this.mapSeedProduct(pv.product, cart.marketId, cart.locale)
          : null
        return {
          variantId: it.variantId,
          sku: it.sku,
          title: it.title,
          quantity: it.quantity,
          unitPrice: it.unitPrice,
          salesMode: mapped?.salesMode ?? ("showcase_only" as SalesMode),
          isPublished: pv?.product.published ?? false,
          availableInventory: pv?.variant.stock ?? 0,
        }
      }),
      shippingAddress: { ...cart.shippingAddress },
      billingAddress: { ...(cart.billingAddress ?? cart.shippingAddress) },
    }

    const outcome = await this.cartOrchestrator.completeCartOnce({
      cart: completeState,
      paymentProvider: session.providerId,
      paymentRef,
      paidAmount: session.amountSnapshot,
      paidCurrency: session.currencyCode,
      refundAdapter: {
        provider: session.providerId,
        capabilities: { idempotencyKey: true, lookup: true },
        execute: async () => ({ providerRef: `re_${crypto.randomUUID()}` }),
      },
      deductInventory: async (deductions) => {
        for (const d of deductions) {
          const pv = this.findProductVariant(d.variantId)
          if (!pv || pv.variant.stock < d.quantity) {
            throw new PlatformError(
              "INSUFFICIENT_INVENTORY",
              "Insufficient inventory during atomic deduction.",
              409
            )
          }
        }
        for (const d of deductions) {
          const pv = this.findProductVariant(d.variantId)!
          pv.variant.stock -= d.quantity
        }
      },
    })

    if (outcome.type === "paid_pending_resolution") {
      const refundMessage =
        outcome.resolution === "auto_refunded"
          ? "Payment has been safely refunded."
          : outcome.resolution === "refund_pending"
            ? "Payment is under review and the refund is being reconciled; contact support before retrying."
            : "Payment is under manual review; contact support before retrying."
      if (outcome.reason === "AMOUNT_MISMATCH") {
        throw new PlatformError(
          "PRICE_CHANGED",
          `Cart total changed while payment was in progress. ${refundMessage}`,
          409
        )
      }
      if (outcome.reason === "INSUFFICIENT_INVENTORY") {
        throw new PlatformError(
          "INSUFFICIENT_INVENTORY",
          `Item sold out before order completion. ${refundMessage}`,
          409
        )
      }
      throw new PlatformError(
        "PRODUCT_UNAVAILABLE",
        `Product became unavailable. ${refundMessage}`,
        409
      )
    }

    let dto = this.orders.get(outcome.order.orderId)
    if (!dto) {
      dto = {
        id: outcome.order.orderId,
        cartId: cart.id,
        email: outcome.order.email,
        customerId: outcome.order.customerId,
        locale: outcome.order.snapshot.locale,
        currencyCode: outcome.order.currencyCode,
        totalAmount: outcome.order.totalAmount,
        paymentStatus: "captured",
        fulfillmentStatus: "not_fulfilled",
        platformStatus: outcome.order.platformStatus,
        items: cart.items.map((it) => ({
          lineId: it.id,
          variantId: it.variantId,
          sku: it.sku,
          title: it.title,
          quantity: it.quantity,
          returnedQuantity: 0,
          unitPrice: it.unitPrice,
        })),
        shippingAddress: { ...cart.shippingAddress },
        billingAddress: { ...(cart.billingAddress ?? cart.shippingAddress) },
        createdAt: outcome.order.snapshot.createdAt,
      }
      this.orders.set(dto.id, dto)
      cart.completedOrderId = dto.id
    }

    return structuredClone(dto)
  }

  async getOrder(orderId: string): Promise<StorefrontOrderDTO | null> {
    const found = this.orders.get(orderId)
    if (!found) return null
    const coreOrd = this.cartOrchestrator.getOrderById(orderId)
    if (coreOrd && coreOrd.customerId && !found.customerId) {
      found.customerId = coreOrd.customerId
    }
    return structuredClone(found)
  }

  /**
   * Scenario I-05: Prevents duplicate active return requests on the same line item
   * and enforces cumulative returnable quantity limits.
   */
  async submitReturnRequest(params: {
    orderId: string
    lineId: string
    quantity: number
    reason: string
  }): Promise<{ returnRequest: StorefrontReturnDTO; reusedExisting: boolean }> {
    return this.locks.withLocks([`order:${params.orderId}`], async () => {
      const order = this.orders.get(params.orderId)
      if (!order) {
        throw new PlatformError("PRODUCT_UNAVAILABLE", "Order not found.", 404)
      }

      const line = order.items.find((it) => it.lineId === params.lineId)
      if (!line) {
        throw new PlatformError("VARIANT_NOT_FOUND", "Order line item not found.", 404)
      }

      // Partial unique index behavior: if an active return already exists for this lineId, return it
      const existingActive = [...this.returns.values()].find(
        (r) =>
          r.orderId === params.orderId &&
          r.lineId === params.lineId &&
          r.status !== "completed" &&
          r.status !== "canceled"
      )
      if (existingActive) {
        return {
          returnRequest: structuredClone(existingActive),
          reusedExisting: true,
        }
      }

      const remainingReturnable = line.quantity - line.returnedQuantity
      if (params.quantity <= 0 || params.quantity > remainingReturnable) {
        throw new PlatformError(
          "IDEMPOTENCY_CONFLICT",
          `Requested return quantity (${params.quantity}) exceeds remaining returnable quantity (${remainingReturnable}).`,
          422
        )
      }

      const ret: StorefrontReturnDTO = {
        id: `ret_${crypto.randomUUID()}`,
        orderId: params.orderId,
        lineId: params.lineId,
        quantity: params.quantity,
        reason: params.reason.trim(),
        status: "requested",
        createdAt: new Date().toISOString(),
      }
      this.returns.set(ret.id, ret)
      return { returnRequest: structuredClone(ret), reusedExisting: false }
    })
  }

  async submitWaitlist(params: {
    productHandle: string
    variantId: string
    email: string
    locale: string
  }): Promise<{ id: string; alreadyRegistered: boolean }> {
    const product = this.products.find((p) => p.handle === params.productHandle)
    if (!product) {
      throw new PlatformError("PRODUCT_UNAVAILABLE", "Product not found.", 404)
    }
    const res = this.waitlist.register({
      productId: product.id,
      variantId: params.variantId,
      email: params.email,
      locale: params.locale,
    })
    return { id: res.entry.id, alreadyRegistered: res.alreadyRegistered }
  }

  async submitInquiry(params: {
    productHandle: string
    variantId: string
    channel: InquiryChannel
    contact: string
    locale: string
    pageUrl: string
  }): Promise<{
    id: string
    summaryText: string
    redirectUrl: string
    mergedExisting: boolean
  }> {
    const product = this.products.find((p) => p.handle === params.productHandle)
    if (!product) {
      throw new PlatformError("PRODUCT_UNAVAILABLE", "Product not found.", 404)
    }
    const t = this.pickTranslation(product.translations, params.locale)
    const res = this.inquiries.submitInquiry({
      productId: product.id,
      productTitle: t.title,
      variantId: params.variantId,
      pageUrl: params.pageUrl,
      channel: params.channel,
      contact: params.contact,
      locale: params.locale,
      channelTarget:
        params.channel === "whatsapp"
          ? "+85200000000"
          : "concierge@atelier.example.com",
    })
    return {
      id: res.lead.id,
      summaryText: res.lead.summaryText,
      redirectUrl: res.lead.redirectUrl,
      mergedExisting: res.mergedExisting,
    }
  }

  async requestEmailOtp(params: {
    email: string
    locale: string
    purpose: "login" | "guest_order_lookup"
    orderId?: string
  }): Promise<{ challengeId: string; expiresAt: number }> {
    const code = String(crypto.randomInt(100_000, 1_000_000))
    this.lastIssuedOtpCodeForTest = code
    return this.accounts.requestEmailOtp({
      ...params,
      fixedCodeForTest: code,
    })
  }

  async verifyEmailOtp(params: {
    challengeId: string
    code: string
    countryCode?: string
    marketingOptIn?: boolean
    attemptId?: string
  }) {
    const res = this.accounts.verifyEmailOtp(params)
    if (res.purpose === "guest_order_lookup") {
      return {
        purpose: "guest_order_lookup" as const,
        orderId: res.orderId,
        email: res.email,
      }
    }
    for (const ordId of res.claimedOrderIds) {
      const dto = this.orders.get(ordId)
      if (dto) dto.customerId = res.customer.id
    }
    return {
      purpose: "login" as const,
      customer: {
        id: res.customer.id,
        email: res.customer.email,
        emailVerified: res.customer.emailVerified,
        authProviders: [...res.customer.authProviders],
        marketingOptIn: res.customer.marketingOptIn,
      },
      claimedOrderIds: res.claimedOrderIds,
    }
  }

  async authenticateVerifiedOAuthOrHostSso(params: {
    email: string
    provider: "google" | "apple" | "host_sso"
    externalUserId?: string
    countryCode?: string
    marketingOptIn?: boolean
  }) {
    const res = this.accounts.upsertVerifiedCustomer(params)
    for (const ordId of res.claimedOrderIds) {
      const dto = this.orders.get(ordId)
      if (dto) dto.customerId = res.customer.id
    }
    return {
      customer: {
        id: res.customer.id,
        email: res.customer.email,
        emailVerified: res.customer.emailVerified,
        authProviders: [...res.customer.authProviders],
        marketingOptIn: res.customer.marketingOptIn,
      },
      claimedOrderIds: res.claimedOrderIds,
    }
  }

  async registerUnverifiedCustomer(params: {
    email: string
    countryCode?: string
    marketingOptIn?: boolean
  }) {
    const c = this.accounts.registerUnverifiedEmailCustomer(params)
    return {
      id: c.id,
      email: c.email,
      emailVerified: c.emailVerified,
      authProviders: [...c.authProviders],
      marketingOptIn: c.marketingOptIn,
    }
  }

  async claimGuestOrders(customerId: string): Promise<{ claimedOrderIds: string[] }> {
    const claimedOrderIds = this.accounts.claimGuestOrdersForCustomer(customerId)
    for (const ordId of claimedOrderIds) {
      const dto = this.orders.get(ordId)
      if (dto) dto.customerId = customerId
    }
    return { claimedOrderIds }
  }

  async getCustomerProfile(customerId: string) {
    const c = this.accounts.getCustomerById(customerId)
    if (!c) return null
    const orders = [...this.orders.values()]
      .filter((o) => o.customerId === customerId)
      .map((o) => structuredClone(o))
    return {
      id: c.id,
      email: c.email,
      emailVerified: c.emailVerified,
      authProviders: [...c.authProviders],
      marketingOptIn: c.marketingOptIn,
      orders,
    }
  }
}
