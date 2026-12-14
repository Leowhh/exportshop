import {
  type FulfillmentMode,
  type RoutingStrategy,
  type TenantHighValueRoutingConfig,
  type TenantLocationConfig,
} from "@exportshop/tenant-config"
import type { VariantCustomsMetadata } from "./catalog-extensions.js"
import {
  type ExternalOperationAdapter,
  type ExternalOperationLedger,
} from "./external-operation.js"
import { deriveExternalIdempotencyKey } from "./idempotency.js"
import type { OutboxService } from "./inbox-outbox.js"
import {
  applyMonotonicTransition,
  type VersionedStatefulRecord,
} from "./state-machine.js"

/**
 * T-402: Multi-location intelligent fulfillment routing ("target market × live
 * inventory × high-value threshold"), dropship package isolation & deduplicated
 * push (O-08), and monotonic shipment tracking sync with Outbox notifications.
 */

export interface RoutableOrderLine {
  lineId: string
  variantId: string
  quantity: number
  unitPrice: number
  sku?: string
  customs?: VariantCustomsMetadata
}

export interface FulfillmentRoutingInput {
  orderId: string
  destinationCountry: string
  currency: string
  orderSubtotal: number
  items: readonly RoutableOrderLine[]
  locations: readonly TenantLocationConfig[]
  routingStrategy: RoutingStrategy
  highValue?: TenantHighValueRoutingConfig
  /** locationId -> variantId -> available quantity */
  inventoryByLocation: Readonly<Record<string, Readonly<Record<string, number>>>>
  /** Optional shipping cost estimate per location for `lowest_cost` routing */
  shippingCostByLocation?: Readonly<Record<string, number>>
}

export interface PlannedPackageItem {
  lineId: string
  variantId: string
  quantity: number
  unitPrice: number
  sku?: string
  customs?: VariantCustomsMetadata
}

export interface PlannedShipmentPackage {
  packageId: string
  orderId: string
  locationId: string
  locationName: string
  mode: FulfillmentMode
  provider: string
  isDropship: boolean
  isHighValueInsured: boolean
  items: PlannedPackageItem[]
}

export interface UnfulfillableLine {
  lineId: string
  variantId: string
  missingQuantity: number
}

export interface FulfillmentRoutingPlan {
  orderId: string
  destinationCountry: string
  packages: PlannedShipmentPackage[]
  unfulfillableLines: UnfulfillableLine[]
}

function locationServesCountry(
  location: TenantLocationConfig,
  country: string
): boolean {
  const normalized = country.toLowerCase()
  return location.serves.some(
    (entry) => entry === "*" || entry.toLowerCase() === normalized
  )
}

function rankCandidateLocations(
  locations: readonly TenantLocationConfig[],
  destinationCountry: string,
  strategy: RoutingStrategy,
  shippingCostByLocation?: Readonly<Record<string, number>>
): TenantLocationConfig[] {
  const dest = destinationCountry.toLowerCase()
  const eligible = locations.filter((loc) => locationServesCountry(loc, dest))

  return [...eligible].sort((a, b) => {
    if (strategy === "nearest_in_stock") {
      const aDomestic = a.countryCode?.toLowerCase() === dest ? 0 : 1
      const bDomestic = b.countryCode?.toLowerCase() === dest ? 0 : 1
      if (aDomestic !== bDomestic) return aDomestic - bDomestic

      // Prefer non-dropship warehouses over dropship when both are in stock
      const aDropship = a.mode === "dropship" ? 1 : 0
      const bDropship = b.mode === "dropship" ? 1 : 0
      if (aDropship !== bDropship) return aDropship - bDropship

      const aPri = a.priority ?? 100
      const bPri = b.priority ?? 100
      if (aPri !== bPri) return aPri - bPri
      return a.id.localeCompare(b.id)
    }

    if (strategy === "lowest_cost") {
      const aCost = shippingCostByLocation?.[a.id] ?? Number.MAX_SAFE_INTEGER
      const bCost = shippingCostByLocation?.[b.id] ?? Number.MAX_SAFE_INTEGER
      if (aCost !== bCost) return aCost - bCost
      const aPri = a.priority ?? 100
      const bPri = b.priority ?? 100
      if (aPri !== bPri) return aPri - bPri
      return a.id.localeCompare(b.id)
    }

    // priority_order
    const aPri = a.priority ?? 100
    const bPri = b.priority ?? 100
    if (aPri !== bPri) return aPri - bPri
    return a.id.localeCompare(b.id)
  })
}

/**
 * Computes deterministic multi-location fulfillment packages:
 * - Filters locations serving destinationCountry
 * - Ranks locations by routingStrategy (nearest_in_stock / lowest_cost / priority_order)
 * - Splits items across multiple locations when needed (multi-package)
 * - Isolates dropship locations into dedicated dropship packages
 * - Upgrades non-dropship packages to high-value insured provider when orderSubtotal >= threshold
 */
