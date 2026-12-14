import { defineRouteConfig } from "@medusajs/admin-sdk"
import { ArrowUpRightOnBox, ChatBubble } from "@medusajs/icons"
import {
  Badge,
  Button,
  Container,
  Copy,
  Heading,
  StatusBadge,
  Text,
} from "@medusajs/ui"
import { useEffect, useState } from "react"
import { useTranslation } from "react-i18next"

interface SupportStatusPayload {
  chatwootBaseUrl: string
  sidebarAppUrl: string
  websiteTokenConfigured: boolean
  hmacConfigured: boolean
  dockerCommand: string
}

const ExportShopSupportPage = () => {
  const { t } = useTranslation("exportshop")
  const [status, setStatus] = useState<SupportStatusPayload | null>(null)

  useEffect(() => {
    let active = true
    fetch("/admin/exportshop/support", { credentials: "include" })
      .then((res) =>
        res.ok ? (res.json() as Promise<SupportStatusPayload>) : null
      )
      .then((json) => {
        if (active && json) setStatus(json)
      })
      .catch(() => undefined)
    return () => {
      active = false
    }
  }, [])

  return (
    <div className="flex flex-col gap-y-4">
      <Container className="flex flex-wrap items-start justify-between gap-4 px-6 py-5">
        <div>
          <Heading level="h1">{t("support.title")}</Heading>
          <Text size="small" className="text-ui-fg-subtle mt-1">
            {t("support.subtitle")}
          </Text>
        </div>
        {status && (
          <div className="flex items-center gap-x-2">
            <Button
              size="small"
              variant="secondary"
              onClick={() =>
                window.open(status.sidebarAppUrl, "_blank", "noopener")
              }
            >
              <ArrowUpRightOnBox />
              {t("support.openSidebar")}
            </Button>
            <Button
              size="small"
              onClick={() =>
                window.open(status.chatwootBaseUrl, "_blank", "noopener")
              }
            >
              <ArrowUpRightOnBox />
              {t("support.openInbox")}
            </Button>
          </div>
        )}
      </Container>

      {status && (
        <>
          <Container className="divide-y p-0">
            <div className="flex items-center justify-between px-6 py-4">
              <Heading level="h2">{t("support.statusTitle")}</Heading>
              <StatusBadge
                color={status.websiteTokenConfigured ? "green" : "orange"}
              >
                {status.websiteTokenConfigured
                  ? t("support.connected")
                  : t("support.localReady")}
              </StatusBadge>
            </div>

            <div className="grid grid-cols-2 items-center px-6 py-4">
              <Text size="small" weight="plus" className="text-ui-fg-subtle">
                {t("support.chatwootUrl")}
              </Text>
              <div className="flex items-center gap-x-2">
                <Badge size="small" color="blue">
                  {status.chatwootBaseUrl}
                </Badge>
                <Copy content={status.chatwootBaseUrl} />
              </div>
            </div>

            <div className="grid grid-cols-2 items-center px-6 py-4">
              <Text size="small" weight="plus" className="text-ui-fg-subtle">
                {t("support.dashboardAppUrl")}
              </Text>
              <div className="flex items-center gap-x-2">
                <Badge size="small" color="green">
                  {status.sidebarAppUrl}
                </Badge>
                <Copy content={status.sidebarAppUrl} />
              </div>
            </div>

            <div className="grid grid-cols-2 items-center px-6 py-4">
              <Text size="small" weight="plus" className="text-ui-fg-subtle">
                {t("support.hmacStatus")}
              </Text>
              <div>
                <StatusBadge color={status.hmacConfigured ? "green" : "grey"}>
                  {status.hmacConfigured
                    ? t("support.enabled")
                    : t("support.notSet")}
                </StatusBadge>
              </div>
            </div>

            <div className="grid grid-cols-2 items-center px-6 py-4">
              <Text size="small" weight="plus" className="text-ui-fg-subtle">
                {t("support.dockerCmd")}
              </Text>
              <div className="flex items-center gap-x-2">
                <Badge size="small" color="grey">
                  {status.dockerCommand}
                </Badge>
                <Copy content={status.dockerCommand} />
              </div>
            </div>
          </Container>

          <Container className="divide-y p-0">
            <div className="px-6 py-4">
              <Heading level="h2">{t("support.setupTitle")}</Heading>
            </div>
            <div className="flex flex-col gap-y-3 px-6 py-4">
              <Text size="small">1. {t("support.step1")}</Text>
              <Text size="small">2. {t("support.step2")}</Text>
              <Text size="small">3. {t("support.step3")}</Text>
            </div>
          </Container>
        </>
      )}
    </div>
  )
}

export const config = defineRouteConfig({
  label: "nav.support",
  icon: ChatBubble,
  translationNs: "exportshop",
})

export default ExportShopSupportPage
