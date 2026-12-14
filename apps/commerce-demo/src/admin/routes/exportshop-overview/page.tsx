import { defineRouteConfig } from "@medusajs/admin-sdk"
import { BuildingStorefront, CheckCircleSolid } from "@medusajs/icons"
import {
  Badge,
  Container,
  Copy,
  Heading,
  StatusBadge,
  Table,
  Text,
} from "@medusajs/ui"
import { useEffect, useState } from "react"
import { useTranslation } from "react-i18next"

interface TenantOverviewPayload {
  overview: {
    tenantId: string
    tenantName: string
    legalEntityCountry: string
    defaultLocale: string
    locales: string[]
    salesModes: string[]
    markets: Array<{
      id: string
      name: string
      currency: string
      taxInclusive: boolean
      taxProvider: string
      countries: string[]
    }>
    stockLocations: Array<{
      id: string
      name: string
      countryCode?: string
      mode: string
      provider: string
      serves: string[]
      priority?: number
    }>
    routingStrategy: string
    highValue?: {
      threshold: number
      currency: string
      provider: string
    }
    integrations: {
      paymentProviders: string[]
      taxProviders: string[]
      trackingProvider?: string
      notificationProvider: string
      supportProvider?: string
    }
  }
  liveStats: {
    productCount: number
    variantCount: number
    regionCount: number
  }
}

const GUARDRAIL_KEYS = ["gD04", "gD05", "gD06", "gD08", "gD09"] as const

