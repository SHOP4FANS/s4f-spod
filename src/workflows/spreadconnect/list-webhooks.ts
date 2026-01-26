import {
  createStep,
  createWorkflow,
  StepResponse,
  WorkflowResponse,
} from "@medusajs/framework/workflows-sdk";
import { SPREADCONNECT_MODULE } from "../../modules/spreadconnect/index.js";
import SpreadconnectService from "../../modules/spreadconnect/service.js";

export const listWebhooksStep = createStep(
  "list-spreadconnect-webhooks-step",
  async (_, { container }) => {
    const service: SpreadconnectService =
      container.resolve(SPREADCONNECT_MODULE);

    const subscriptions = await service.listWebhooks();

    return new StepResponse(subscriptions);
  },
);

export const listSpreadconnectWebhooksWorkflow = createWorkflow(
  "list-spreadconnect-webhooks",
  () => {
    const result = listWebhooksStep();

    return new WorkflowResponse(result);
  },
);
