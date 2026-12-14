import { defineWidgetConfig } from "@medusajs/admin-sdk"
import { PencilSquare } from "@medusajs/icons"
import {
  Badge,
  Button,
  Container,
  Copy,
  Drawer,
  Heading,
  Input,
  Label,
  Select,
  StatusBadge,
  Table,
  Text,
  toast,
} from "@medusajs/ui"
import { useCallback, useEffect, useMemo, useState, type FormEvent } from "react"
import { useTranslation } from "react-i18next"

interface VariantItem {
  id: string
  title?: string
  sku?: string | null
  metadata?: Record<string, unknown> | null
}

interface ProductDetailData {
  id: string
  title?: string
  metadata?: Record<string, unknown> | null
  variants?: VariantItem[]
}

interface VariantCustomsState {
  hs_code: string
  origin_country: string
  material: string
  customs_value: number
  customs_currency: string
  weight_grams: number
  dimensions_cm: { length: number; width: number; height: number }
  version: number
}

const SALES_MODE_KEYS = [
  "online_purchase",
  "inquiry",
  "waitlist",
  "showcase_only",
] as const

function salesModeColor(
  mode: string
): "green" | "blue" | "orange" | "grey" {
  if (mode === "online_purchase") return "green"
  if (mode === "inquiry") return "blue"
  if (mode === "waitlist") return "orange"
  return "grey"
}

