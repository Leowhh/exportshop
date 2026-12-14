import { defineRouteConfig } from "@medusajs/admin-sdk"
import {
  ArrowUpRightOnBox,
  ChatBubbleLeftRight,
  Plus,
} from "@medusajs/icons"
import {
  Badge,
  Button,
  Container,
  Drawer,
  Heading,
  Input,
  Label,
  Select,
  StatusBadge,
  Table,
  Tabs,
  Text,
  Textarea,
  toast,
} from "@medusajs/ui"
import { useCallback, useEffect, useMemo, useState, type FormEvent } from "react"
import { useTranslation } from "react-i18next"

interface LeadItem {
  id: string
  contact: string
  channel: "email" | "whatsapp" | "wechat"
  productId: string
  productTitle: string
  variantId: string
  pageUrl: string
  locale: string
  status: "new" | "following_up" | "converted" | "closed"
  version: number
  message?: string
  operatorNote?: string
  createdAt: string
}

interface WaitlistItem {
  id: string
  variantId: string
  productTitle: string
  email: string
  locale: string
  status: "pending" | "notified"
  version: number
  createdAt: string
  notifiedAt?: string
}

function leadStatusColor(
  status: string
): "orange" | "blue" | "green" | "grey" {
  if (status === "new") return "orange"
  if (status === "following_up") return "blue"
  if (status === "converted") return "green"
  return "grey"
}

