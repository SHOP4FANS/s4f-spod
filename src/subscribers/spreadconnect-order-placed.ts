import { SubscriberArgs, type SubscriberConfig } from "@medusajs/framework";

import { confirmSpreadconnectOrderForMedusaOrderWorkflow } from "../workflows/spreadconnect-checkout/confirm-order-for-medusa-order.js";

export default async function spreadconnectOrderPlacedHandler({
  event: { data },
  container,
}: SubscriberArgs<{
  id: string;
}>) {
  await confirmSpreadconnectOrderForMedusaOrderWorkflow(container).run({
    input: {
      order_id: data.id,
    },
  });
}

export const config: SubscriberConfig = {
  event: "order.placed",
};
