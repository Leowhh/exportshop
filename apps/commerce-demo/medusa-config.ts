import { defineConfig, loadEnv, Modules } from "@medusajs/framework/utils"

loadEnv(process.env.NODE_ENV ?? "development", process.cwd())

const isProduction = process.env.NODE_ENV === "production"

function envOrDefault(name: string, developmentDefault: string): string {
  const value = process.env[name]?.trim()
  if (value) {
    return value
  }

  if (isProduction) {
    throw new Error(`${name} is required when NODE_ENV=production`)
  }

  return developmentDefault
}

const databaseUrl = envOrDefault(
  "DATABASE_URL",
  "postgres://exportshop:exportshop_dev_password@localhost:5432/exportshop_demo"
)
const redisUrl = envOrDefault("REDIS_URL", "redis://localhost:6379")
const storeCors = envOrDefault(
  "STORE_CORS",
  "http://localhost:8000,http://localhost:3000"
)
const adminCors = envOrDefault(
  "ADMIN_CORS",
  "http://localhost:9000,http://localhost:5173"
)
const authCors = envOrDefault(
  "AUTH_CORS",
  "http://localhost:9000,http://localhost:5173"
)
const jwtSecret = envOrDefault("JWT_SECRET", "dev-only-jwt-secret-change-me")
const cookieSecret = envOrDefault(
  "COOKIE_SECRET",
  "dev-only-cookie-secret-change-me"
)
const cookieSecure =
  process.env.COOKIE_SECURE !== undefined
    ? process.env.COOKIE_SECURE.trim().toLowerCase() === "true"
    : isProduction

// defineConfig chooses Redis-backed modules from process.env before applying
// projectConfig, so keep the resolved development default in sync.
process.env.REDIS_URL = redisUrl

export default defineConfig({
  projectConfig: {
    databaseUrl,
    redisUrl,
    cookieOptions: {
      secure: cookieSecure,
      sameSite: cookieSecure ? "none" : "lax",
    },
    http: {
      storeCors,
      adminCors,
      authCors,
      jwtSecret,
      cookieSecret,
    },
  },
  modules: [
    {
      key: Modules.TRANSLATION,
      resolve: "@medusajs/medusa/translation",
    },
  ],
  featureFlags: {
    // Kept aligned with GeneratedMedusaConfigPlan. Medusa 2.23.2 has no
    // separate translation feature flag: the module above is the actual switch.
    translation: true,
  },
})
