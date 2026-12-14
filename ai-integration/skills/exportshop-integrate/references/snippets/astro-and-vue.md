# Astro & Vue 3 Integration Snippets

## 1. Astro SSR API Route (`src/pages/api/commerce/[...path].ts`)

```ts
import type { APIRoute } from "astro"
import { createStorefrontSdk } from "@exportshop/storefront-sdk"
import tenantConfig from "../../../config/tenant.config"

const sdk = createStorefrontSdk({
  tenant: tenantConfig,
  cookieSecret: import.meta.env.COMMERCE_COOKIE_SECRET,
  basePath: "/api/commerce",
})

export const ALL: APIRoute = ({ request }) => sdk.handle(request)
```

## 2. Astro Page with Zero-Build Embed (`src/pages/products/[handle].astro`)

```astro
---
const { handle } = Astro.params
---
<button data-es-cart-toggle data-es-cart-label="Bag"></button>
<div
  data-es-product={handle}
  data-es-market="us"
  data-es-locale="en"
  data-es-checkout-href="/checkout"
></div>

<script>
  import "@exportshop/storefront-kit/embed.css"
  import { ExportShop } from "@exportshop/storefront-kit/embed"

  ExportShop.scan({
    basePath: "/api/commerce",
    shadowDom: false,
    theme: {
      colorPrimary: "var(--brand-accent)",
      fontFamily: "inherit",
    },
  })
</script>
```

## 3. Vue 3 Component with Shadow DOM Isolation

```vue
<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref } from "vue"

const props = defineProps<{ handle: string }>()
const hostEl = ref<HTMLDivElement | null>(null)
let handle: { unmount: () => void } | undefined

onMounted(async () => {
  const { ExportShop } = await import("@exportshop/storefront-kit/embed")
  if (!hostEl.value) return
  handle = ExportShop.mount(hostEl.value, {
    productHandle: props.handle,
    basePath: "/api/commerce",
    shadowDom: true,
    checkoutHref: "/checkout",
  })
})

onBeforeUnmount(() => handle?.unmount())
</script>

<template>
  <div ref="hostEl"></div>
</template>
```
