import { MedusaRequest, MedusaResponse } from "@medusajs/framework/http";
import { deleteSpreadconnectWebhookWorkflow } from "../../../../../workflows/spreadconnect/delete-webhook.js";

export async function DELETE(req: MedusaRequest, res: MedusaResponse) {
  const { id } = req.params;

  const { result } = await deleteSpreadconnectWebhookWorkflow(req.scope).run({
    input: { id },
  });

  res.json(result);
}
