import type { NextConfig } from "next"

const nextConfig: NextConfig = {
  reactStrictMode: true,
  poweredByHeader: false,
  transpilePackages: [
    "@exportshop/storefront-kit",
    "@exportshop/storefront-sdk",
    "@exportshop/tenant-config",
    "@exportshop/commerce-core",
  ],
}

export default nextConfig
