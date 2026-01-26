import {
  createStep,
  createWorkflow,
  StepResponse,
  WorkflowResponse,
} from "@medusajs/framework/workflows-sdk";
import { SPREADCONNECT_MODULE } from "../../modules/spreadconnect/index.js";
import SpreadconnectService from "../../modules/spreadconnect/service.js";

type DeleteWebhookInput = {
  id: string;
};

export const removeWebhookStep = createStep(
  "remove-spreadconnect-webhook-step",
  async (input: DeleteWebhookInput, { container }) => {
    const service: SpreadconnectService =
      container.resolve(SPREADCONNECT_MODULE);

    const result = await service.removeWebhook(input.id);

    if (result.status !== 200) {
      throw new Error(result.message);
    }

    return new StepResponse(result);
  },
);

export const deleteSpreadconnectWebhookWorkflow = createWorkflow(
  "delete-spreadconnect-webhook",
  (input: DeleteWebhookInput) => {
    const result = removeWebhookStep(input);
    return new WorkflowResponse(result);
  },
);
