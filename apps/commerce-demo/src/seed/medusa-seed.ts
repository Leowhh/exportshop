import type {
  ApiKeyDTO,
  ConfigModule,
  CreateProductCategoryDTO,
  CreateProductWorkflowInputDTO,
  ExecArgs,
  FulfillmentSetDTO,
  IApiKeyModuleService,
  ICustomerModuleService,
  IFulfillmentModuleService,
  IOrderModuleService,
  IProductModuleService,
  IRegionModuleService,
  ISalesChannelModuleService,
  IStockLocationService,
  IStoreModuleService,
  ITaxModuleService,
  Logger,
  ProductCategoryDTO,
  ProductDTO,
  RegionDTO,
  SalesChannelDTO,
  ShippingProfileDTO,
  StockLocationDTO,
  UpdateProductDTO,
} from "@medusajs/framework/types"
import {
  ContainerRegistrationKeys,
  Modules,
  ProductStatus,
} from "@medusajs/framework/utils"
import {
  createApiKeysWorkflow,
  createProductCategoriesWorkflow,
  createProductsWorkflow,
  createRegionsWorkflow,
  createSalesChannelsWorkflow,
  createShippingOptionsWorkflow,
  createShippingProfilesWorkflow,
  createStockLocationsWorkflow,
  createTaxRegionsWorkflow,
  linkSalesChannelsToApiKeyWorkflow,
  linkSalesChannelsToStockLocationWorkflow,
  updateProductCategoriesWorkflow,
  updateProductsWorkflow,
  updateRegionsWorkflow,
  updateShippingOptionsWorkflow,
  updateStoresWorkflow,
} from "@medusajs/medusa/core-flows"
import {
  DEMO_API_KEY_TITLE,
  DEMO_CATEGORIES,
  DEMO_CURRENCIES,
  DEMO_FULFILLMENT_SET_NAME,
  DEMO_MARKETS,
  DEMO_PRODUCTS,
  DEMO_SALES_CHANNEL_NAME,
  DEMO_SERVICE_ZONE_NAME,
  DEMO_SHIPPING_OPTIONS,
  DEMO_STOCK_LOCATION_NAME,
  buildVariantPrices,
  type DemoCategory,
  type DemoProduct,
} from "./demo-data.js"
import {
  DEMO_SEED_ALLOW_ENV,
  DEMO_SEED_BUSINESS_DATA_OVERRIDE_ENV,
  DEMO_SEED_CONFIRM_ENV,
  DEMO_SEED_CONFIRM_VALUE,
  describeDemoSeedDatabaseTarget,
  validateDemoSeedBusinessGuards,
  validateDemoSeedGuards,
} from "./demo-seed-guards.js"
import { countUpsertActions, planExternalRefUpserts } from "./upsert-plan.js"

type ProductUpdateInput = Omit<UpdateProductDTO, "variants"> & {
  sales_channels?: { id: string }[]
  shipping_profile_id?: string | null
}

type LinkService = {
  create: (links: Record<string, unknown>) => Promise<unknown>
}

const TAX_PROVIDER_ID = "tp_system"
const MANUAL_FULFILLMENT_PROVIDER_ID = "manual_manual"
const SYSTEM_PAYMENT_PROVIDER_ID = "pp_system_default"
const LIST_LIMIT = 1000

function metadataFor(
  externalRef: string,
  values: Record<string, unknown> = {}
): Record<string, unknown> {
  return { external_ref: externalRef, ...values }
}

async function ensureSalesChannel(
  container: ExecArgs["container"],
  service: ISalesChannelModuleService,
  logger: Logger
): Promise<SalesChannelDTO> {
  const existing = await service.listSalesChannels(
    { name: DEMO_SALES_CHANNEL_NAME },
    { take: 1 }
  )
  if (existing[0]) {
    return existing[0]
  }

  const { result } = await createSalesChannelsWorkflow(container).run({
    input: { salesChannelsData: [{ name: DEMO_SALES_CHANNEL_NAME }] },
  })
  logger.info(`Created sales channel ${DEMO_SALES_CHANNEL_NAME}.`)
  return result[0]!
}

