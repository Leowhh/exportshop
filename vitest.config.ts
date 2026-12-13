import { defineConfig } from "vitest/config"
import path from "node:path"
import { fileURLToPath } from "node:url"

const rootDir = path.dirname(fileURLToPath(import.meta.url))

export default defineConfig({
  esbuild: {
    jsx: "automatic",
  },
  resolve: {
    alias: {
      "@exportshop/tenant-config": path.resolve(rootDir, "packages/tenant-config/src/index.ts"),
      "@exportshop/commerce-core": path.resolve(rootDir, "packages/commerce-core/src/index.ts"),
      "@exportshop/storefront-sdk": path.resolve(rootDir, "packages/storefront-sdk/src/index.ts"),
      "@exportshop/storefront-kit": path.resolve(rootDir, "packages/storefront-kit/src/index.ts"),
      "@exportshop/provision": path.resolve(rootDir, "tools/provision/src/index.ts"),
    },
  },
  test: {
    include: ["tests/**/*.test.ts", "tests/**/*.test.tsx", "packages/**/src/**/*.test.ts", "packages/**/src/**/*.test.tsx", "tools/**/src/**/*.test.ts"],
    environment: "node",
    globals: false,
  },
})
