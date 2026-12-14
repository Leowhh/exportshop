import type { Metadata } from "next"
import { ProductDetail } from "@/components/product-detail"

export const metadata: Metadata = { title: "Product — Atelier Demo" }

export default async function ProductPage({
  params,
}: {
  params: Promise<{ handle: string }>
}) {
  const { handle } = await params
  return (
    <div className="page-container">
      <ProductDetail handle={decodeURIComponent(handle)} />
    </div>
  )
}