const ProductExportShopWidget = ({ data }: { data: ProductDetailData }) => {
  const { t } = useTranslation("exportshop")
  const initialMeta = data.metadata ?? {}

  const [salesMode, setSalesMode] = useState<string>(
    typeof initialMeta.sales_mode === "string"
      ? initialMeta.sales_mode
      : "online_purchase"
  )
  const [externalRef, setExternalRef] = useState<string>(
    typeof initialMeta.external_ref === "string" ? initialMeta.external_ref : ""
  )
  const [productVersion, setProductVersion] = useState<number>(0)
  const [productDrawerOpen, setProductDrawerOpen] = useState(false)

  const variants = useMemo(() => data.variants ?? [], [data.variants])
  const [customsByVariant, setCustomsByVariant] = useState<
    Record<string, VariantCustomsState>
  >({})
  const [editingVariant, setEditingVariant] = useState<VariantItem | null>(null)

  // Form states for SKU Drawer
  const [hsCode, setHsCode] = useState("")
  const [originCountry, setOriginCountry] = useState("CN")
  const [material, setMaterial] = useState("")
  const [customsValue, setCustomsValue] = useState("")
  const [customsCurrency, setCustomsCurrency] = useState("USD")
  const [weightGrams, setWeightGrams] = useState("")
  const [lengthCm, setLengthCm] = useState("")
  const [widthCm, setWidthCm] = useState("")
  const [heightCm, setHeightCm] = useState("")
  const [saving, setSaving] = useState(false)

  const loadMetadata = useCallback(async () => {
    try {
      const pRes = await fetch(
        `/admin/exportshop/catalog-metadata?entityType=product&entityId=${encodeURIComponent(data.id)}`,
        { credentials: "include" }
      )
      if (pRes.ok) {
        const pJson = await pRes.json()
        const rec = pJson?.record?.data as Record<string, unknown> | undefined
        if (rec) {
          if (typeof rec.sales_mode === "string") setSalesMode(rec.sales_mode)
          if (typeof rec.external_ref === "string")
            setExternalRef(rec.external_ref)
          if (typeof rec.version === "number") setProductVersion(rec.version)
        }
      }

      const entries = await Promise.all(
        variants.map(async (v) => {
          const vRes = await fetch(
            `/admin/exportshop/catalog-metadata?entityType=variant&entityId=${encodeURIComponent(v.id)}`,
            { credentials: "include" }
          )
          if (!vRes.ok) return null
          const vJson = await vRes.json()
          const rec = vJson?.record?.data as VariantCustomsState | undefined
          return rec ? ([v.id, rec] as const) : null
        })
      )
      const nextMap: Record<string, VariantCustomsState> = {}
      for (const entry of entries) {
        if (entry) nextMap[entry[0]] = entry[1]
      }
      setCustomsByVariant(nextMap)
    } catch {
      // ignore initial fetch error
    }
  }, [data.id, variants])

  useEffect(() => {
    void loadMetadata()
  }, [loadMetadata])

  function openSkuDrawer(variant: VariantItem) {
    const existing = customsByVariant[variant.id]
    setEditingVariant(variant)
    setHsCode(existing?.hs_code ?? "691200")
    setOriginCountry(existing?.origin_country ?? "CN")
    setMaterial(existing?.material ?? "Stoneware / Glazed Ceramic")
    setCustomsValue(String(existing?.customs_value ?? 48))
    setCustomsCurrency(existing?.customs_currency ?? "USD")
    setWeightGrams(String(existing?.weight_grams ?? 680))
    setLengthCm(String(existing?.dimensions_cm?.length ?? 24))
    setWidthCm(String(existing?.dimensions_cm?.width ?? 20))
    setHeightCm(String(existing?.dimensions_cm?.height ?? 16))
  }

  async function handleSaveProduct(event: FormEvent) {
    event.preventDefault()
    setSaving(true)
    try {
      const res = await fetch("/admin/exportshop/catalog-metadata", {
        method: "POST",
        credentials: "include",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          entityType: "product",
          entityId: data.id,
          expectVersion: productVersion,
          data: {
            sales_mode: salesMode,
            external_ref: externalRef.trim() || undefined,
          },
        }),
      })
      const json = await res.json()
      if (!res.ok) {
        toast.error(json.message || "Save failed")
      } else {
        setProductVersion(json.record.data.version)
        setProductDrawerOpen(false)
        toast.success(t("widget.savedProduct"))
      }
    } catch {
      toast.error("Network error")
    } finally {
      setSaving(false)
    }
  }

  async function handleSaveSku(event: FormEvent) {
    event.preventDefault()
    if (!editingVariant) return
    setSaving(true)
    const currentVersion = customsByVariant[editingVariant.id]?.version ?? 0
    try {
      const res = await fetch("/admin/exportshop/catalog-metadata", {
        method: "POST",
        credentials: "include",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          entityType: "variant",
          entityId: editingVariant.id,
          expectVersion: currentVersion,
          data: {
            hs_code: hsCode,
            origin_country: originCountry,
            material,
            customs_value: Number(customsValue),
            customs_currency: customsCurrency,
            weight_grams: Number(weightGrams),
            dimensions_cm: {
              length: Number(lengthCm),
              width: Number(widthCm),
              height: Number(heightCm),
            },
          },
        }),
      })
      const json = await res.json()
      if (!res.ok) {
        const detail = Array.isArray(json.issues)
          ? json.issues
              .map((i: { field: string; message: string }) => `${i.field}: ${i.message}`)
              .join("; ")
          : json.message
        toast.error(detail || "Validation failed")
      } else {
        setCustomsByVariant((prev) => ({
          ...prev,
          [editingVariant.id]: json.record.data as VariantCustomsState,
        }))
        setEditingVariant(null)
        toast.success(t("widget.savedSku"))
      }
    } catch {
      toast.error("Network error")
    } finally {
      setSaving(false)
    }
  }

  return (
    <Container className="divide-y p-0">
      <div className="flex items-center justify-between px-6 py-4">
        <div>
          <div className="flex items-center gap-x-2">
            <Heading level="h2">{t("widget.title")}</Heading>
            <Badge size="2xsmall" color="grey">
              v{productVersion} · A-02
            </Badge>
          </div>
          <Text size="small" className="text-ui-fg-subtle mt-1">
            {t("widget.subtitle")}
          </Text>
        </div>
        <Button
          size="small"
          variant="secondary"
          onClick={() => setProductDrawerOpen(true)}
        >
          <PencilSquare />
          {t("widget.editProduct")}
        </Button>
      </div>

      <div className="text-ui-fg-subtle grid grid-cols-2 items-center px-6 py-4">
        <Text size="small" leading="compact" weight="plus">
          {t("widget.salesMode")}
        </Text>
        <div>
          <StatusBadge color={salesModeColor(salesMode)}>
            {t(`widget.modes.${salesMode}`, { defaultValue: salesMode })}
          </StatusBadge>
        </div>
      </div>

      <div className="text-ui-fg-subtle grid grid-cols-2 items-center px-6 py-4">
        <Text size="small" leading="compact" weight="plus">
          {t("widget.externalRef")}
        </Text>
        <div className="flex items-center gap-x-2">
          {externalRef ? (
            <>
              <Badge size="small" color="blue">
                {externalRef}
              </Badge>
              <Copy content={externalRef} />
            </>
          ) : (
            <Text size="small" className="text-ui-fg-muted">
              {t("widget.notLinked")}
            </Text>
          )}
        </div>
      </div>

      {variants.length > 0 && (
        <div className="px-0 py-2">
          <div className="px-6 py-3">
            <Heading level="h3" className="text-sm font-medium">
              {t("widget.skuTitle")}
            </Heading>
            <Text size="xsmall" className="text-ui-fg-subtle">
              {t("widget.skuSubtitle")}
            </Text>
          </div>
          <Table>
            <Table.Header>
              <Table.Row>
                <Table.HeaderCell>{t("widget.colVariant")}</Table.HeaderCell>
                <Table.HeaderCell>{t("widget.colHsCode")}</Table.HeaderCell>
                <Table.HeaderCell>{t("widget.colOrigin")}</Table.HeaderCell>
                <Table.HeaderCell>{t("widget.colDeclared")}</Table.HeaderCell>
                <Table.HeaderCell>{t("widget.colWeightDim")}</Table.HeaderCell>
                <Table.HeaderCell>{t("widget.colReadiness")}</Table.HeaderCell>
                <Table.HeaderCell className="text-right">
                  {t("common.actions")}
                </Table.HeaderCell>
              </Table.Row>
            </Table.Header>
            <Table.Body>
              {variants.map((v) => {
                const c = customsByVariant[v.id]
                return (
                  <Table.Row key={v.id}>
                    <Table.Cell>
                      <div className="flex flex-col">
                        <Text size="small" weight="plus">
                          {v.title || v.id}
                        </Text>
                        {v.sku && (
                          <Text size="xsmall" className="text-ui-fg-subtle">
                            {v.sku}
                          </Text>
                        )}
                      </div>
                    </Table.Cell>
                    <Table.Cell>
                      {c ? (
                        <Badge size="2xsmall" color="grey">
                          {c.hs_code}
                        </Badge>
                      ) : (
                        "—"
                      )}
                    </Table.Cell>
                    <Table.Cell>{c?.origin_country ?? "—"}</Table.Cell>
                    <Table.Cell>
                      {c ? `${c.customs_value} ${c.customs_currency}` : "—"}
                    </Table.Cell>
                    <Table.Cell>
                      {c
                        ? `${c.weight_grams}g · ${c.dimensions_cm.length}×${c.dimensions_cm.width}×${c.dimensions_cm.height}cm`
                        : "—"}
                    </Table.Cell>
                    <Table.Cell>
                      <StatusBadge color={c ? "green" : "orange"}>
                        {c
                          ? `${t("widget.ready")} (v${c.version})`
                          : t("widget.incomplete")}
                      </StatusBadge>
                    </Table.Cell>
                    <Table.Cell className="text-right">
                      <Button
                        size="small"
                        variant="transparent"
                        onClick={() => openSkuDrawer(v)}
                      >
                        <PencilSquare />
                        {t("widget.editCustoms")}
                      </Button>
                    </Table.Cell>
                  </Table.Row>
                )
              })}
            </Table.Body>
          </Table>
        </div>
      )}

      {/* Product Sales Mode Drawer */}
      <Drawer open={productDrawerOpen} onOpenChange={setProductDrawerOpen}>
        <Drawer.Content>
          <form onSubmit={handleSaveProduct} className="flex h-full flex-col">
            <Drawer.Header>
              <Drawer.Title>{t("widget.drawerProductTitle")}</Drawer.Title>
            </Drawer.Header>
            <Drawer.Body className="flex flex-1 flex-col gap-y-4 p-6">
              <div className="flex flex-col gap-y-2">
                <Label>{t("widget.salesMode")}</Label>
                <Select value={salesMode} onValueChange={setSalesMode}>
                  <Select.Trigger>
                    <Select.Value />
                  </Select.Trigger>
                  <Select.Content>
                    {SALES_MODE_KEYS.map((mode) => (
                      <Select.Item key={mode} value={mode}>
                        {t(`widget.modes.${mode}`)}
                      </Select.Item>
                    ))}
                  </Select.Content>
                </Select>
              </div>
              <div className="flex flex-col gap-y-2">
                <Label>{t("widget.externalRef")}</Label>
                <Input
                  value={externalRef}
                  onChange={(e) => setExternalRef(e.target.value)}
                  placeholder={t("widget.externalRefPlaceholder")}
                />
              </div>
            </Drawer.Body>
            <Drawer.Footer>
              <Drawer.Close asChild>
                <Button variant="secondary" size="small" type="button">
                  {t("common.cancel")}
                </Button>
              </Drawer.Close>
              <Button size="small" type="submit" isLoading={saving}>
                {t("common.save")}
              </Button>
            </Drawer.Footer>
          </form>
        </Drawer.Content>
      </Drawer>

      {/* SKU Customs Drawer */}
      <Drawer
        open={Boolean(editingVariant)}
        onOpenChange={(open) => {
          if (!open) setEditingVariant(null)
        }}
      >
        <Drawer.Content>
          <form onSubmit={handleSaveSku} className="flex h-full flex-col">
            <Drawer.Header>
              <Drawer.Title>
                {t("widget.drawerSkuTitle")} —{" "}
                {editingVariant?.title || editingVariant?.sku}
              </Drawer.Title>
            </Drawer.Header>
            <Drawer.Body className="flex flex-1 flex-col gap-y-4 overflow-y-auto p-6">
              <div className="grid grid-cols-2 gap-4">
                <div className="flex flex-col gap-y-2">
                  <Label>{t("widget.colHsCode")}</Label>
                  <Input
                    value={hsCode}
                    onChange={(e) => setHsCode(e.target.value)}
                    placeholder="6912.00.10"
                    required
                  />
                  <Text size="xsmall" className="text-ui-fg-subtle">
                    {t("widget.hsCodeHint")}
                  </Text>
                </div>
                <div className="flex flex-col gap-y-2">
                  <Label>{t("widget.originCountry")}</Label>
                  <Input
                    value={originCountry}
                    onChange={(e) =>
                      setOriginCountry(e.target.value.toUpperCase())
                    }
                    maxLength={2}
                    placeholder="CN"
                    required
                  />
                </div>
              </div>

              <div className="flex flex-col gap-y-2">
                <Label>{t("widget.material")}</Label>
                <Input
                  value={material}
                  onChange={(e) => setMaterial(e.target.value)}
                  required
                />
              </div>

              <div className="grid grid-cols-3 gap-4">
                <div className="flex flex-col gap-y-2">
                  <Label>{t("widget.customsValue")}</Label>
                  <Input
                    type="number"
                    step="0.01"
                    value={customsValue}
                    onChange={(e) => setCustomsValue(e.target.value)}
                    required
                  />
                </div>
                <div className="flex flex-col gap-y-2">
                  <Label>{t("widget.currency")}</Label>
                  <Select
                    value={customsCurrency}
                    onValueChange={setCustomsCurrency}
                  >
                    <Select.Trigger>
                      <Select.Value />
                    </Select.Trigger>
                    <Select.Content>
                      {["USD", "EUR", "GBP", "JPY"].map((c) => (
                        <Select.Item key={c} value={c}>
                          {c}
                        </Select.Item>
                      ))}
                    </Select.Content>
                  </Select>
                </div>
                <div className="flex flex-col gap-y-2">
                  <Label>{t("widget.weightGrams")}</Label>
                  <Input
                    type="number"
                    value={weightGrams}
                    onChange={(e) => setWeightGrams(e.target.value)}
                    required
                  />
                </div>
              </div>

              <div className="grid grid-cols-3 gap-4">
                <div className="flex flex-col gap-y-2">
                  <Label>{t("widget.lengthCm")}</Label>
                  <Input
                    type="number"
                    step="0.1"
                    value={lengthCm}
                    onChange={(e) => setLengthCm(e.target.value)}
                    required
                  />
                </div>
                <div className="flex flex-col gap-y-2">
                  <Label>{t("widget.widthCm")}</Label>
                  <Input
                    type="number"
                    step="0.1"
                    value={widthCm}
                    onChange={(e) => setWidthCm(e.target.value)}
                    required
                  />
                </div>
                <div className="flex flex-col gap-y-2">
                  <Label>{t("widget.heightCm")}</Label>
                  <Input
                    type="number"
                    step="0.1"
                    value={heightCm}
                    onChange={(e) => setHeightCm(e.target.value)}
                    required
                  />
                </div>
              </div>
            </Drawer.Body>
            <Drawer.Footer>
              <Button
                variant="secondary"
                size="small"
                type="button"
                onClick={() => setEditingVariant(null)}
              >
                {t("common.cancel")}
              </Button>
              <Button size="small" type="submit" isLoading={saving}>
                {t("common.save")}
              </Button>
            </Drawer.Footer>
          </form>
        </Drawer.Content>
      </Drawer>
    </Container>
  )
}

export const config = defineWidgetConfig({
  zone: "product.details.after",
})

export default ProductExportShopWidget
