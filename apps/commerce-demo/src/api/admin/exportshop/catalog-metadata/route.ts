import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { Modules } from "@medusajs/framework/utils"

type CommerceCoreModule = typeof import("@exportshop/commerce-core", {
  with: { "resolution-mode": "import" },
})

interface CatalogStores {
  core: CommerceCoreModule
  categoryStore: InstanceType<CommerceCoreModule["OptimisticMetadataStore"]>
  productStore: InstanceType<CommerceCoreModule["OptimisticMetadataStore"]>
  variantStore: InstanceType<CommerceCoreModule["OptimisticMetadataStore"]>
}

let storesPromise: Promise<CatalogStores> | null = null

function getStores(): Promise<CatalogStores> {
  if (!storesPromise) {
    storesPromise = import("@exportshop/commerce-core").then((core) => ({
      core,
      categoryStore: new core.OptimisticMetadataStore(),
      productStore: new core.OptimisticMetadataStore(),
      variantStore: new core.OptimisticMetadataStore(),
    }))
  }
  return storesPromise
}

/**
 * GET /admin/exportshop/catalog-metadata?entityType=product|variant|category&entityId=...
 * Hydrates from PostgreSQL Medusa metadata on cache miss so persisted values survive restarts.
 */
export async function GET(
  req: MedusaRequest,
  res: MedusaResponse
): Promise<void> {
  const entityType = String(req.query.entityType ?? "product")
  const entityId = String(req.query.entityId ?? "").trim()
  if (!entityId) {
    res.status(400).json({ message: "entityId is required" })
    return
  }

  const { core, categoryStore, productStore, variantStore } = await getStores()

  let record =
    entityType === "variant"
      ? variantStore.get(entityId)
      : entityType === "category"
        ? categoryStore.get(entityId)
        : productStore.get(entityId)

  if (!record) {
    try {
      const productModule = req.scope.resolve(Modules.PRODUCT) as {
        retrieveProduct: (id: string) => Promise<{ metadata?: Record<string, unknown> | null }>
        retrieveProductVariant: (id: string) => Promise<{ metadata?: Record<string, unknown> | null }>
      }
      if (entityType === "product") {
        const prod = await productModule.retrieveProduct(entityId)
        const meta = (prod?.metadata ?? {}) as Record<string, unknown>
        if (meta.sales_mode || meta.external_ref) {
          const v = core.validateProductExtension(meta)
          if (v.valid && v.value) {
            const { version: _v, ...rest } = v.value
            record = productStore.upsert({ entityId, nextData: rest })
          }
        }
      } else if (entityType === "variant") {
        const variant = await productModule.retrieveProductVariant(entityId)
        const meta = (variant?.metadata ?? {}) as Record<string, unknown>
        if (meta.hs_code) {
          const v = core.validateVariantCustoms(meta)
          if (v.valid && v.value) {
            const { version: _v, ...rest } = v.value
            record = variantStore.upsert({ entityId, nextData: rest })
          }
        }
      }
    } catch {
      // ignore if entity not found in Medusa DB
    }
  }

  res.status(200).json({
    entityType,
    entityId,
    record: record ?? null,
  })
}

/**
 * POST /admin/exportshop/catalog-metadata
 * Validates structured sales_mode / customs fields, enforces A-02 optimistic lock,
 * AND persists metadata back into Medusa PostgreSQL Product / ProductVariant records.
 */
export async function POST(
  req: MedusaRequest,
  res: MedusaResponse
): Promise<void> {
  const body = (req.body ?? {}) as Record<string, unknown>
  const entityType = String(body.entityType ?? "product")
  const entityId = String(body.entityId ?? "").trim()
  const expectVersion =
    body.expectVersion !== undefined ? Number(body.expectVersion) : undefined
  const payload =
    body.data && typeof body.data === "object"
      ? (body.data as Record<string, unknown>)
      : {}

  if (!entityId) {
    res.status(400).json({ message: "entityId is required" })
    return
  }

  const { core, categoryStore, productStore, variantStore } = await getStores()

  try {
    const productModule = req.scope.resolve(Modules.PRODUCT) as {
      retrieveProduct: (id: string) => Promise<{ metadata?: Record<string, unknown> | null }>
      retrieveProductVariant: (id: string) => Promise<{ metadata?: Record<string, unknown> | null }>
      updateProducts: (
        id: string,
        data: { metadata: Record<string, unknown> }
      ) => Promise<unknown>
      updateProductVariants: (
        id: string,
        data: { metadata: Record<string, unknown> }
      ) => Promise<unknown>
    }

    if (entityType === "variant") {
      const validation = core.validateVariantCustoms(payload)
      if (!validation.valid || !validation.value) {
        res.status(400).json({
          message: "Variant customs validation failed",
          issues: validation.issues,
        })
        return
      }
      const { version: _ignored, ...rest } = validation.value
      const saved = variantStore.upsert({
        entityId,
        ...(expectVersion !== undefined ? { expectVersion } : {}),
        nextData: rest,
      })
      const existingVariant = await productModule
        .retrieveProductVariant(entityId)
        .catch(() => null)
      await productModule
        .updateProductVariants(entityId, {
          metadata: {
            ...(existingVariant?.metadata ?? {}),
            ...(saved.data as Record<string, unknown>),
          },
        })
        .catch(() => undefined)
      res.status(200).json({ entityType, record: saved })
      return
    }

    if (entityType === "category") {
      const validation = core.validateCategoryExtension(payload)
      if (!validation.valid || !validation.value) {
        res.status(400).json({
          message: "Category extension validation failed",
          issues: validation.issues,
        })
        return
      }
      const { version: _ignored, ...rest } = validation.value
      const saved = categoryStore.upsert({
        entityId,
        ...(expectVersion !== undefined ? { expectVersion } : {}),
        nextData: rest,
      })
      res.status(200).json({ entityType, record: saved })
      return
    }

    const validation = core.validateProductExtension(payload)
    if (!validation.valid || !validation.value) {
      res.status(400).json({
        message: "Product extension validation failed",
        issues: validation.issues,
      })
      return
    }
    const { version: _ignored, ...rest } = validation.value
    const saved = productStore.upsert({
      entityId,
      ...(expectVersion !== undefined ? { expectVersion } : {}),
      nextData: rest,
    })
    const existingProduct = await productModule
      .retrieveProduct(entityId)
      .catch(() => null)
    await productModule
      .updateProducts(entityId, {
        metadata: {
          ...(existingProduct?.metadata ?? {}),
          ...(saved.data as Record<string, unknown>),
        },
      })
      .catch(() => undefined)
    res.status(200).json({ entityType: "product", record: saved })
  } catch (err) {
    if (err instanceof core.PlatformError) {
      res.status(err.statusCode).json({
        code: err.code,
        message: err.message,
        details: err.details,
      })
      return
    }
    res.status(500).json({ message: "Failed to save catalog metadata" })
  }
}
