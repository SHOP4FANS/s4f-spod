import { MedusaRequest, MedusaResponse } from "@medusajs/framework/http";
import { registerSpreadconnectWebhooksWorkflow } from "../../../../../workflows/spreadconnect/register-webhooks.js";

export async function POST(req: MedusaRequest, res: MedusaResponse) {
  const { result } = await registerSpreadconnectWebhooksWorkflow(req.scope).run(
    {
      input: {},
    },
  );

  res.json({
    message: "Spreadconnect webhook registration executed",
    data: result,
  });
}
