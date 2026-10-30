import { AuthenticatedMedusaRequest, MedusaResponse } from "@medusajs/framework/http";
import { registerSpreadconnectWebhooksWorkflow } from "../../../../../workflows/webhooks/register-webhooks";

export async function POST(req: AuthenticatedMedusaRequest, res: MedusaResponse) {
  const { result } = await registerSpreadconnectWebhooksWorkflow(req.scope).run({
    input: {},
  });

  res.json({
    message: "Spreadconnect webhook registration executed",
    data: result,
  });
}