export function planFulfillmentRouting(
  input: FulfillmentRoutingInput
): FulfillmentRoutingPlan {
  const dest = input.destinationCountry.toLowerCase()
  const rankedLocations = rankCandidateLocations(
    input.locations,
    dest,
    input.routingStrategy,
    input.shippingCostByLocation
  )

  // Deep-copy remaining inventory so allocations within one order deduct accurately
  const remainingStock = new Map<string, Map<string, number>>()
  for (const loc of rankedLocations) {
    const map = new Map<string, number>()
    const locStock = input.inventoryByLocation[loc.id] ?? {}
    for (const [variantId, qty] of Object.entries(locStock)) {
      map.set(variantId, Math.max(0, qty))
    }
    remainingStock.set(loc.id, map)
  }

  const isHighValueOrder =
    Boolean(input.highValue) &&
    input.currency.toUpperCase() === input.highValue!.currency.toUpperCase() &&
    input.orderSubtotal >= input.highValue!.threshold

  const groupedByLocation = new Map<string, PlannedPackageItem[]>()
  const unfulfillableLines: UnfulfillableLine[] = []

  for (const item of input.items) {
    let remainingNeeded = item.quantity
    if (remainingNeeded <= 0) continue

    for (const loc of rankedLocations) {
      if (remainingNeeded <= 0) break
      const locMap = remainingStock.get(loc.id)
      const available = locMap?.get(item.variantId) ?? 0
      if (available <= 0) continue

      const take = Math.min(remainingNeeded, available)
      locMap!.set(item.variantId, available - take)
      remainingNeeded -= take

      const bucket = groupedByLocation.get(loc.id) ?? []
      bucket.push({
        lineId: item.lineId,
        variantId: item.variantId,
        quantity: take,
        unitPrice: item.unitPrice,
        ...(item.sku ? { sku: item.sku } : {}),
        ...(item.customs ? { customs: item.customs } : {}),
      })
      groupedByLocation.set(loc.id, bucket)
    }

    if (remainingNeeded > 0) {
      unfulfillableLines.push({
        lineId: item.lineId,
        variantId: item.variantId,
        missingQuantity: remainingNeeded,
      })
    }
  }

  const packages: PlannedShipmentPackage[] = []
  let seq = 1
  for (const loc of rankedLocations) {
    const pkgItems = groupedByLocation.get(loc.id)
    if (!pkgItems || pkgItems.length === 0) continue

    const isDropship = loc.mode === "dropship"
    const applyHighValue = isHighValueOrder && !isDropship
    const provider = applyHighValue
      ? input.highValue!.provider
      : loc.provider
    const mode: FulfillmentMode = applyHighValue
      ? "express_insured"
      : loc.mode

    packages.push({
      packageId: `pkg_${input.orderId}_${loc.id}_${seq}`,
      orderId: input.orderId,
      locationId: loc.id,
      locationName: loc.name ?? loc.id,
      mode,
      provider,
      isDropship,
      isHighValueInsured: applyHighValue,
      items: pkgItems,
    })
    seq += 1
  }

  return {
    orderId: input.orderId,
    destinationCountry: dest,
    packages,
    unfulfillableLines,
  }
}

export type ShipmentPackageStatus =
  | "pending"
  | "label_created"
  | "shipped"
  | "in_transit"
  | "delivered"
  | "canceled"

export interface ShipmentPackageRecord extends VersionedStatefulRecord {
  status: ShipmentPackageStatus
  orderId: string
  locationId: string
  provider: string
  isDropship: boolean
  carrier?: string
  trackingNumber?: string
  supplierOrderRef?: string
  buyerEmail?: string
  locale?: string
}

export interface DropshipPushRequest {
  packageId: string
  orderId: string
  locationId: string
  items: readonly PlannedPackageItem[]
  shippingAddress: {
    name: string
    country: string
    city: string
    postalCode: string
    line1: string
  }
}

export interface DropshipPushResult {
  providerRef: string
  carrier?: string
  trackingNumber?: string
}

/**
 * Manages shipment package lifecycle, O-08 deduplicated dropship push via
 * `runExternal`, and monotonic tracking updates with Outbox buyer notifications.
 */
export class FulfillmentPackageService {
  readonly packages = new Map<string, ShipmentPackageRecord>()

  constructor(
    private readonly externalLedger: ExternalOperationLedger,
    private readonly outbox: OutboxService
  ) {}

