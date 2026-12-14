# ExportShop Theme Tokens & Zero-Pollution CSS Rules

## The 12 Official `--es-*` Variables

All `@exportshop/storefront-kit` styles live inside `@layer exportshop`, use `.es-*` class prefixes, and read **only** these 12 variables scoped under `.es-commerce`:

| `CommerceTheme` Key | CSS Variable | Default | Default Host Mapping (`DEFAULT_HOST_THEME_MAPPING`) |
| --- | --- | --- | --- |
| `colorText` | `--es-color-text` | `#17201b` | `--color-text` |
| `colorBackground` | `--es-color-background` | `#ffffff` | `--color-background` |
| `colorPrimary` | `--es-color-primary` | `#173f35` | `--color-primary` |
| `colorPrimaryContrast` | `--es-color-primary-contrast` | `#ffffff` | `--color-primary-contrast` |
| `colorBorder` | `--es-color-border` | `#d8ded9` | `--color-border` |
| `colorMuted` | `--es-color-muted` | `#647068` | `--color-muted` |
| `colorDanger` | `--es-color-danger` | `#a12828` | `--color-danger` |
| `colorSuccess` | `--es-color-success` | `#176b43` | `--color-success` |
| `fontFamily` | `--es-font-family` | `inherit` | `--font-family` |
| `fontSize` | `--es-font-size` | `16px` | `--font-size` |
| `radius` | `--es-radius` | `10px` | `--radius` |
| `spaceUnit` | `--es-space-unit` | `8px` | `--space-unit` |

## Runtime Host Theme Helpers

```ts
import { mapHostTheme, readHostTheme } from "@exportshop/storefront-kit"

// Automatically extract from a host element's CSS variables:
const theme = readHostTheme(document.documentElement, {
  colorText: "--brand-ink",
  colorBackground: "--brand-paper",
  colorPrimary: "--brand-accent",
  colorBorder: "--brand-line",
  fontFamily: "--brand-sans",
  radius: "--brand-radius",
})
```

## Zero-Pollution Verification Checklist

When writing `exportshop-theme.css` in a host repository, verify:
1. No `:root { ... }` declarations that overwrite existing host variables.
2. No `html`, `body`, `*`, or bare HTML tag selectors (`button`, `input`, `a`, `h1`, `p`, `div`, `form`).
3. No Tailwind `@tailwind base;` / Preflight import added for ExportShop.
4. `--es-font-family` defaults to `inherit` so host web fonts flow naturally into commerce widgets.
5. For hosts with aggressive global element styles (e.g., `button { all: unset !important }`), enable `shadowDom: true` (`data-es-shadow="true"`) on embed mounts.
