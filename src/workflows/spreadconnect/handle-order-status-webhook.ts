import type { Logger } from "@medusajs/framework/types";
import { ContainerRegistrationKeys } from "@medusajs/framework/utils";
import {
  createStep,
  createWorkflow,
  StepResponse,
  WorkflowResponse,
} from "@medusajs/framework/workflows-sdk";

import {
  getSpreadconnectWebhookOrderId,
  getSpreadconnectWebhookExternalOrderReference,
  isOrderNeedsActionWebhookPayload,
  isOrderProcessedWebhookPayload,
  isSpreadconnectWebhookEnvelope,
  type OrderNeedsActionWebhookPayload,
  type OrderProcessedWebhookPayload,
} from "../../modules/spreadconnect/types/webhook.js";

type HandleOrderStatusWebhookInput = {
  payload: unknown;
};

type HandleOrderStatusWebhookOutput = {
  status: "ignored" | "logged";
  eventType?: string;
  priority?: "info" | "warn";
};

const orderStatusLogPayload = (
  payload: OrderProcessedWebhookPayload | OrderNeedsActionWebhookPayload,
) => ({
  spreadconnect_order_id: getSpreadconnectWebhookOrderId(payload),
  spreadconnect_order_reference: payload.data.orderReference,
  external_order_reference: getSpreadconnectWebhookExternalOrderReference(payload),
  state: payload.data.state,
});

export const handleSpreadconnectOrderStatusWebhookStep = createStep(
  "handle-spreadconnect-order-status-webhook-step",
  async (
    input: HandleOrderStatusWebhookInput,
    { container },
  ): Promise<StepResponse<HandleOrderStatusWebhookOutput>> => {
    const logger = container.resolve(ContainerRegistrationKeys.LOGGER) as Logger;

    if (!isSpreadconnectWebhookEnvelope(input.payload)) {
      throw new Error("Invalid Spreadconnect webhook payload.");
    }

    if (isOrderProcessedWebhookPayload(input.payload)) {
      logger.info(
        JSON.stringify({
          event: "spreadconnect_order_processed_webhook",
          ...orderStatusLogPayload(input.payload),
        }),
      );

      return new StepResponse({
        status: "logged",
        eventType: "Order.processed",
        priority: "info",
      });
    }

    if (isOrderNeedsActionWebhookPayload(input.payload)) {
      logger.warn(
        JSON.stringify({
          event: "spreadconnect_order_needs_action_webhook",
          ...orderStatusLogPayload(input.payload),
        }),
      );

      return new StepResponse({
        status: "logged",
        eventType: "Order.needs-action",
        priority: "warn",
      });
    }

    logger.info(
      `Ignoring Spreadconnect webhook event ${input.payload.eventType} in order status workflow.`,
    );

    return new StepResponse({
      status: "ignored",
      eventType: input.payload.eventType,
    });
  },
);

export const handleSpreadconnectOrderStatusWebhookWorkflow = createWorkflow(
  "handle-spreadconnect-order-status-webhook",
  function (input: HandleOrderStatusWebhookInput) {
    const result = handleSpreadconnectOrderStatusWebhookStep(input);

    return new WorkflowResponse(result);
  },
);
