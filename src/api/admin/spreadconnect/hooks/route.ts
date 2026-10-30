import { AuthenticatedMedusaRequest, MedusaResponse } from "@medusajs/framework/http";
import { listSpreadconnectWebhooksWorkflow } from "../../../../workflows/webhooks/list-webhooks";

export async function GET(req: AuthenticatedMedusaRequest, res: MedusaResponse) {
  const { result } = await listSpreadconnectWebhooksWorkflow(req.scope).run({
    input: {},
  });

  res.json({
    subscriptions: result,
  });
}
