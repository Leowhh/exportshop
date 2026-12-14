"use client"

import { useRouter } from "next/navigation"
import { AccountCenter } from "@exportshop/storefront-kit"
import { useDemoCopy } from "./use-demo-copy"

export function AccountView() {
  const router = useRouter()
  const { t } = useDemoCopy()
  return (
    <div className="account-page">
      <div className="page-heading">
        <span className="eyebrow">{t("accountEyebrow")}</span>
        <h1>{t("accountTitle")}</h1>
        <p>{t("accountBody")}</p>
      </div>
      <AccountCenter
        title={t("accountOtpTitle")}
        onSelectOrder={(order) => router.push(`/orders/${encodeURIComponent(order.id)}`)}
      />
      <p className="demo-limit-note">{t("accountLimitNote")}</p>
    </div>
  )
}
