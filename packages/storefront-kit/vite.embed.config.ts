import { defineConfig } from "vite"
import react from "@vitejs/plugin-react"
import path from "node:path"
import { fileURLToPath } from "node:url"

const packageRoot = path.dirname(fileURLToPath(import.meta.url))

export default defineConfig(({ mode }) => {
  const iife = mode === "iife"
  return {
    root: packageRoot,
    plugins: [react()],
    define: {
      "process.env.NODE_ENV": JSON.stringify("production"),
    },
    build: {
      outDir: "dist",
      emptyOutDir: false,
      sourcemap: true,
      cssCodeSplit: false,
      lib: {
        // The IIFE uses a default-only wrapper so window.ExportShop.mount is
        // the API itself, not a nested module namespace.
        entry: path.join(packageRoot, "src", iife ? "embed-script.ts" : "embed.tsx"),
        ...(iife ? { name: "ExportShop" } : {}),
        formats: [iife ? "iife" : "es"],
        fileName: () => (iife ? "embed.iife.js" : "embed.mjs"),
      },
      rollupOptions: {
        // React is bundled for script-tag hosts. The existing tsc entry keeps
        // React as a peer dependency for normal npm/React applications.
        external: [],
        output: {
          exports: iife ? "default" : "named",
          inlineDynamicImports: true,
        },
      },
    },
  }
})
