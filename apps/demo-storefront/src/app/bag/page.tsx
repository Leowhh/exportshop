import type { Metadata } from "next"
import { BagView } from "../../components/bag-view"

export const metadata: Metadata = { title: "Shopping bag — Atelier Demo" }

export default function BagPage() {
  return <div className="page-container"><BagView /></div>
}
