import { defineMiddlewares } from "@medusajs/framework/http";

import { validateSpreadconnectPaymentStock } from "./validate-spreadconnect-payment-stock.js";

export default defineMiddlewares({
  routes: [
    {
      matcher: "/store/payment-collections/:id/payment-sessions",
      methods: ["POST"],
      middlewares: [validateSpreadconnectPaymentStock],
    },
    {
      matcher: "/spreadconnect/webhooks",
      methods: ["POST"],
      bodyParser: {
        preserveRawBody: true,
      },
    },
  ],
});
