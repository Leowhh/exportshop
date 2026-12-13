import { existsSync } from "node:fs"
import { dirname, resolve } from "node:path"
import { createRequire } from "node:module"
import { fileURLToPath } from "node:url"
import { spawn } from "node:child_process"

const appRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..")
const productionRoot = resolve(appRoot, ".medusa", "server")
const envFile = resolve(appRoot, ".env")

if (!existsSync(resolve(productionRoot, "package.json"))) {
  console.error("Missing .medusa/server. Run `pnpm build` before `pnpm start`.")
  process.exit(1)
}

if (existsSync(envFile) && typeof process.loadEnvFile === "function") {
  process.loadEnvFile(envFile)
}

process.env.NODE_ENV ??= "production"

const require = createRequire(import.meta.url)
const cliPackage = require.resolve("@medusajs/cli/package.json")
const cliEntry = resolve(dirname(cliPackage), "cli.js")
const child = spawn(process.execPath, [cliEntry, "start", ...process.argv.slice(2)], {
  cwd: productionRoot,
  env: process.env,
  stdio: "inherit",
})

for (const signal of ["SIGINT", "SIGTERM"]) {
  process.on(signal, () => {
    if (!child.killed) {
      child.kill(signal)
    }
  })
}

child.on("error", (error) => {
  console.error("Unable to start Medusa production server:", error.message)
  process.exit(1)
})

child.on("exit", (code, signal) => {
  if (signal) {
    process.kill(process.pid, signal)
    return
  }
  process.exit(code ?? 1)
})
