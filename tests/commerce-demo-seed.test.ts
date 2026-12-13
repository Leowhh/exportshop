import { describe, expect, it } from "vitest"
import {
  DEMO_CATEGORIES,
  DEMO_MARKETS,
  DEMO_PRODUCTS,
  DEMO_SHIPPING_OPTIONS,
} from "../apps/commerce-demo/src/seed/demo-data.js"
import {
  DEMO_SEED_CONFIRM_VALUE,
  describeDemoSeedDatabaseTarget,
  validateDemoSeedBusinessGuards,
  validateDemoSeedGuards,
} from "../apps/commerce-demo/src/seed/demo-seed-guards.js"
import {
  countUpsertActions,
  planExternalRefUpserts,
  type ExternalRefExisting,
} from "../apps/commerce-demo/src/seed/upsert-plan.js"

describe("I-4 demo seed environment guards", () => {
  it("refuses production without both explicit opt-ins", () => {
    const blocked = validateDemoSeedGuards({ NODE_ENV: "production" })
    expect(blocked.allowed).toBe(false)
    if (!blocked.allowed) {
      expect(blocked.reason).toContain("ALLOW_DEMO_SEED=true")
      expect(blocked.reason).toContain("ALLOW_DEMO_SEED_CONFIRM")
    }

    const missingConfirmation = validateDemoSeedGuards({
      NODE_ENV: "production",
      ALLOW_DEMO_SEED: "true",
    })
    expect(missingConfirmation.allowed).toBe(false)
    if (!missingConfirmation.allowed) {
      expect(missingConfirmation.reason).toContain(DEMO_SEED_CONFIRM_VALUE)
    }

    const missingAllow = validateDemoSeedGuards({
      NODE_ENV: "production",
      ALLOW_DEMO_SEED_CONFIRM: DEMO_SEED_CONFIRM_VALUE,
    })
    expect(missingAllow.allowed).toBe(false)
  })

  it("allows production only when allow and exact confirmation are both set", () => {
    expect(
      validateDemoSeedGuards({
        NODE_ENV: "production",
        ALLOW_DEMO_SEED: "true",
        ALLOW_DEMO_SEED_CONFIRM: DEMO_SEED_CONFIRM_VALUE,
      })
    ).toMatchObject({
      allowed: true,
      environment: "production",
      requiresExplicitProductionConfirmation: true,
    })

    expect(
      validateDemoSeedGuards({
        NODE_ENV: "production",
        ALLOW_DEMO_SEED: "true",
        ALLOW_DEMO_SEED_CONFIRM: `${DEMO_SEED_CONFIRM_VALUE} `,
      }).allowed
    ).toBe(false)
  })

  it("allows unset, development and test NODE_ENV without extra switches", () => {
    for (const env of [{}, { NODE_ENV: "development" }, { NODE_ENV: "test" }]) {
      expect(validateDemoSeedGuards(env)).toMatchObject({
        allowed: true,
        requiresExplicitProductionConfirmation: false,
      })
    }
  })

  it("fails closed for unknown environments and explicit ALLOW_DEMO_SEED=false", () => {
    expect(validateDemoSeedGuards({ NODE_ENV: "staging" }).allowed).toBe(false)
    expect(
      validateDemoSeedGuards({ NODE_ENV: "development", ALLOW_DEMO_SEED: "false" })
        .allowed
    ).toBe(false)
  })
})

describe("I-4 existing business-data guard", () => {
  it("allows only verified zero orders and customers by default", () => {
    expect(
      validateDemoSeedBusinessGuards({ orders: 0, customers: 0 }, {})
    ).toMatchObject({ allowed: true, overridden: false })

    for (const counts of [
      { orders: 1, customers: 0 },
      { orders: 0, customers: 1 },
      { orders: 3, customers: 2 },
    ]) {
      const result = validateDemoSeedBusinessGuards(counts, {})
      expect(result.allowed).toBe(false)
      if (!result.allowed) {
        expect(result.reason).toContain("ALLOW_DEMO_SEED_WITH_EXISTING_BUSINESS_DATA=true")
      }
    }
  })

  it("requires a separate explicit override for existing orders/customers", () => {
    expect(
      validateDemoSeedBusinessGuards(
        { orders: 1, customers: 0 },
        { ALLOW_DEMO_SEED_WITH_EXISTING_BUSINESS_DATA: "true" }
      )
    ).toMatchObject({ allowed: true, overridden: true })

    expect(
      validateDemoSeedBusinessGuards(
        { orders: 1, customers: 0 },
        { ALLOW_DEMO_SEED_WITH_EXISTING_BUSINESS_DATA: "false" }
      ).allowed
    ).toBe(false)
  })

  it("refuses invalid or unverifiable counts", () => {
    expect(
      validateDemoSeedBusinessGuards({ orders: Number.NaN, customers: 0 }, {})
        .allowed
    ).toBe(false)
    expect(
      validateDemoSeedBusinessGuards({ orders: 0, customers: -1 }, {}).allowed
    ).toBe(false)
  })
})