async function ensureStoreCurrencies(
  container: ExecArgs["container"],
  storeModule: IStoreModuleService,
  salesChannel: SalesChannelDTO
): Promise<void> {
  const stores = await storeModule.listStores({}, { take: 1 })
  const store = stores[0]
  if (!store) {
    throw new Error("No Medusa store found. Run migrations before seeding.")
  }

  const supported = new Map(
    (store.supported_currencies ?? []).map((currency) => [
      currency.currency_code,
      currency.is_default ?? false,
    ])
  )
  for (const currencyCode of DEMO_CURRENCIES) {
    if (!supported.has(currencyCode)) {
      supported.set(currencyCode, currencyCode === "usd")
    }
  }

  const currencies = [...supported.entries()].map(
    ([currency_code, is_default]) => ({ currency_code, is_default })
  )
  if (!currencies.some((currency) => currency.is_default)) {
    currencies[0]!.is_default = true
  }

  await updateStoresWorkflow(container).run({
    input: {
      selector: { id: store.id },
      update: {
        supported_currencies: currencies,
        default_sales_channel_id: salesChannel.id,
      },
    },
  })
}

async function seedRegions(
  container: ExecArgs["container"],
  regionModule: IRegionModuleService,
  taxModule: ITaxModuleService,
  logger: Logger
): Promise<Map<string, RegionDTO>> {
  const existing = await regionModule.listRegions({}, { take: LIST_LIMIT })
  const decisions = planExternalRefUpserts(DEMO_MARKETS, existing)
  const counts = countUpsertActions(decisions)
  logger.info(
    `Regions: ${counts.create} to create, ${counts.update} to update by external_ref.`
  )

  const byKey = new Map<string, RegionDTO>()
  for (const decision of decisions) {
    const market = decision.payload
    const metadata = metadataFor(market.externalRef, { market_key: market.key })

    if (decision.action === "create") {
      const { result } = await createRegionsWorkflow(container).run({
        input: {
          regions: [
            {
              name: market.name,
              currency_code: market.currencyCode,
              countries: market.countries,
              automatic_taxes: true,
              is_tax_inclusive: market.taxInclusive,
              payment_providers: [SYSTEM_PAYMENT_PROVIDER_ID],
              metadata,
            },
          ],
        },
      })
      byKey.set(market.key, result[0]!)
    } else {
      const { result } = await updateRegionsWorkflow(container).run({
        input: {
          selector: { id: decision.id },
          update: {
            name: market.name,
            currency_code: market.currencyCode,
            countries: market.countries,
            automatic_taxes: true,
            is_tax_inclusive: market.taxInclusive,
            payment_providers: [SYSTEM_PAYMENT_PROVIDER_ID],
            metadata,
          },
        },
      })
      byKey.set(market.key, result[0]!)
    }
  }

  const existingTaxRegions = await taxModule.listTaxRegions(
    {},
    { take: LIST_LIMIT }
  )
  const existingTaxCountries = new Set(
    existingTaxRegions
      .map((region) => region.country_code)
      .filter((code): code is string => typeof code === "string")
  )
  const missingTaxCountries = DEMO_MARKETS.flatMap((market) =>
    market.countries.filter((country) => !existingTaxCountries.has(country))
  )
  if (missingTaxCountries.length > 0) {
    await createTaxRegionsWorkflow(container).run({
      input: missingTaxCountries.map((country_code) => ({
        country_code,
        provider_id: TAX_PROVIDER_ID,
      })),
    })
  }

  return byKey
}

async function ensureStockLocation(
  container: ExecArgs["container"],
  stockLocationModule: IStockLocationService,
  salesChannel: SalesChannelDTO
): Promise<StockLocationDTO> {
  const existing = await stockLocationModule.listStockLocations(
    { name: DEMO_STOCK_LOCATION_NAME },
    { take: 1 }
  )
  let location = existing[0]
  if (!location) {
    const { result } = await createStockLocationsWorkflow(container).run({
      input: {
        locations: [
          {
            name: DEMO_STOCK_LOCATION_NAME,
            address: {
              address_1: "1 Demo Way",
              city: "Hong Kong",
              country_code: "HK",
            },
          },
        ],
      },
    })
    location = result[0]
  }
  if (!location) {
    throw new Error("Demo stock location was not found or created.")
  }

  await linkSalesChannelsToStockLocationWorkflow(container).run({
    input: { id: location.id, add: [salesChannel.id] },
  })

  const link = container.resolve<LinkService>(ContainerRegistrationKeys.LINK)
  await link.create({
    [Modules.STOCK_LOCATION]: { stock_location_id: location.id },
    [Modules.FULFILLMENT]: {
      fulfillment_provider_id: MANUAL_FULFILLMENT_PROVIDER_ID,
    },
  })

  return location
}

