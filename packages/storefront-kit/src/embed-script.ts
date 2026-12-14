import { ExportShop } from "./embed.js"

// The IIFE build has exactly one default export so Rollup assigns the API
// itself to window.ExportShop, rather than a { ExportShop, default } namespace.
export default ExportShop