const ExportShopTenantOverviewPage = () => {
  const { t } = useTranslation("exportshop")
  const [payload, setPayload] = useState<TenantOverviewPayload | null>(null)

  useEffect(() => {
    let active = true
    fetch("/admin/exportshop/tenant-overview", { credentials: "include" })
      .then((res) => (res.ok ? (res.json() as Promise<TenantOverviewPayload>) : null))
      .then((json) => {
        if (active && json) setPayload(json)
      })
      .catch(() => undefined)
    return () => {
      active = false
    }
  }, [])

  const data = payload?.overview
  const stats = payload?.liveStats

  return (
    <div className="flex flex-col gap-y-4">
      <Container className="divide-y p-0">
        <div className="flex items-start justify-between px-6 py-5">
          <div>
            <Heading level="h1">{t("overview.title")}</Heading>
            <Text size="small" className="text-ui-fg-subtle mt-1">
              {t("overview.subtitle")}
            </Text>
          </div>
          {data && (
            <div className="flex items-center gap-x-2">
              <Badge size="small" color="blue">
                {data.legalEntityCountry} Entity
              </Badge>
              <Badge size="small" color="grey">
                {data.tenantId}
              </Badge>
              <Copy content={data.tenantId} />
            </div>
          )}
        </div>

        {/* Active Compliance Guardrails Strip */}
        <div className="bg-ui-bg-subtle px-6 py-4">
          <Text size="xsmall" weight="plus" className="text-ui-fg-subtle uppercase tracking-wide">
            {t("overview.guardrailsTitle")}
          </Text>
          <div className="mt-2.5 flex flex-wrap gap-2">
            {GUARDRAIL_KEYS.map((gKey) => (
              <div
                key={gKey}
                className="bg-ui-bg-base border-ui-border-base inline-flex items-center gap-x-1.5 rounded-md border px-2.5 py-1"
              >
                <CheckCircleSolid className="text-ui-tag-green-icon" />
                <Text size="xsmall" weight="plus">
                  {t(`overview.${gKey}`)}
                </Text>
              </div>
            ))}
          </div>
        </div>
      </Container>

      {!data ? (
        <Container className="px-6 py-8">
          <Text size="small" className="text-ui-fg-subtle">
            {t("common.loading")}
          </Text>
        </Container>
      ) : (
        <>
          {/* KPI Metric Strip */}
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
            <Container className="p-5">
              <Text size="xsmall" className="text-ui-fg-subtle">
                {t("overview.kpiMarkets")}
              </Text>
              <Heading level="h2" className="mt-1 text-2xl">
                {data.markets.length}
              </Heading>
              <Text size="xsmall" className="text-ui-fg-muted mt-1">
                {data.markets.map((m) => m.currency).join(" · ")}
              </Text>
            </Container>

            <Container className="p-5">
              <Text size="xsmall" className="text-ui-fg-subtle">
                {t("overview.kpiLocations")}
              </Text>
              <Heading level="h2" className="mt-1 text-2xl">
                {data.stockLocations.length}
              </Heading>
              <Text size="xsmall" className="text-ui-fg-muted mt-1">
                {data.routingStrategy}
              </Text>
            </Container>

            <Container className="p-5">
              <Text size="xsmall" className="text-ui-fg-subtle">
                {t("overview.kpiProducts")}
              </Text>
              <Heading level="h2" className="mt-1 text-2xl">
                {stats?.productCount ?? 0}{" "}
                <span className="text-ui-fg-subtle text-sm font-normal">
                  / {stats?.variantCount ?? 0} SKU
                </span>
              </Heading>
              <Text size="xsmall" className="text-ui-fg-muted mt-1">
                PostgreSQL Live
              </Text>
            </Container>

            <Container className="p-5">
              <Text size="xsmall" className="text-ui-fg-subtle">
                {t("overview.kpiRegions")}
              </Text>
              <Heading level="h2" className="mt-1 text-2xl">
                {stats?.regionCount ?? data.markets.length}
              </Heading>
              <Text size="xsmall" className="text-ui-fg-muted mt-1">
                {data.locales.join(", ")}
              </Text>
            </Container>
          </div>

          {/* Identity & Localization */}
          <Container className="divide-y p-0">
            <div className="px-6 py-4">
              <Heading level="h2">{t("overview.identityTitle")}</Heading>
            </div>
            <div className="grid grid-cols-2 px-6 py-3.5">
              <Text size="small" weight="plus" className="text-ui-fg-subtle">
                {t("overview.brandName")}
              </Text>
              <Text size="small">{data.tenantName}</Text>
            </div>
            <div className="grid grid-cols-2 px-6 py-3.5">
              <Text size="small" weight="plus" className="text-ui-fg-subtle">
                {t("overview.legalEntity")}
              </Text>
              <div>
                <Badge size="small" color="blue">
                  {data.legalEntityCountry}
                </Badge>
              </div>
            </div>
            <div className="grid grid-cols-2 px-6 py-3.5">
              <Text size="small" weight="plus" className="text-ui-fg-subtle">
                {t("overview.locales")}
              </Text>
              <div className="flex flex-wrap gap-1.5">
                {data.locales.map((loc) => (
                  <Badge
                    key={loc}
                    size="2xsmall"
                    color={loc === data.defaultLocale ? "green" : "grey"}
                  >
                    {loc}
                  </Badge>
                ))}
              </div>
            </div>
            <div className="grid grid-cols-2 px-6 py-3.5">
              <Text size="small" weight="plus" className="text-ui-fg-subtle">
                {t("overview.salesModes")}
              </Text>
              <div className="flex flex-wrap gap-1.5">
                {data.salesModes.map((mode) => (
                  <Badge key={mode} size="2xsmall" color="purple">
                    {t(`widget.modes.${mode}`, { defaultValue: mode })}
                  </Badge>
                ))}
              </div>
            </div>
          </Container>

          {/* Markets & Tax Table */}
          <Container className="divide-y p-0">
            <div className="px-6 py-4">
              <Heading level="h2">{t("overview.marketsTitle")}</Heading>
            </div>
            <Table>
              <Table.Header>
                <Table.Row>
                  <Table.HeaderCell>{t("overview.colMarket")}</Table.HeaderCell>
                  <Table.HeaderCell>{t("overview.colCurrency")}</Table.HeaderCell>
                  <Table.HeaderCell>{t("overview.colTax")}</Table.HeaderCell>
                  <Table.HeaderCell>{t("overview.colCountries")}</Table.HeaderCell>
                </Table.Row>
              </Table.Header>
              <Table.Body>
                {data.markets.map((m) => (
                  <Table.Row key={m.id}>
                    <Table.Cell>
                      <Text size="small" weight="plus">
                        {m.name}
                      </Text>
                    </Table.Cell>
                    <Table.Cell>
                      <Badge size="small" color="grey">
                        {m.currency}
                      </Badge>
                    </Table.Cell>
                    <Table.Cell>
                      <div className="flex items-center gap-x-2">
                        <StatusBadge color={m.taxInclusive ? "blue" : "orange"}>
                          {m.taxInclusive
                            ? t("overview.taxIncl")
                            : t("overview.taxExcl")}
                        </StatusBadge>
                        <Text size="xsmall" className="text-ui-fg-subtle">
                          ({m.taxProvider})
                        </Text>
                      </div>
                    </Table.Cell>
                    <Table.Cell>
                      <div className="flex flex-wrap gap-1">
                        {m.countries.map((c) => (
                          <Badge key={c} size="2xsmall" color="grey">
                            {c.toUpperCase()}
                          </Badge>
                        ))}
                      </div>
                    </Table.Cell>
                  </Table.Row>
                ))}
              </Table.Body>
            </Table>
          </Container>

          {/* Fulfillment & Adapters Two-Column Layout */}
          <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
            <Container className="divide-y p-0">
              <div className="flex items-center justify-between px-6 py-4">
                <Heading level="h2">{t("overview.fulfillmentTitle")}</Heading>
                <Badge size="small" color="green">
                  {data.routingStrategy}
                </Badge>
              </div>
              {data.highValue && (
                <div className="bg-ui-bg-subtle flex items-center justify-between px-6 py-3">
                  <Text size="xsmall" weight="plus" className="text-ui-fg-subtle">
                    {t("overview.highValueRule")}
                  </Text>
                  <Badge size="2xsmall" color="orange">
                    ≥ {data.highValue.threshold} {data.highValue.currency} →{" "}
                    {data.highValue.provider}
                  </Badge>
                </div>
              )}
              <div className="divide-y">
                {data.stockLocations.map((loc) => (
                  <div key={loc.id} className="flex flex-col gap-y-1.5 px-6 py-4">
                    <div className="flex items-center justify-between">
                      <Text size="small" weight="plus">
                        {loc.name}
                      </Text>
                      <Badge size="2xsmall" color="blue">
                        {loc.provider}
                      </Badge>
                    </div>
                    <div className="flex items-center justify-between">
                      <Text size="xsmall" className="text-ui-fg-subtle">
                        {loc.id} · {loc.mode}
                      </Text>
                      <Text size="xsmall" className="text-ui-fg-subtle">
                        {t("overview.serves")}: {loc.serves.join(", ").toUpperCase()}
                      </Text>
                    </div>
                  </div>
                ))}
              </div>
            </Container>

            <Container className="divide-y p-0">
              <div className="px-6 py-4">
                <Heading level="h2">{t("overview.adaptersTitle")}</Heading>
              </div>
              <div className="grid grid-cols-2 items-center px-6 py-3.5">
                <Text size="small" weight="plus" className="text-ui-fg-subtle">
                  {t("overview.catPayments")}
                </Text>
                <div className="flex flex-wrap gap-1.5">
                  {data.integrations.paymentProviders.map((p) => (
                    <Badge key={p} size="small" color="green">
                      {p}
                    </Badge>
                  ))}
                </div>
              </div>
              <div className="grid grid-cols-2 items-center px-6 py-3.5">
                <Text size="small" weight="plus" className="text-ui-fg-subtle">
                  {t("overview.catTax")}
                </Text>
                <div className="flex flex-wrap gap-1.5">
                  {data.integrations.taxProviders.map((tp) => (
                    <Badge key={tp} size="small" color="grey">
                      {tp}
                    </Badge>
                  ))}
                </div>
              </div>
              <div className="grid grid-cols-2 items-center px-6 py-3.5">
                <Text size="small" weight="plus" className="text-ui-fg-subtle">
                  {t("overview.catTracking")}
                </Text>
                <div>
                  <Badge size="small" color="blue">
                    {data.integrations.trackingProvider || "manual"}
                  </Badge>
                </div>
              </div>
              <div className="grid grid-cols-2 items-center px-6 py-3.5">
                <Text size="small" weight="plus" className="text-ui-fg-subtle">
                  {t("overview.catEmail")}
                </Text>
                <div>
                  <Badge size="small" color="purple">
                    {data.integrations.notificationProvider}
                  </Badge>
                </div>
              </div>
              <div className="grid grid-cols-2 items-center px-6 py-3.5">
                <Text size="small" weight="plus" className="text-ui-fg-subtle">
                  {t("overview.catCompliance")}
                </Text>
                <div className="flex flex-wrap gap-1.5">
                  <StatusBadge color="green">GDPR Export / Erase</StatusBadge>
                  {data.integrations.supportProvider && (
                    <Badge size="small" color="orange">
                      {data.integrations.supportProvider}
                    </Badge>
                  )}
                </div>
              </div>
            </Container>
          </div>
        </>
      )}
    </div>
  )
}

export const config = defineRouteConfig({
  label: "nav.overview",
  icon: BuildingStorefront,
  translationNs: "exportshop",
})

export default ExportShopTenantOverviewPage