async function ensureShippingProfile(
  container: ExecArgs["container"],
  fulfillmentModule: IFulfillmentModuleService
): Promise<ShippingProfileDTO> {
  const profiles = await fulfillmentModule.listShippingProfiles(
    { type: "default" },
    { take: 1 }
  )
  if (profiles[0]) {
    return profiles[0]
  }

  const { result } = await createShippingProfilesWorkflow(container).run({
    input: { data: [{ name: "Demo Default Shipping Profile", type: "default" }] },
  })
  return result[0]!
}

async function ensureFulfillmentSet(
  container: ExecArgs["container"],
  fulfillmentModule: IFulfillmentModuleService,
  stockLocation: StockLocationDTO
): Promise<{ id: string }> {
  const existingSets = await fulfillmentModule.listFulfillmentSets(
    {},
    {
      take: LIST_LIMIT,
      relations: ["service_zones", "service_zones.geo_zones"],
    }
  )
  const existingSet = existingSets.find(
    (candidate) => candidate.name === DEMO_FULFILLMENT_SET_NAME
  )

  const desiredGeoZones = DEMO_MARKETS.flatMap((market) =>
    market.countries.map((country_code) => ({
      country_code,
      type: "country" as const,
    }))
  )

  let fulfillmentSet: FulfillmentSetDTO
  if (existingSet) {
    fulfillmentSet = existingSet
  } else {
    fulfillmentSet = await fulfillmentModule.createFulfillmentSets({
      name: DEMO_FULFILLMENT_SET_NAME,
      type: "shipping",
      service_zones: [
        { name: DEMO_SERVICE_ZONE_NAME, geo_zones: desiredGeoZones },
      ],
    })
  }

  let serviceZone = fulfillmentSet.service_zones?.find(
    (zone) => zone.name === DEMO_SERVICE_ZONE_NAME
  )
  if (!serviceZone) {
    serviceZone = await fulfillmentModule.createServiceZones({
      name: DEMO_SERVICE_ZONE_NAME,
      fulfillment_set_id: fulfillmentSet.id,
      geo_zones: desiredGeoZones,
    })
  } else {
    const existingCountries = new Set(
      (serviceZone.geo_zones ?? [])
        .map((geoZone) => geoZone.country_code)
        .filter((code): code is string => typeof code === "string")
    )
    const missingGeoZones = desiredGeoZones.filter(
      (geoZone) => !existingCountries.has(geoZone.country_code)
    )
    if (missingGeoZones.length > 0) {
      await fulfillmentModule.createGeoZones(
        missingGeoZones.map((geoZone) => ({
          ...geoZone,
          service_zone_id: serviceZone!.id,
        }))
      )
    }
  }

  const link = container.resolve<LinkService>(ContainerRegistrationKeys.LINK)
  await link.create({
    [Modules.STOCK_LOCATION]: { stock_location_id: stockLocation.id },
    [Modules.FULFILLMENT]: { fulfillment_set_id: fulfillmentSet.id },
  })

  return serviceZone
}

function shippingExternalRef(code: string): string {
  return `exportshop-demo-shipping-${code}`
}

