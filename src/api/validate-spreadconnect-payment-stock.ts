import type { MedusaNextFunction, MedusaRequest, MedusaResponse } from "@medusajs/framework/http";
import { validatePaymentCollectionStockWorkflow } from "../workflows/spreadconnect/validate-live-stock.js";

export async function validateSpreadconnectPaymentStock(
  req: MedusaRequest,
  _res: MedusaResponse,
  next: MedusaNextFunction,
) {
  try {
    await validatePaymentCollectionStockWorkflow(req.scope).run({
      input: { payment_collection_id: req.params.id },
    });
    next();
  } catch (error) {
    next(error);
  }
}
