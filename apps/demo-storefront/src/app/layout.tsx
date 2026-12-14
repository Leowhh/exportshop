import type { Metadata } from "next"
import "@exportshop/storefront-kit/styles.css"
import "./globals.css"
import { DemoProviders } from "../components/demo-providers"
import { SiteHeader } from "../components/site-header"
import { SiteFooter } from "../components/site-footer"
import { StorefrontCartDrawer } from "../components/cart-drawer"
import { StorefrontChatwoot } from "../components/storefront-chatwoot"
import { getConfiguredUpstreamMode } from "../lib/upstream-mode"

export const metadata: Metadata = {
  title: "Atelier — ExportShop Demo Storefront",
  description:
    "A lightweight three-theme storefront demo for ExportShop, using same-origin commerce APIs.",
}

const themeInitScript = `
try {
  var key = "exportshop.demo-storefront.theme.v1";
  var allowed = ["minimal", "obsidian", "warm"];
  var saved = localStorage.getItem(key);
  document.documentElement.dataset.theme = allowed.indexOf(saved) >= 0 ? saved : "minimal";
} catch (_) {
  document.documentElement.dataset.theme = "minimal";
}
`

export default function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  const upstreamMode = getConfiguredUpstreamMode()
  return (
    <html lang="en" suppressHydrationWarning>
      <head>
        <script dangerouslySetInnerHTML={{ __html: themeInitScript }} />
      </head>
      <body>
        <DemoProviders upstreamMode={upstreamMode}>
          <a className="skip-link" href="#main-content">Skip to main content</a>
          <SiteHeader />
          <main id="main-content" className="site-main">{children}</main>
          <SiteFooter />
          <StorefrontCartDrawer />
          <StorefrontChatwoot />
        </DemoProviders>
      </body>
    </html>
  )
}