async function seedShippingOptions(
  container: ExecArgs["container"],
  fulfillmentModule: IFulfillmentModuleService,
  serviceZone: { id: string },
  shippingProfile: ShippingProfileDTO,
  regions: Map<string, RegionDTO>,
  logger: Logger
): Promise<void> {
  const existing = await fulfillmentModule.listShippingOptions(
    {},
    { take: LIST_LIMIT }
  )
  const desired = DEMO_SHIPPING_OPTIONS.map((option) => ({
    ...option,
    externalRef: shippingExternalRef(option.code),
  }))
  const decisions = planExternalRefUpserts(desired, existing)
  const counts = countUpsertActions(decisions)
  logger.info(
    `Shipping options: ${counts.create} to create, ${counts.update} to update by data.external_ref.`
  )

  for (const decision of decisions) {
    const option = decision.payload
    const common = {
      name: option.name,
      service_zone_id: serviceZone.id,
      shipping_profile_id: shippingProfile.id,
      provider_id: MANUAL_FULFILLMENT_PROVIDER_ID,
      data: { external_ref: option.externalRef },
      type: {
        label: option.label,
        description: option.description,
        code: option.code,
      },
      rules: [
        {
          attribute: "enabled_in_store",
          value: "true",
          operator: "eq" as const,
        },
        {
          attribute: "is_return",
          value: "false",
          operator: "eq" as const,
        },
      ],
    }

    if (decision.action === "create") {
      await createShippingOptionsWorkflow(container).run({
        input: [
          {
            ...common,
            price_type: "flat",
            prices: DEMO_MARKETS.map((market) => ({
              region_id: regions.get(market.key)!.id,
              amount:
                market.shippingAmount *
                (option.code === "exportshop_demo_standard" ? 1 : 2),
            })),
          },
        ],
      })
    } else {
      // No `prices` or `rules` on update: existing flat-rate prices and
      // availability rules are left untouched on repeated seed executions.
      await updateShippingOptionsWorkflow(container).run({
        input: [
          {
            id: decision.id,
            name: common.name,
            data: common.data,
          },
        ],
      })
    }
  }
}

function categoryInput(category: DemoCategory): CreateProductCategoryDTO {
  const metadata = {
    default_sales_mode: category.defaultSalesMode,
    sales_mode: category.defaultSalesMode,
    cover_image: category.coverImage,
    rank: category.rank,
  }

  return {
    name: category.name,
    description: category.description,
    handle: category.handle,
    is_active: true,
    is_internal: false,
    rank: category.rank,
    external_id: category.externalRef,
    metadata: metadataFor(category.externalRef, metadata),
  }
}

async function seedCategories(
  container: ExecArgs["container"],
  productModule: IProductModuleService,
  logger: Logger
): Promise<Map<string, ProductCategoryDTO>> {
  const existing = await productModule.listProductCategories(
    {},
    { take: LIST_LIMIT }
  )
  const decisions = planExternalRefUpserts(DEMO_CATEGORIES, existing)
  const counts = countUpsertActions(decisions)
  logger.info(
    `Categories: ${counts.create} to create, ${counts.update} to update by external_ref.`
  )

  const byHandle = new Map<string, ProductCategoryDTO>()
  for (const decision of decisions) {
    const category = decision.payload
    const input = categoryInput(category)
    if (decision.action === "create") {
      const { result } = await createProductCategoriesWorkflow(container).run({
        input: { product_categories: [input] },
      })
      byHandle.set(category.handle, result[0]!)
    } else {
      const { result } = await updateProductCategoriesWorkflow(container).run({
        input: { selector: { id: decision.id }, update: input },
      })
      byHandle.set(category.handle, result[0]!)
    }
  }

  return byHandle
}

function productMetadata(product: DemoProduct): Record<string, unknown> {
  return metadataFor(product.externalRef, {
    sales_mode: product.salesMode,
    default_sales_mode: product.salesMode,
    cover_image: product.coverImage,
    rank: product.rank,
  })
}

function productUpdateInput(
  product: DemoProduct,
  category: ProductCategoryDTO,
  salesChannel: SalesChannelDTO,
  shippingProfile: ShippingProfileDTO
): ProductUpdateInput {
  return {
    title: product.title,
    description: product.description,
    handle: product.handle,
    status: ProductStatus.PUBLISHED,
    external_id: product.externalRef,
    category_ids: [category.id],
    sales_channels: [{ id: salesChannel.id }],
    shipping_profile_id: shippingProfile.id,
    thumbnail: product.coverImage,
    images: [],
    metadata: productMetadata(product),
  }
}

