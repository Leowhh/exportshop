import type { Metadata } from "next"
import { AccountView } from "../../components/account-view"

export const metadata: Metadata = { title: "Account — Atelier Demo" }

export default function AccountPage() {
  return <div className="page-container"><AccountView /></div>
}