const ExportShopLeadsPage = () => {
  const { t } = useTranslation("exportshop")
  const [tab, setTab] = useState("inquiries")
  const [leads, setLeads] = useState<LeadItem[]>([])
  const [waitlist, setWaitlist] = useState<WaitlistItem[]>([])
  const [search, setSearch] = useState("")
  const [busy, setBusy] = useState(false)

  // New Lead Drawer
  const [newLeadOpen, setNewLeadOpen] = useState(false)
  const [channel, setChannel] = useState<"whatsapp" | "email" | "wechat">(
    "whatsapp"
  )
  const [contact, setContact] = useState("")
  const [productTitle, setProductTitle] = useState(
    "Monolith Travertine Dining Table"
  )
  const [variantId, setVariantId] = useState("Custom Dimension")
  const [leadMsg, setLeadMsg] = useState("")

  // Follow-Up Drawer
  const [activeLeadId, setActiveLeadId] = useState<string | null>(null)
  const [operatorNote, setOperatorNote] = useState("")

  // New Waitlist Drawer
  const [newWaitOpen, setNewWaitOpen] = useState(false)
  const [waitEmail, setWaitEmail] = useState("")
  const [waitProduct, setWaitProduct] = useState(
    "Edition 04 Cast Aluminum Lamp"
  )
  const [waitSku, setWaitSku] = useState("SKU-LAMP-ED04")

  const refresh = useCallback(async () => {
    const res = await fetch("/admin/exportshop/leads", {
      credentials: "include",
    })
    if (!res.ok) throw new Error(`HTTP ${res.status}`)
    const json = (await res.json()) as {
      leads: LeadItem[]
      waitlist: WaitlistItem[]
    }
    setLeads(json.leads)
    setWaitlist(json.waitlist)
  }, [])

  useEffect(() => {
    void refresh().catch(() => undefined)
  }, [refresh])

  const activeLead = useMemo(
    () => leads.find((l) => l.id === activeLeadId) ?? null,
    [leads, activeLeadId]
  )

  const filteredLeads = useMemo(() => {
    const q = search.trim().toLowerCase()
    if (!q) return leads
    return leads.filter(
      (l) =>
        l.contact.toLowerCase().includes(q) ||
        l.productTitle.toLowerCase().includes(q) ||
        (l.message ?? "").toLowerCase().includes(q)
    )
  }, [leads, search])

  const kpis = useMemo(
    () => ({
      newCount: leads.filter((l) => l.status === "new").length,
      followingCount: leads.filter((l) => l.status === "following_up").length,
      convertedCount: leads.filter((l) => l.status === "converted").length,
      pendingWaitlist: waitlist.filter((w) => w.status === "pending").length,
    }),
    [leads, waitlist]
  )

  async function handleCreateLead(event: FormEvent) {
    event.preventDefault()
    if (!contact.trim()) return
    setBusy(true)
    try {
      const res = await fetch("/admin/exportshop/leads", {
        method: "POST",
        credentials: "include",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          action: "create_lead",
          channel,
          contact,
          productTitle,
          variantId,
          message: leadMsg,
        }),
      })
      const json = await res.json()
      if (!res.ok) {
        toast.error(json.message || "Failed to create inquiry")
      } else {
        setNewLeadOpen(false)
        setContact("")
        setLeadMsg("")
        await refresh()
        toast.success(
          json.mergedExisting
            ? "Merged into existing 24h lead (I-06)"
            : "Bespoke inquiry recorded"
        )
      }
    } catch {
      toast.error("Network error")
    } finally {
      setBusy(false)
    }
  }

  async function handleCreateWaitlist(event: FormEvent) {
    event.preventDefault()
    if (!waitEmail.trim()) return
    setBusy(true)
    try {
      const res = await fetch("/admin/exportshop/leads", {
        method: "POST",
        credentials: "include",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          action: "subscribe_waitlist",
          email: waitEmail,
          productTitle: waitProduct,
          variantId: waitSku,
        }),
      })
      const json = await res.json()
      if (!res.ok) {
        toast.error(json.message || "Failed")
      } else {
        setNewWaitOpen(false)
        setWaitEmail("")
        await refresh()
        toast.success(
          json.alreadySubscribed
            ? "Already subscribed (I-07 deduplicated)"
            : "Added to restock waitlist"
        )
      }
    } catch {
      toast.error("Network error")
    } finally {
      setBusy(false)
    }
  }

  async function advanceLead(
    lead: LeadItem,
    to: "following_up" | "converted" | "closed"
  ) {
    setBusy(true)
    try {
      const res = await fetch("/admin/exportshop/leads", {
        method: "POST",
        credentials: "include",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          action: "update_lead_status",
          leadId: lead.id,
          to,
          expectVersion: lead.version,
          operatorNote,
        }),
      })
      const json = await res.json()
      if (!res.ok) {
        toast.error(json.message || "Failed to update lead")
      } else {
        await refresh()
        toast.success(t(`leads.leadStatus.${to}`))
      }
    } catch {
      toast.error("Network error")
    } finally {
      setBusy(false)
    }
  }

  async function triggerVariantRestock(sku: string) {
    setBusy(true)
    try {
      const res = await fetch("/admin/exportshop/leads", {
        method: "POST",
        credentials: "include",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          action: "trigger_restock",
          variantId: sku,
          newAvailable: 12,
        }),
      })
      const json = await res.json()
      if (!res.ok) {
        toast.error(json.message || "Restock failed")
      } else {
        await refresh()
        toast.success(
          t("leads.restockToast", { count: json.notifiedCount ?? 0 })
        )
      }
    } catch {
      toast.error("Network error")
    } finally {
      setBusy(false)
    }
  }

  function openOutreach(lead: LeadItem) {
    const summary = `Regarding your inquiry on ${lead.productTitle} (${lead.variantId}): ${lead.pageUrl}`
    if (lead.channel === "whatsapp") {
      const digits = lead.contact.replace(/[^\d]/g, "")
      window.open(
        `https://wa.me/${digits}?text=${encodeURIComponent(summary)}`,
        "_blank",
        "noopener"
      )
      return
    }
    if (lead.channel === "email") {
      window.location.href = `mailto:${encodeURIComponent(lead.contact)}?subject=${encodeURIComponent(`Bespoke Inquiry: ${lead.productTitle}`)}&body=${encodeURIComponent(summary)}`
      return
    }
    void navigator.clipboard?.writeText(`${lead.contact}\n${summary}`)
    toast.success(t("common.copied"))
  }

  return (
    <div className="flex flex-col gap-y-4">
      <Container className="flex items-start justify-between px-6 py-5">
        <div>
          <Heading level="h1">{t("leads.title")}</Heading>
          <Text size="small" className="text-ui-fg-subtle mt-1">
            {t("leads.subtitle")}
          </Text>
        </div>
        <div className="flex items-center gap-x-2">
          <Button
            size="small"
            variant="secondary"
            onClick={() => setNewWaitOpen(true)}
          >
            <Plus />
            {t("leads.newWaitlist")}
          </Button>
          <Button size="small" onClick={() => setNewLeadOpen(true)}>
            <Plus />
            {t("leads.newLead")}
          </Button>
        </div>
      </Container>

      {/* KPI Cards */}
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <Container className="p-5">
          <Text size="xsmall" className="text-ui-fg-subtle">
            {t("leads.kpiNew")}
          </Text>
          <Heading level="h2" className="mt-1 text-2xl">
            {kpis.newCount}
          </Heading>
        </Container>
        <Container className="p-5">
          <Text size="xsmall" className="text-ui-fg-subtle">
            {t("leads.kpiFollowing")}
          </Text>
          <Heading level="h2" className="mt-1 text-2xl">
            {kpis.followingCount}
          </Heading>
        </Container>
        <Container className="p-5">
          <Text size="xsmall" className="text-ui-fg-subtle">
            {t("leads.kpiConverted")}
          </Text>
          <Heading level="h2" className="mt-1 text-2xl">
            {kpis.convertedCount}
          </Heading>
        </Container>
        <Container className="p-5">
          <Text size="xsmall" className="text-ui-fg-subtle">
            {t("leads.kpiWaitlistPending")}
          </Text>
          <Heading level="h2" className="mt-1 text-2xl">
            {kpis.pendingWaitlist}
          </Heading>
        </Container>
      </div>

      <Container className="divide-y p-0">
        <Tabs value={tab} onValueChange={setTab}>
          <div className="flex flex-wrap items-center justify-between gap-4 px-6 py-4">
            <Tabs.List>
              <Tabs.Trigger value="inquiries">
                {t("leads.tabInquiries")} ({leads.length})
              </Tabs.Trigger>
              <Tabs.Trigger value="waitlist">
                {t("leads.tabWaitlist")} ({waitlist.length})
              </Tabs.Trigger>
            </Tabs.List>
            {tab === "inquiries" && (
              <div className="w-full sm:w-72">
                <Input
                  size="small"
                  type="search"
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  placeholder={t("leads.searchLeads")}
                />
              </div>
            )}
          </div>

          <Tabs.Content value="inquiries">
            <Table>
              <Table.Header>
                <Table.Row>
                  <Table.HeaderCell>{t("leads.colContact")}</Table.HeaderCell>
                  <Table.HeaderCell>{t("leads.colProduct")}</Table.HeaderCell>
                  <Table.HeaderCell>{t("leads.colMessage")}</Table.HeaderCell>
                  <Table.HeaderCell>{t("leads.colStatus")}</Table.HeaderCell>
                  <Table.HeaderCell className="text-right">
                    {t("common.actions")}
                  </Table.HeaderCell>
                </Table.Row>
              </Table.Header>
              <Table.Body>
                {filteredLeads.map((lead) => (
                  <Table.Row key={lead.id}>
                    <Table.Cell>
                      <div className="flex flex-col gap-y-1">
                        <Text size="small" weight="plus">
                          {lead.contact}
                        </Text>
                        <div>
                          <Badge
                            size="2xsmall"
                            color={
                              lead.channel === "whatsapp"
                                ? "green"
                                : lead.channel === "wechat"
                                  ? "purple"
                                  : "blue"
                            }
                          >
                            {lead.channel}
                          </Badge>
                        </div>
                      </div>
                    </Table.Cell>
                    <Table.Cell>
                      <div className="flex flex-col">
                        <Text size="small" weight="plus">
                          {lead.productTitle}
                        </Text>
                        <Text size="xsmall" className="text-ui-fg-subtle">
                          {lead.variantId}
                        </Text>
                      </div>
                    </Table.Cell>
                    <Table.Cell className="max-w-xs">
                      <Text size="small" className="line-clamp-2">
                        {lead.message || "—"}
                      </Text>
                      {lead.operatorNote && (
                        <Text size="xsmall" className="text-ui-fg-subtle mt-0.5">
                          ↳ {lead.operatorNote}
                        </Text>
                      )}
                    </Table.Cell>
                    <Table.Cell>
                      <StatusBadge color={leadStatusColor(lead.status)}>
                        {t(`leads.leadStatus.${lead.status}`)} · v{lead.version}
                      </StatusBadge>
                    </Table.Cell>
                    <Table.Cell className="text-right">
                      <Button
                        size="small"
                        variant="secondary"
                        onClick={() => {
                          setActiveLeadId(lead.id)
                          setOperatorNote(lead.operatorNote ?? "")
                        }}
                      >
                        {t("leads.followUp")}
                      </Button>
                    </Table.Cell>
                  </Table.Row>
                ))}
              </Table.Body>
            </Table>
          </Tabs.Content>

          <Tabs.Content value="waitlist">
            <Table>
              <Table.Header>
                <Table.Row>
                  <Table.HeaderCell>{t("leads.colSubscriber")}</Table.HeaderCell>
                  <Table.HeaderCell>{t("leads.colProduct")}</Table.HeaderCell>
                  <Table.HeaderCell>{t("leads.colLocale")}</Table.HeaderCell>
                  <Table.HeaderCell>{t("leads.colWaitStatus")}</Table.HeaderCell>
                  <Table.HeaderCell className="text-right">
                    {t("common.actions")}
                  </Table.HeaderCell>
                </Table.Row>
              </Table.Header>
              <Table.Body>
                {waitlist.map((entry) => (
                  <Table.Row key={entry.id}>
                    <Table.Cell>
                      <Text size="small" weight="plus">
                        {entry.email}
                      </Text>
                    </Table.Cell>
                    <Table.Cell>
                      <div className="flex flex-col">
                        <Text size="small" weight="plus">
                          {entry.productTitle}
                        </Text>
                        <Text size="xsmall" className="text-ui-fg-subtle">
                          {entry.variantId}
                        </Text>
                      </div>
                    </Table.Cell>
                    <Table.Cell>
                      <Badge size="2xsmall" color="grey">
                        {entry.locale}
                      </Badge>
                    </Table.Cell>
                    <Table.Cell>
                      <StatusBadge
                        color={entry.status === "notified" ? "green" : "orange"}
                      >
                        {entry.status === "notified"
                          ? t("leads.waitNotified")
                          : t("leads.waitPending")}
                      </StatusBadge>
                    </Table.Cell>
                    <Table.Cell className="text-right">
                      {entry.status === "pending" ? (
                        <Button
                          size="small"
                          variant="secondary"
                          isLoading={busy}
                          onClick={() =>
                            void triggerVariantRestock(entry.variantId)
                          }
                        >
                          {t("leads.triggerRestock")}
                        </Button>
                      ) : (
                        <Text size="xsmall" className="text-ui-fg-subtle">
                          {entry.notifiedAt?.slice(0, 16).replace("T", " ")}
                        </Text>
                      )}
                    </Table.Cell>
                  </Table.Row>
                ))}
              </Table.Body>
            </Table>
          </Tabs.Content>
        </Tabs>
      </Container>

      {/* New Lead Drawer */}
      <Drawer open={newLeadOpen} onOpenChange={setNewLeadOpen}>
        <Drawer.Content>
          <form onSubmit={handleCreateLead} className="flex h-full flex-col">
            <Drawer.Header>
              <Drawer.Title>{t("leads.drawerNewLead")}</Drawer.Title>
            </Drawer.Header>
            <Drawer.Body className="flex flex-1 flex-col gap-y-4 p-6">
              <div className="flex flex-col gap-y-2">
                <Label>{t("leads.channel")}</Label>
                <Select
                  value={channel}
                  onValueChange={(v) =>
                    setChannel(v as "whatsapp" | "email" | "wechat")
                  }
                >
                  <Select.Trigger>
                    <Select.Value />
                  </Select.Trigger>
                  <Select.Content>
                    <Select.Item value="whatsapp">WhatsApp</Select.Item>
                    <Select.Item value="email">Email</Select.Item>
                    <Select.Item value="wechat">WeChat</Select.Item>
                  </Select.Content>
                </Select>
              </div>
              <div className="flex flex-col gap-y-2">
                <Label>{t("leads.contact")}</Label>
                <Input
                  value={contact}
                  onChange={(e) => setContact(e.target.value)}
                  placeholder="+44 7700 900077 / buyer@domain.com"
                  required
                />
              </div>
              <div className="flex flex-col gap-y-2">
                <Label>{t("leads.selectProduct")}</Label>
                <Input
                  value={productTitle}
                  onChange={(e) => setProductTitle(e.target.value)}
                  required
                />
              </div>
              <div className="flex flex-col gap-y-2">
                <Label>{t("widget.colVariant")}</Label>
                <Input
                  value={variantId}
                  onChange={(e) => setVariantId(e.target.value)}
                />
              </div>
              <div className="flex flex-col gap-y-2">
                <Label>{t("leads.message")}</Label>
                <Textarea
                  rows={3}
                  value={leadMsg}
                  onChange={(e) => setLeadMsg(e.target.value)}
                />
              </div>
            </Drawer.Body>
            <Drawer.Footer>
              <Drawer.Close asChild>
                <Button variant="secondary" size="small" type="button">
                  {t("common.cancel")}
                </Button>
              </Drawer.Close>
              <Button size="small" type="submit" isLoading={busy}>
                {t("common.create")}
              </Button>
            </Drawer.Footer>
          </form>
        </Drawer.Content>
      </Drawer>

      {/* New Waitlist Subscriber Drawer */}
      <Drawer open={newWaitOpen} onOpenChange={setNewWaitOpen}>
        <Drawer.Content>
          <form
            onSubmit={handleCreateWaitlist}
            className="flex h-full flex-col"
          >
            <Drawer.Header>
              <Drawer.Title>{t("leads.newWaitlist")}</Drawer.Title>
            </Drawer.Header>
            <Drawer.Body className="flex flex-1 flex-col gap-y-4 p-6">
              <div className="flex flex-col gap-y-2">
                <Label>{t("leads.colSubscriber")}</Label>
                <Input
                  type="email"
                  value={waitEmail}
                  onChange={(e) => setWaitEmail(e.target.value)}
                  placeholder="buyer@example.com"
                  required
                />
              </div>
              <div className="flex flex-col gap-y-2">
                <Label>{t("leads.selectProduct")}</Label>
                <Input
                  value={waitProduct}
                  onChange={(e) => setWaitProduct(e.target.value)}
                  required
                />
              </div>
              <div className="flex flex-col gap-y-2">
                <Label>SKU</Label>
                <Input
                  value={waitSku}
                  onChange={(e) => setWaitSku(e.target.value)}
                  required
                />
              </div>
            </Drawer.Body>
            <Drawer.Footer>
              <Drawer.Close asChild>
                <Button variant="secondary" size="small" type="button">
                  {t("common.cancel")}
                </Button>
              </Drawer.Close>
              <Button size="small" type="submit" isLoading={busy}>
                {t("common.create")}
              </Button>
            </Drawer.Footer>
          </form>
        </Drawer.Content>
      </Drawer>

      {/* Lead Follow-Up Drawer */}
      <Drawer
        open={Boolean(activeLead)}
        onOpenChange={(open) => {
          if (!open) setActiveLeadId(null)
        }}
      >
        <Drawer.Content>
          {activeLead && (
            <div className="flex h-full flex-col">
              <Drawer.Header>
                <Drawer.Title>
                  {t("leads.drawerFollowTitle")} — {activeLead.id}
                </Drawer.Title>
              </Drawer.Header>
              <Drawer.Body className="flex flex-1 flex-col gap-y-5 overflow-y-auto p-6">
                <div className="flex items-center justify-between">
                  <StatusBadge color={leadStatusColor(activeLead.status)}>
                    {t(`leads.leadStatus.${activeLead.status}`)}
                  </StatusBadge>
                  <Badge size="small" color="grey">
                    v{activeLead.version} · A-02
                  </Badge>
                </div>

                <div className="bg-ui-bg-subtle border-ui-border-base rounded-lg border p-4">
                  <Text size="small" weight="plus">
                    {activeLead.productTitle} ({activeLead.variantId})
                  </Text>
                  <Text size="small" className="text-ui-fg-subtle mt-1">
                    {activeLead.contact} · {activeLead.channel}
                  </Text>
                  {activeLead.message && (
                    <Text size="small" className="mt-2">
                      “{activeLead.message}”
                    </Text>
                  )}
                </div>

                <div className="flex flex-col gap-y-2">
                  <Label>{t("leads.quickOutreach")}</Label>
                  <Button
                    size="small"
                    variant="secondary"
                    type="button"
                    onClick={() => openOutreach(activeLead)}
                  >
                    <ArrowUpRightOnBox />
                    {activeLead.channel === "whatsapp"
                      ? t("leads.openWhatsapp")
                      : activeLead.channel === "email"
                        ? t("leads.openEmail")
                        : t("leads.copySummary")}
                  </Button>
                </div>

                <div className="flex flex-col gap-y-2">
                  <Label>{t("leads.operatorNote")}</Label>
                  <Textarea
                    rows={3}
                    value={operatorNote}
                    onChange={(e) => setOperatorNote(e.target.value)}
                  />
                </div>

                <div className="flex flex-wrap gap-2">
                  {activeLead.status === "new" && (
                    <Button
                      size="small"
                      isLoading={busy}
                      onClick={() =>
                        void advanceLead(activeLead, "following_up")
                      }
                    >
                      {t("leads.markFollowing")}
                    </Button>
                  )}
                  {(activeLead.status === "new" ||
                    activeLead.status === "following_up") && (
                    <>
                      <Button
                        size="small"
                        variant="primary"
                        isLoading={busy}
                        onClick={() =>
                          void advanceLead(activeLead, "converted")
                        }
                      >
                        {t("leads.markConverted")}
                      </Button>
                      <Button
                        size="small"
                        variant="secondary"
                        isLoading={busy}
                        onClick={() => void advanceLead(activeLead, "closed")}
                      >
                        {t("leads.markClosed")}
                      </Button>
                    </>
                  )}
                </div>
              </Drawer.Body>
              <Drawer.Footer>
                <Button
                  variant="secondary"
                  size="small"
                  onClick={() => setActiveLeadId(null)}
                >
                  {t("common.cancel")}
                </Button>
              </Drawer.Footer>
            </div>
          )}
        </Drawer.Content>
      </Drawer>
    </div>
  )
}

export const config = defineRouteConfig({
  label: "nav.leads",
  icon: ChatBubbleLeftRight,
  translationNs: "exportshop",
})

export default ExportShopLeadsPage
