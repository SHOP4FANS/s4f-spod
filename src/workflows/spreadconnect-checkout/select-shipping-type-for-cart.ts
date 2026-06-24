import { addShippingMethodToCartWorkflow } from "@medusajs/core-flows";
import type { Query } from "@medusajs/framework/types";
import { ContainerRegistrationKeys } from "@medusajs/framework/utils";
import {
  createStep,
  createWorkflow,
  StepResponse,
  WorkflowResponse,
} from "@medusajs/framework/workflows-sdk";

import { SPREADCONNECT_CHECKOUT_MODULE } from "../../modules/spreadconnect-checkout/index.js";
import SpreadconnectCheckoutService from "../../modules/spreadconnect-checkout/service.js";
import { SPREADCONNECT_ORDER_SYNC_MODULE } from "../../modules/spreadconnect-order-sync/index.js";
import SpreadconnectOrderSyncModuleService from "../../modules/spreadconnect-order-sync/service.js";
import { SPREADCONNECT_MODULE } from "../../modules/spreadconnect/index.js";
import SpreadconnectService from "../../modules/spreadconnect/service.js";

type SelectSpreadconnectShippingTypeForCartInput = {
  cart_id: string;
  shipping_type_id: string;
};

export const selectSpreadconnectShippingTypeForCartStep = createStep(
  "select-spreadconnect-shipping-type-for-cart-step",
  async (
    input: SelectSpreadconnectShippingTypeForCartInput,
    { container },
  ): Promise<StepResponse<any>> => {
    const service = container.resolve(
      SPREADCONNECT_CHECKOUT_MODULE,
    ) as SpreadconnectCheckoutService;
    const query = container.resolve(
      ContainerRegistrationKeys.QUERY,
    ) as unknown as Query;
    const spreadconnectService = container.resolve(
      SPREADCONNECT_MODULE,
    ) as SpreadconnectService;
    const syncService = container.resolve(
      SPREADCONNECT_ORDER_SYNC_MODULE,
    ) as SpreadconnectOrderSyncModuleService;

    const result = await service.selectShippingTypeForCart(
      input.cart_id,
      input.shipping_type_id,
      query,
      {
        spreadconnectService,
        syncService,
      },
    );

    return new StepResponse(result);
  },
);

export const selectSpreadconnectShippingTypeForCartWorkflow = createWorkflow(
  "select-spreadconnect-shipping-type-for-cart",
  (input: SelectSpreadconnectShippingTypeForCartInput) => {
    const selected = selectSpreadconnectShippingTypeForCartStep(input);

    addShippingMethodToCartWorkflow.runAsStep({
      input: {
        cart_id: input.cart_id,
        options: [
          {
            id: selected.shipping_option_id,
            data: selected.shipping_method_data,
          },
        ],
      },
    });

    return new WorkflowResponse(selected);
  },
);
