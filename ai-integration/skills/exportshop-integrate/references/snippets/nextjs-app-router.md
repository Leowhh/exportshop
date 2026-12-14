# Next.js App Router Integration Snippet

## 1. Server-Side BFF Route (`app/api/commerce/[...path]/route.ts`)

```ts
import { createNextRouteHandlers, createStorefrontSdk } from "@exportshop/storefront-sdk"
import tenantConfig from "@/config/tenant.config"

const cookieSecret = process.env.COMMERCE_COOKIE_SECRET
if (!cookieSecret || cookieSecret.length < 16) {
  throw new Error("COMMERCE_COOKIE_SECRET (>= 16 chars) is required on the server.")
}

const sdk = createStorefrontSdk({
  tenant: tenantConfig,
  cookieSecret,
  basePath: "/api/commerce",
  // Optional: bridge existing host auth (NextAuth / Clerk / Supabase)
  // resolveHostUser: async (req) => {
  //   const session = await getHostSession(req)
  //   return session?.user?.emailVerified
  //     ? { email: session.user.email, externalUserId: session.user.id }
  //     : null
  // },
})

export const { GET, POST, PATCH, DELETE } = createNextRouteHandlers(sdk)
```

## 2. Client Provider Boundary (`components/CommerceShell.tsx`)

```tsx
"use client"

import "@exportshop/storefront-kit/styles.css"
import { useState, type ReactNode } from "react"
import { CartDrawer, CommerceProvider, type CommerceTheme } from "@exportshop/storefront-kit"

const hostTheme: CommerceTheme = {
  colorText: "var(--brand-fg, #17201b)",
  colorBackground: "var(--brand-bg, #ffffff)",
  colorPrimary: "var(--brand-primary, #173f35)",
  colorPrimaryContrast: "#ffffff",
  colorBorder: "var(--brand-border, #d8ded9)",
  fontFamily: "inherit",
  radius: "var(--brand-radius, 8px)",
}

export function CommerceShell({ children }: { children: ReactNode }) {
  const [bagOpen, setBagOpen] = useState(false)

  return (
    <CommerceProvider
      basePath="/api/commerce"
      theme={hostTheme}
      autoLoadCart
      autoLoadMarket
    >
      {children}
      <CartDrawer
        open={bagOpen}
        onOpenChange={setBagOpen}
        checkoutHref="/checkout"
      />
    </CommerceProvider>
  )
}
```
