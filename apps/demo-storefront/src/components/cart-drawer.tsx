"use client"

import { CartDrawer as KitCartDrawer } from "@exportshop/storefront-kit"
import { useDemoUi } from "./demo-providers"
import { useDemoCopy } from "./use-demo-copy"

export function StorefrontCartDrawer() {
  const { cartOpen, setCartOpen } = useDemoUi()
  const { t } = useDemoCopy()
  return (
    <KitCartDrawer
      open={cartOpen}
      onOpenChange={setCartOpen}
      checkoutHref="/checkout"
      checkoutLabel={t("checkout")}
      title={t("shoppingBag")}
      onCheckout={() => setCartOpen(false)}
    />
  )
}
