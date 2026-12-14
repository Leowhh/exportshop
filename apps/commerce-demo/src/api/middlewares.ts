import { defineMiddlewares } from "@medusajs/framework/http"

export default defineMiddlewares({
  routes: [
    {
      matcher: "/hooks/platform/{*provider}",
      methods: ["POST"],
      // Stripe signs the exact raw bytes. Never verify JSON.stringify(req.body).
      bodyParser: { preserveRawBody: true, sizeLimit: "1mb" },
    },
  ],
})
