import { defineConfig } from "vitest/config"
import path from "node:path"
import { fileURLToPath } from "node:url"

const appDir = path.dirname(fileURLToPath(import.meta.url))
const rootDir = path.resolve(appDir, "../..")

/**
 * Runs the colocated Provider test with a single React copy. The root tests
 * directory contains the React-free model and SDK journey suites.
 */
export default defineConfig({
  root: appDir,
  esbuild: { jsx: "automatic" },
  resolve: {
    dedupe: ["react", "react-dom"],
    alias: [
      { find: /^react$/, replacement: path.join(rootDir, "node_modules/react/index.js") },
      { find: /^react\/jsx-runtime$/, replacement: path.join(rootDir, "node_modules/react/jsx-runtime.js") },
      { find: /^react\/jsx-dev-runtime$/, replacement: path.join(rootDir, "node_modules/react/jsx-dev-runtime.js") },
      { find: /^react-dom$/, replacement: path.join(rootDir, "node_modules/react-dom/index.js") },
      { find: /^react-dom\/client$/, replacement: path.join(rootDir, "node_modules/react-dom/client.js") },
      { find: "@exportshop/tenant-config", replacement: path.join(rootDir, "packages/tenant-config/src/index.ts") },
      { find: "@exportshop/commerce-core", replacement: path.join(rootDir, "packages/commerce-core/src/index.ts") },
      { find: "@exportshop/storefront-sdk", replacement: path.join(rootDir, "packages/storefront-sdk/src/index.ts") },
      { find: "@exportshop/storefront-kit", replacement: path.join(rootDir, "packages/storefront-kit/src/index.ts") },
    ],
  },
  test: {
    include: ["src/**/*.test.ts", "src/**/*.test.tsx"],
    environment: "node",
    globals: false,
  },
})