async function seedProducts(
  container: ExecArgs["container"],
  productModule: IProductModuleService,
  categories: Map<string, ProductCategoryDTO>,
  salesChannel: SalesChannelDTO,
  shippingProfile: ShippingProfileDTO,
  logger: Logger
): Promise<void> {
  const existing = await productModule.listProducts(
    {},
    { take: LIST_LIMIT, relations: ["variants"] }
  )
  const decisions = planExternalRefUpserts(DEMO_PRODUCTS, existing)
  const counts = countUpsertActions(decisions)
  logger.info(
    `Products: ${counts.create} to create, ${counts.update} to update by external_ref.`
  )

  for (const decision of decisions) {
    const product = decision.payload
    const category = categories.get(product.categoryHandle)
    if (!category) {
      throw new Error(`Seeded category ${product.categoryHandle} was not found.`)
    }

    const update = productUpdateInput(
      product,
      category,
      salesChannel,
      shippingProfile
    )
    if (decision.action === "create") {
      const { shipping_profile_id: _shippingProfileId, ...createFields } = update
      const input: CreateProductWorkflowInputDTO = {
        ...createFields,
        title: product.title,
        shipping_profile_id: shippingProfile.id,
        options: [{ title: "Default", values: ["One Size"] }],
        variants: [
          {
            title: "One Size",
            sku: product.sku,
            manage_inventory: false,
            allow_backorder: product.salesMode === "waitlist",
            options: { Default: "One Size" },
            prices: buildVariantPrices(product),
            metadata: { external_ref: `${product.externalRef}-variant` },
          },
        ],
      }
      await createProductsWorkflow(container).run({
        input: { products: [input] },
      })
    } else {
      // Deliberately omit options/variants on update. This preserves variant
      // IDs, SKUs and prices across repeated seed executions.
      await updateProductsWorkflow(container).run({
        input: { selector: { id: decision.id }, update },
      })
    }
  }
}

async function ensurePublishableKey(
  container: ExecArgs["container"],
  apiKeyModule: IApiKeyModuleService,
  salesChannel: SalesChannelDTO,
  logger: Logger
): Promise<void> {
  const keys = await apiKeyModule.listApiKeys(
    { type: "publishable" },
    { take: LIST_LIMIT }
  )
  let key: ApiKeyDTO | undefined = keys.find(
    (candidate) => candidate.title === DEMO_API_KEY_TITLE
  )
  if (!key) {
    const { result } = await createApiKeysWorkflow(container).run({
      input: {
        api_keys: [
          {
            title: DEMO_API_KEY_TITLE,
            type: "publishable",
            created_by: "",
          },
        ],
      },
    })
    key = result[0]
  }
  if (!key) {
    throw new Error("Publishable API key was not created.")
  }

  await linkSalesChannelsToApiKeyWorkflow(container).run({
    input: { id: key.id, add: [salesChannel.id] },
  })
  logger.info(
    `Publishable key "${DEMO_API_KEY_TITLE}" is linked to ${DEMO_SALES_CHANNEL_NAME}; copy its token from Admin > Settings > API keys into the server-side SDK configuration.`
  )
}

