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
  const shippingTypeId = req.body?.shipping_type_id;

  if (typeof shippingTypeId !== "string" || !shippingTypeId.trim()) {
    return res.status(400).json({
      message: "shipping_type_id is required.",
    });
  }

  const { result } = await selectSpreadconnectShippingTypeForCartWorkflow(req.scope).run({
    input: {
      cart_id,
      shipping_type_id: shippingTypeId.trim(),
    },
  });

  return res.status(200).json(result);
}