  registerPackage(
    pkg: PlannedShipmentPackage,
    buyer?: { email?: string; locale?: string }
  ): ShipmentPackageRecord {
    const existing = this.packages.get(pkg.packageId)
    if (existing) return existing

    const record: ShipmentPackageRecord = {
      id: pkg.packageId,
      orderId: pkg.orderId,
      locationId: pkg.locationId,
      provider: pkg.provider,
      isDropship: pkg.isDropship,
      status: "pending",
      version: 1,
      ...(buyer?.email ? { buyerEmail: buyer.email } : {}),
      ...(buyer?.locale ? { locale: buyer.locale } : {}),
    }
    this.packages.set(record.id, record)
    return record
  }

  /**
   * O-08: Pushes a dropship package to the external supplier with deterministic
   * idempotency key `dropship:{packageId}` via `runExternal` (lookup-before-retry).
   */
  async pushDropshipPackage(options: {
    pkg: PlannedShipmentPackage
    shippingAddress: DropshipPushRequest["shippingAddress"]
    adapter: ExternalOperationAdapter<DropshipPushRequest, DropshipPushResult>
    buyer?: { email?: string; locale?: string }
  }): Promise<{
    packageRecord: ShipmentPackageRecord
    replayed: boolean
    providerRef: string
  }> {
    const record = this.registerPackage(options.pkg, options.buyer)
    const idempotencyKey = deriveExternalIdempotencyKey({
      type: "dropship.push",
      packageId: options.pkg.packageId,
    })

    const result = await this.externalLedger.runExternal(
      {
        opType: "dropship.push",
        entityType: "package",
        entityId: options.pkg.packageId,
        idempotencyKey,
        request: {
          packageId: options.pkg.packageId,
          orderId: options.pkg.orderId,
          locationId: options.pkg.locationId,
          items: options.pkg.items,
          shippingAddress: options.shippingAddress,
        },
      },
      options.adapter
    )

    const updatedRecord: ShipmentPackageRecord = {
      ...record,
      ...(result.providerRef ? { supplierOrderRef: result.providerRef } : {}),
      ...(result.rawResponse?.carrier
        ? { carrier: result.rawResponse.carrier }
        : {}),
      ...(result.rawResponse?.trackingNumber
        ? { trackingNumber: result.rawResponse.trackingNumber }
        : {}),
    }
    this.packages.set(record.id, updatedRecord)

    return {
      packageRecord: updatedRecord,
      replayed: result.reused,
      providerRef: result.providerRef ?? "",
    }
  }

  /**
   * Monotonically applies a tracking status transition and enqueues a deduplicated
   * buyer notification in the Outbox (R-06, R-07).
   */
  async applyTrackingUpdate(input: {
    packageId: string
    nextStatus: ShipmentPackageStatus
    carrier?: string
    trackingNumber?: string
    checkpointMessage?: string
  }): Promise<{
    applied: boolean
    alreadyInTarget: boolean
    outboxEnqueued: boolean
    record?: ShipmentPackageRecord
  }> {
    const current = this.packages.get(input.packageId)
    if (!current) {
      return { applied: false, alreadyInTarget: false, outboxEnqueued: false }
    }

    const patch: Partial<
      Omit<ShipmentPackageRecord, "id" | "status" | "version">
    > = {}
    if (input.carrier) patch.carrier = input.carrier
    if (input.trackingNumber) patch.trackingNumber = input.trackingNumber

    const transition = applyMonotonicTransition(
      this.packages,
      "shipment_package",
      input.packageId,
      {
        to: input.nextStatus,
        expectVersion: current.version,
        patch,
      }
    )

    if (!transition.ok || !transition.record) {
      return {
        applied: false,
        alreadyInTarget: false,
        outboxEnqueued: false,
        record: current,
      }
    }

    if (transition.alreadyInTarget) {
      return {
        applied: true,
        alreadyInTarget: true,
        outboxEnqueued: false,
        record: transition.record,
      }
    }

    let outboxEnqueued = false
    if (
      transition.record.buyerEmail &&
      (input.nextStatus === "shipped" ||
        input.nextStatus === "in_transit" ||
        input.nextStatus === "delivered")
    ) {
      await this.outbox.enqueue({
        topic: "notification.tracking_updated",
        dedupeKey: `tracking:${input.packageId}:${input.nextStatus}`,
        payload: {
          orderId: transition.record.orderId,
          packageId: transition.record.id,
          status: input.nextStatus,
          carrier: transition.record.carrier,
          trackingNumber: transition.record.trackingNumber,
          email: transition.record.buyerEmail,
          locale: transition.record.locale ?? "en",
          ...(input.checkpointMessage
            ? { checkpointMessage: input.checkpointMessage }
            : {}),
        },
      })
      outboxEnqueued = true
    }

    return {
      applied: true,
      alreadyInTarget: false,
      outboxEnqueued,
      record: transition.record,
    }
  }
}
