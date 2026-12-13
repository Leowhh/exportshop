import type { ExecArgs } from "@medusajs/framework/types"
import { runDemoSeed } from "../seed/medusa-seed.js"

export default async function seedDemoData(args: ExecArgs): Promise<void> {
  await runDemoSeed(args)
}
