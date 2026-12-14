import assert from "node:assert/strict"
import { readFile } from "node:fs/promises"
import path from "node:path"
import { fileURLToPath, pathToFileURL } from "node:url"
import { JSDOM } from "jsdom"

const packageRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..")
const read = (relative) => readFile(path.join(packageRoot, relative), "utf8")

const packageJson = JSON.parse(await read("package.json"))
for (const exportName of ["./embed", "./embed/script", "./embed.css"]) {
  assert.ok(packageJson.exports[exportName], `missing package export ${exportName}`)
}
for (const relative of [
  "dist/embed.mjs",
  "dist/embed.iife.js",
  "dist/embed.css",
  "dist/embed.d.ts",
]) {
  const content = await read(relative)
  assert.ok(content.length > 0, `${relative} is empty`)
}

const esm = await read("dist/embed.mjs")
const iife = await read("dist/embed.iife.js")
for (const bundle of [esm, iife]) {
  for (const forbidden of [
    "@exportshop/commerce-core",
    "@exportshop/storefront-sdk",
    "@medusajs/",
    "node:fs",
    "node:path",
    "node:crypto",
    "node:http",
    "node:https",
    "node:child_process",
  ]) {
    assert.ok(!bundle.includes(forbidden), `embed bundle contains forbidden ${forbidden}`)
  }
  assert.ok(!bundle.includes("process.env.NODE_ENV"), "NODE_ENV was not replaced for browsers")
}

const moduleUrl = `${pathToFileURL(path.join(packageRoot, "dist/embed.mjs")).href}?v=${Date.now()}`
const esmModule = await import(moduleUrl)
for (const name of ["mount", "unmount", "scan", "ExportShop"]) {
  assert.equal(typeof esmModule[name], name === "ExportShop" ? "object" : "function")
}

const dom = new JSDOM("<!doctype html><html><body></body></html>", {
  url: "http://localhost:3000/",
  runScripts: "outside-only",
  pretendToBeVisual: true,
})
const { window } = dom
window.crypto = globalThis.crypto
window.eval(iife)
assert.deepEqual(Object.keys(window.ExportShop).sort(), ["mount", "scan", "unmount"])

const product = {
  id: "prod_build_check",
  handle: "build-check",
  title: "Build check",
  description: "Embedded IIFE smoke fixture",
  salesMode: "online_purchase",
  allowedActions: ["add_to_cart"],
  currencyCode: "USD",
  taxInclusive: false,
  minPrice: 10,
  variants: [
    {
      variantId: "var_build_check",
      sku: "BUILD-CHECK",
      title: "Default",
      options: {},
      price: 10,
      currencyCode: "USD",
      taxInclusive: false,
      availableQuantity: 1,
      inventoryStatus: "in_stock",
      purchasable: true,
    },
  ],
}

const host = window.document.createElement("div")
window.document.body.append(host)
const handle = window.ExportShop.mount(host, {
  product,
  fetch: async () => {
    throw new Error("supplied product should not fetch catalog")
  },
})
await new Promise((resolve) => setTimeout(resolve, 30))
assert.ok(host.querySelector(".es-add-button"), "IIFE did not render an add-to-cart button")
assert.ok(handle.client, "IIFE did not create a commerce client")
window.ExportShop.unmount(handle)
assert.equal(host.querySelectorAll(".es-embed-root").length, 0, "IIFE unmount left a root")
dom.window.close()

console.log("embed artifacts: exports/types/dependency scan and IIFE mount/unmount passed")
