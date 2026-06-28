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

type SelectShippingTypeCompensationInput = {
  sync_id: string;
  cart_fingerprint: string;
};

type ApplySpreadconnectShippingTypeInput = {
  spreadconnect_order_id: string;
  shipping_type_id: string;
  shipping_method_result: unknown;
};

export const selectSpreadconnectShippingTypeForCartStep = createStep(
  "select-spreadconnect-shipping-type-for-cart-step",
  async (
    input: SelectSpreadconnectShippingTypeForCartInput,
    { container },
  ): Promise<StepResponse<any, SelectShippingTypeCompensationInput>> => {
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

    return new StepResponse(result, {
      sync_id: result.spreadconnect_order_sync_id,
      cart_fingerprint: result.cart_fingerprint,
    });
  },
  async (input, { container }) => {
    if (!input) {
      return;
    }

    const syncService = container.resolve(
      SPREADCONNECT_ORDER_SYNC_MODULE,
    ) as SpreadconnectOrderSyncModuleService;

    await syncService.clearSelectedShippingType({
      id: input.sync_id,
      expected_state: "shipping_selected",
      cart_fingerprint: input.cart_fingerprint,
    });
  },
);

const applySpreadconnectShippingTypeStep = createStep(
  "apply-spreadconnect-shipping-type-for-cart-step",
  async (input: ApplySpreadconnectShippingTypeInput, { container }) => {
    const spreadconnectService = container.resolve(
      SPREADCONNECT_MODULE,
    ) as SpreadconnectService;

    await spreadconnectService.setShippingType(
      input.spreadconnect_order_id,
      input.shipping_type_id,
    );

    return new StepResponse(undefined);
  },
);

export const selectSpreadconnectShippingTypeForCartWorkflow = createWorkflow(
  "select-spreadconnect-shipping-type-for-cart",
  (input: SelectSpreadconnectShippingTypeForCartInput) => {
    const selected = selectSpreadconnectShippingTypeForCartStep(input);

    const shippingMethodResult = addShippingMethodToCartWorkflow.runAsStep({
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

    applySpreadconnectShippingTypeStep({
      spreadconnect_order_id: selected.spreadconnect_order_id,
      shipping_type_id: selected.spreadconnect_shipping_type_id,
      shipping_method_result: shippingMethodResult,
    });

    return new WorkflowResponse(selected);
  },
);
