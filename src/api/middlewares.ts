import { defineMiddlewares } from "@medusajs/framework/http";

export default defineMiddlewares({
  routes: [
    {
      matcher: "/spreadconnect/webhooks",
      methods: ["POST"],
      bodyParser: {
        preserveRawBody: true,
      },
    },
  ],
});
