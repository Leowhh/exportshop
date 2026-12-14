import type { Metadata } from "next"
import { Suspense } from "react"
import { OrderView } from "@/components/order-view"

export const metadata: Metadata = { title: "Order — Atelier Demo" }

export default async function OrderPage({
  params,
}: {
  params: Promise<{ orderId: string }>
}) {
  const { orderId } = await params
  return (
    <div className="page-container">
      <Suspense fallback={<p role="status">Loading order…</p>}>
        <OrderView orderId={decodeURIComponent(orderId)} />
      </Suspense>
    </div>
  )
}
