import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http";
import { SPREADCONNECT_MODULE } from "../../../modules/spreadconnect/index";
import SpreadconnectService from "../../../modules/spreadconnect/service";
import { receiveSpreadconnectWebhookWorkflow } from "../../../workflows/webhooks/receive-webhook";

export async function POST(req: MedusaRequest, res: MedusaResponse) {
  const service = req.scope.resolve<SpreadconnectService>(SPREADCONNECT_MODULE);
  if (
    !service.verifyWebhookSignature(req.rawBody ?? Buffer.alloc(0), req.get("x-sprd-signature"))
  ) {
    return res.status(401).json({ message: "Invalid signature." });
  }
  await receiveSpreadconnectWebhookWorkflow(req.scope).run({ input: { payload: req.body } });
  return res.status(202).json(["accepted"]);
}
