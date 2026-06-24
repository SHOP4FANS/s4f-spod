import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http";

import { getSpreadconnectShippingTypesForCartWorkflow } from "../../../../../../workflows/spreadconnect-checkout/get-shipping-types-for-cart.js";

export async function POST(req: MedusaRequest, res: MedusaResponse) {
  const { cart_id } = req.params;

  const { result } = await getSpreadconnectShippingTypesForCartWorkflow(req.scope).run({
    input: {
      cart_id,
    },
  });

  return res.status(200).json(result);
}
