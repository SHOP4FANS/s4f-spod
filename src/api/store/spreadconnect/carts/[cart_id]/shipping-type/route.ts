import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http";

import { selectSpreadconnectShippingTypeForCartWorkflow } from "../../../../../../workflows/spreadconnect-checkout/select-shipping-type-for-cart.js";

type SelectShippingTypeBody = {
  shipping_type_id?: string;
};

export async function POST(
  req: MedusaRequest<SelectShippingTypeBody>,
  res: MedusaResponse,
) {
  const { cart_id } = req.params;
  const { shipping_type_id } = req.body;

  const { result } = await selectSpreadconnectShippingTypeForCartWorkflow(req.scope).run({
    input: {
      cart_id,
      shipping_type_id: shipping_type_id ?? "",
    },
  });

  return res.status(200).json(result);
}
