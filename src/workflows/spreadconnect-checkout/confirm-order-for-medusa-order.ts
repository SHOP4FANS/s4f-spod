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

type ConfirmSpreadconnectOrderForMedusaOrderInput = {
  order_id: string;
};

export const confirmSpreadconnectOrderForMedusaOrderStep = createStep(
  "confirm-spreadconnect-order-for-medusa-order-step",
  async (
    input: ConfirmSpreadconnectOrderForMedusaOrderInput,
    { container },
  ): Promise<StepResponse<unknown>> => {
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

    const result = await service.confirmOrderAfterPayment(input.order_id, query, {
      spreadconnectService,
      syncService,
    });

    return new StepResponse(result);
  },
);

export const confirmSpreadconnectOrderForMedusaOrderWorkflow = createWorkflow(
  "confirm-spreadconnect-order-for-medusa-order",
  (input: ConfirmSpreadconnectOrderForMedusaOrderInput) => {
    const result = confirmSpreadconnectOrderForMedusaOrderStep(input);

    return new WorkflowResponse(result);
  },
);
