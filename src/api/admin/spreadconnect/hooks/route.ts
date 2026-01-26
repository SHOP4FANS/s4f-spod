import { MedusaRequest, MedusaResponse } from "@medusajs/framework/http";
import { listSpreadconnectWebhooksWorkflow } from "../../../../workflows/spreadconnect/list-webhooks.js";

export async function GET(req: MedusaRequest, res: MedusaResponse) {
  const { result } = await listSpreadconnectWebhooksWorkflow(req.scope).run({
    input: {},
  });

  res.json({
    subscriptions: result,
  });
}