async function assertDemoSeedAllowed(
  container: ExecArgs["container"],
  logger: Logger
): Promise<void> {
  const environmentGuard = validateDemoSeedGuards(process.env)
  if (!environmentGuard.allowed) {
    throw new Error(environmentGuard.reason)
  }

  const configModule = container.resolve<ConfigModule>(
    ContainerRegistrationKeys.CONFIG_MODULE
  )
  const target = describeDemoSeedDatabaseTarget(
    configModule.projectConfig.databaseUrl ?? process.env.DATABASE_URL,
    configModule.projectConfig.databaseName
  )

  logger.warn(
    "DEMO SEED MUST ONLY RUN AGAINST A FRESH, DEDICATED DEMO DATABASE. It upserts global Store settings and reuses channels, stock locations and shipping profiles. Never run it against real customer, order or production data."
  )
  logger.warn(`Demo seed target: ${target}.`)
  logger.info(
    `Demo seed environment: ${environmentGuard.environment}. No password, credentials or full connection URL are logged.`
  )

  const orderModule = container.resolve<IOrderModuleService>(Modules.ORDER)
  const customerModule = container.resolve<ICustomerModuleService>(
    Modules.CUSTOMER
  )

  let orders: number
  let customers: number
  try {
    const [, orderCount] = await orderModule.listAndCountOrders(
      {},
      { select: ["id"], take: 1, withDeleted: true }
    )
    const [, customerCount] = await customerModule.listAndCountCustomers(
      {},
      { select: ["id"], take: 1, withDeleted: true }
    )
    orders = orderCount
    customers = customerCount
  } catch {
    // Do not attach the driver error as a cause: it may contain connection
    // details, and the CLI can print the full error chain.
    throw new Error(
      "Refusing demo seed because existing order/customer data could not be verified. Run database migrations and check the database connection before retrying."
    )
  }

  const businessGuard = validateDemoSeedBusinessGuards(
    { orders, customers },
    process.env
  )
  if (!businessGuard.allowed) {
    throw new Error(businessGuard.reason)
  }

  if (businessGuard.overridden) {
    logger.warn(
      `BYPASS ACKNOWLEDGED: ${DEMO_SEED_BUSINESS_DATA_OVERRIDE_ENV}=true with ${orders} existing order(s) and ${customers} existing customer(s). Existing business data may be linked to or affected by demo configuration changes.`
    )
  } else {
    logger.info(
      `Business-data guard passed: 0 orders and 0 customers (${DEMO_SEED_BUSINESS_DATA_OVERRIDE_ENV} is not needed for a fresh demo database).`
    )
  }

  if (environmentGuard.requiresExplicitProductionConfirmation) {
    logger.warn(
      `Explicit non-local confirmation accepted via ${DEMO_SEED_ALLOW_ENV}=true and ${DEMO_SEED_CONFIRM_ENV}=${DEMO_SEED_CONFIRM_VALUE}.`
    )
  }
}

/**
 * Medusa custom CLI entry: `pnpm seed` (medusa exec ./src/scripts/seed.ts).
 * Fixed external references prevent duplicate demo regions, categories,
 * products and shipping options on repeated executions.
 */
export async function runDemoSeed({ container }: ExecArgs): Promise<void> {
  const logger = container.resolve<Logger>(ContainerRegistrationKeys.LOGGER)
  await assertDemoSeedAllowed(container, logger)

  const regionModule = container.resolve<IRegionModuleService>(Modules.REGION)
  const productModule = container.resolve<IProductModuleService>(Modules.PRODUCT)
  const fulfillmentModule = container.resolve<IFulfillmentModuleService>(
    Modules.FULFILLMENT
  )
  const storeModule = container.resolve<IStoreModuleService>(Modules.STORE)
  const stockLocationModule = container.resolve<IStockLocationService>(
    Modules.STOCK_LOCATION
  )
  const apiKeyModule = container.resolve<IApiKeyModuleService>(Modules.API_KEY)
  const taxModule = container.resolve<ITaxModuleService>(Modules.TAX)
  const salesChannelModule = container.resolve<ISalesChannelModuleService>(
    Modules.SALES_CHANNEL
  )

  logger.info(
    "Starting ExportShop demo seed (only aggregate order/customer counts were read for the safety guard)."
  )
  const salesChannel = await ensureSalesChannel(
    container,
    salesChannelModule,
    logger
  )
  await ensureStoreCurrencies(container, storeModule, salesChannel)
  const regions = await seedRegions(
    container,
    regionModule,
    taxModule,
    logger
  )
  const stockLocation = await ensureStockLocation(
    container,
    stockLocationModule,
    salesChannel
  )
  const shippingProfile = await ensureShippingProfile(
    container,
    fulfillmentModule
  )
  const serviceZone = await ensureFulfillmentSet(
    container,
    fulfillmentModule,
    stockLocation
  )
  await seedShippingOptions(
    container,
    fulfillmentModule,
    serviceZone,
    shippingProfile,
    regions,
    logger
  )
  const categories = await seedCategories(container, productModule, logger)
  await seedProducts(
    container,
    productModule,
    categories,
    salesChannel,
    shippingProfile,
    logger
  )
  await ensurePublishableKey(container, apiKeyModule, salesChannel, logger)
  logger.info(
    "ExportShop demo seed complete: 4 markets, 4 categories, 4 products, 2 shipping options."
  )
}
