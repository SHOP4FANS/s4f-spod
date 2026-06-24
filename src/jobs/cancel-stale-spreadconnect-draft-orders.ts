import type { MedusaContainer } from "@medusajs/framework/types";

import { cancelStaleSpreadconnectDraftOrdersWorkflow } from "../workflows/spreadconnect-checkout/cancel-stale-draft-orders.js";

export default async function cancelStaleSpreadconnectDraftOrdersJob(
  container: MedusaContainer,
) {
  await cancelStaleSpreadconnectDraftOrdersWorkflow(container).run({
    input: {},
  });
}

export const config = {
  name: "cancel-stale-spreadconnect-draft-orders",
  schedule: "0 */3 * * *",
};