describe("I-4 database target logging", () => {
  it("prints host, port and database without credentials or query parameters", () => {
    const target = describeDemoSeedDatabaseTarget(
      "postgresql://demo_user:super-secret-password@db.internal:5433/exportshop_demo?sslmode=require"
    )

    expect(target).toBe(
      "host=db.internal port=5433 database=exportshop_demo"
    )
    expect(target).not.toContain("super-secret-password")
    expect(target).not.toContain("demo_user")
    expect(target).not.toContain("sslmode")
  })

  it("refuses missing or malformed database URLs without echoing them", () => {
    expect(() => describeDemoSeedDatabaseTarget(undefined)).toThrow(
      /no DATABASE_URL/
    )
    expect(() =>
      describeDemoSeedDatabaseTarget("not-a-valid-url-with-secret")
    ).toThrow(/not a valid absolute PostgreSQL URL/)
  })
})

describe("T-202 commerce-demo idempotent seed plan", () => {
  it("uses fixed market/category/product keys and covers all four sales modes", () => {
    expect(DEMO_MARKETS.map((market) => [market.currencyCode, market.countries])).toEqual([
      ["usd", ["us"]],
      ["eur", ["de", "fr", "it", "es", "nl"]],
      ["gbp", ["gb"]],
      ["jpy", ["jp"]],
    ])

    expect(DEMO_CATEGORIES).toHaveLength(4)
    expect(DEMO_PRODUCTS).toHaveLength(4)
    expect(new Set(DEMO_PRODUCTS.map((product) => product.salesMode))).toEqual(
      new Set(["online_purchase", "inquiry", "waitlist", "showcase_only"])
    )
    expect(new Set(DEMO_PRODUCTS.map((product) => product.handle)).size).toBe(4)
    expect(new Set(DEMO_PRODUCTS.map((product) => product.sku)).size).toBe(4)
    expect(new Set(DEMO_PRODUCTS.map((product) => product.externalRef)).size).toBe(4)

    for (const product of DEMO_PRODUCTS) {
      expect(product.externalRef).toMatch(/^exportshop-demo-product-/)
      expect(product.prices).toEqual({
        usd: expect.any(Number),
        eur: expect.any(Number),
        gbp: expect.any(Number),
        jpy: expect.any(Number),
      })
    }
  })

  it("creates on an empty database and plans only updates after applying fixed keys twice", () => {
    const first = planExternalRefUpserts(DEMO_PRODUCTS, [])
    expect(first).toHaveLength(4)
    expect(countUpsertActions(first)).toEqual({ create: 4, update: 0 })

    const inserted: ExternalRefExisting[] = first.map((decision, index) => ({
      id: `prod_demo_${index + 1}`,
      external_id: decision.payload.externalRef,
      metadata: { external_ref: decision.payload.externalRef },
    }))

    const second = planExternalRefUpserts(DEMO_PRODUCTS, inserted)
    expect(countUpsertActions(second)).toEqual({ create: 0, update: 4 })
    expect(second.map((decision) => decision.action)).toEqual([
      "update",
      "update",
      "update",
      "update",
    ])
    expect(second.map((decision) => decision.key)).toEqual(
      DEMO_PRODUCTS.map((product) => product.externalRef)
    )

    const third = planExternalRefUpserts(DEMO_PRODUCTS, inserted)
    expect(countUpsertActions(third)).toEqual({ create: 0, update: 4 })
    expect(new Set(third.map((decision) => decision.key)).size).toBe(4)
  })

  it("is idempotent for markets, categories and shipping option keys", () => {
    const existing = [
      ...DEMO_MARKETS.map((market, index) => ({
        id: `reg_demo_${index}`,
        metadata: { external_ref: market.externalRef },
      })),
      ...DEMO_CATEGORIES.map((category, index) => ({
        id: `pcat_demo_${index}`,
        external_id: category.externalRef,
      })),
      ...DEMO_SHIPPING_OPTIONS.map((option, index) => ({
        id: `so_demo_${index}`,
        data: {
          external_ref: `exportshop-demo-shipping-${option.code}`,
        },
      })),
    ]

    expect(countUpsertActions(planExternalRefUpserts(DEMO_MARKETS, existing))).toEqual({
      create: 0,
      update: 4,
    })
    expect(countUpsertActions(planExternalRefUpserts(DEMO_CATEGORIES, existing))).toEqual({
      create: 0,
      update: 4,
    })
    expect(
      countUpsertActions(
        planExternalRefUpserts(
          DEMO_SHIPPING_OPTIONS.map((option) => ({
            ...option,
            externalRef: `exportshop-demo-shipping-${option.code}`,
          })),
          existing
        )
      )
    ).toEqual({ create: 0, update: 2 })
  })

  it("fails loudly when existing rows contain duplicate external refs", () => {
    const duplicate: ExternalRefExisting[] = [
      { id: "prod_a", external_id: DEMO_PRODUCTS[0]!.externalRef },
      { id: "prod_b", metadata: { external_ref: DEMO_PRODUCTS[0]!.externalRef } },
    ]

    expect(() => planExternalRefUpserts(DEMO_PRODUCTS, duplicate)).toThrow(
      /Duplicate external_ref/
    )
  })
})
