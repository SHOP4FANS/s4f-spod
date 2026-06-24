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

type CancelStaleSpreadconnectDraftOrdersInput = {
  older_than?: Date;
  limit?: number;
};

export const cancelStaleSpreadconnectDraftOrdersStep = createStep(
  "cancel-stale-spreadconnect-draft-orders-step",
  async (
    input: CancelStaleSpreadconnectDraftOrdersInput,
    { container },
  ): Promise<StepResponse<unknown>> => {
    const service = container.resolve(
      SPREADCONNECT_CHECKOUT_MODULE,
    ) as SpreadconnectCheckoutService;
    const spreadconnectService = container.resolve(
      SPREADCONNECT_MODULE,
    ) as SpreadconnectService;
    const syncService = container.resolve(
      SPREADCONNECT_ORDER_SYNC_MODULE,
    ) as SpreadconnectOrderSyncModuleService;

    const result = await service.cancelStaleDraftOrders(
      {
        spreadconnectService,
        syncService,
      },
      {
        olderThan: input.older_than,
        limit: input.limit,
      },
    );

    return new StepResponse(result);
  },
);

export const cancelStaleSpreadconnectDraftOrdersWorkflow = createWorkflow(
  "cancel-stale-spreadconnect-draft-orders",
  (input: CancelStaleSpreadconnectDraftOrdersInput = {}) => {
    const result = cancelStaleSpreadconnectDraftOrdersStep(input);

    return new WorkflowResponse(result);
  },
);
