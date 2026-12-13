import { readdir, readFile } from "node:fs/promises"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { describe, expect, it } from "vitest"

const testDir = path.dirname(fileURLToPath(import.meta.url))
const root = path.resolve(testDir, "..")
const packageRoot = path.join(root, "packages", "storefront-kit")

const EXPECTED_VARIABLES = [
  "--es-color-text",
  "--es-color-background",
  "--es-color-primary",
  "--es-color-primary-contrast",
  "--es-color-border",
  "--es-color-muted",
  "--es-color-danger",
  "--es-color-success",
  "--es-font-family",
  "--es-font-size",
  "--es-radius",
  "--es-space-unit",
] as const

async function sourceFiles(directory: string): Promise<string[]> {
  const entries = await readdir(directory, { withFileTypes: true })
  const files: string[] = []
  for (const entry of entries) {
    const fullPath = path.join(directory, entry.name)
    if (entry.isDirectory()) files.push(...(await sourceFiles(fullPath)))
    else if (/\.(?:ts|tsx)$/.test(entry.name)) files.push(fullPath)
  }
  return files
}

function selectorsFromCss(css: string): string[] {
  const selectors: string[] = []
  const pattern = /([^{}]+)\{/g
  let match: RegExpExecArray | null
  while ((match = pattern.exec(css))) {
    const raw = match[1]?.trim() ?? ""
    if (!raw || raw.startsWith("@")) continue
    for (const selector of raw.split(",")) {
      const trimmed = selector.trim()
      if (trimmed) selectors.push(trimmed)
    }
  }
  return selectors
}

describe("storefront-kit style isolation and dependency boundaries", () => {
  it("ships exactly the 12 scoped core variables with inherit as the font default", async () => {
    const css = await readFile(path.join(packageRoot, "src", "styles.css"), "utf8")
    const declared = new Set(
      [...css.matchAll(/(--es-[a-z0-9-]+)\s*:/g)].map((match) => match[1])
    )
    expect([...declared].sort()).toEqual([...EXPECTED_VARIABLES].sort())
    expect(css).toMatch(/\.es-commerce\s*\{[\s\S]*?--es-font-family:\s*inherit\s*;/)
    expect(css).not.toMatch(/:root\s*\{/)
  })

  it("wraps the complete stylesheet in @layer exportshop and prefixes every selector", async () => {
    const css = await readFile(path.join(packageRoot, "src", "styles.css"), "utf8")
    expect(css.match(/@layer\s+exportshop\s*\{/g)).toHaveLength(1)

    const withoutLayer = css.replace(/@layer\s+exportshop\s*\{[\s\S]*\}\s*$/, "").trim()
    expect(withoutLayer).toBe("")

    const selectors = selectorsFromCss(css)
    expect(selectors.length).toBeGreaterThan(50)
    for (const selector of selectors) {
      expect(selector, `unscoped selector: ${selector}`).toMatch(/\.es-[a-z0-9-]+/)
      expect(selector, `forbidden global selector: ${selector}`).not.toMatch(
        /(^|[\s>+~])(?:html|body|\*)(?=$|[\s:.#[>+~])/
      )
      expect(selector, `bare element selector: ${selector}`).not.toMatch(
        /(^|[\s>+~])(?:button|input|select|textarea|a|p|h[1-6]|div|span|form|label|table|ul|ol|li|img)(?=$|[\s:.#[>+~])/
      )
      expect(selector).not.toContain(":root")
    }

    expect(css).not.toMatch(/(?:^|\})\s*(?:html|body|\*)\s*\{/)
    expect(css).not.toMatch(/tailwind|preflight/i)
  })

  it("does not depend on commerce-core, storefront-sdk, tenant-config or Medusa", async () => {
    const packageJson = JSON.parse(
      await readFile(path.join(packageRoot, "package.json"), "utf8")
    ) as {
      dependencies?: Record<string, string>
      peerDependencies?: Record<string, string>
      devDependencies?: Record<string, string>
      exports?: Record<string, unknown>
      scripts?: Record<string, string>
    }

    expect(packageJson.dependencies ?? {}).toEqual({})
    expect(packageJson.peerDependencies?.react).toBe(">=18")
    expect(packageJson.devDependencies?.["@testing-library/react"]).toBeTruthy()
    expect(packageJson.devDependencies?.jsdom).toBeTruthy()
    expect(packageJson.exports?.["./styles.css"]).toBe("./dist/styles.css")
    expect(packageJson.scripts?.build).toContain("copy-css")

    const files = await sourceFiles(path.join(packageRoot, "src"))
    const offenders: string[] = []
    for (const file of files) {
      const source = await readFile(file, "utf8")
      if (
        /(?:from\s+|import\s*\()\s*["'](?:@exportshop\/|@medusajs\/)/.test(source) ||
        /@exportshop\/commerce-core|@medusajs\/|@exportshop\/storefront-sdk/.test(source)
      ) {
        offenders.push(path.relative(root, file))
      }
    }
    expect(offenders).toEqual([])
  })

  it("maps host tokens only to the supported ES theme names", async () => {
    const themeSource = await readFile(path.join(packageRoot, "src", "theme.ts"), "utf8")
    const keys = [...themeSource.matchAll(/^\s{2}([a-zA-Z]+):\s*"(--es-[a-z-]+)"/gm)]
      .map((match) => match[2])
      .filter((value): value is string => Boolean(value))
    expect(keys).toHaveLength(12)
    expect(new Set(keys)).toEqual(new Set(EXPECTED_VARIABLES))
  })
})
