import { AuthenticatedMedusaRequest, MedusaResponse } from "@medusajs/framework/http";
import { deleteSpreadconnectWebhookWorkflow } from "../../../../../workflows/webhooks/delete-webhook";

export async function DELETE(req: AuthenticatedMedusaRequest, res: MedusaResponse) {
  const { id } = req.params;

  const { result } = await deleteSpreadconnectWebhookWorkflow(req.scope).run({
    input: { id },
  });

  res.json(result);
}
