import {
  createStep,
  createWorkflow,
  StepResponse,
  WorkflowResponse,
} from "@medusajs/framework/workflows-sdk";
import { SPREADCONNECT_MODULE } from "../../modules/spreadconnect/index";
import SpreadconnectService from "../../modules/spreadconnect/service";

type DeleteWebhookInput = {
  id: string;
};

export const removeWebhookStep = createStep(
  "remove-spreadconnect-webhook-step",
  async (input: DeleteWebhookInput, { container }) => {
    const service: SpreadconnectService = container.resolve(SPREADCONNECT_MODULE);

    await service.removeWebhook(input.id);
    return new StepResponse({ id: input.id, deleted: true });
  },
);

export const deleteSpreadconnectWebhookWorkflow = createWorkflow(
  "delete-spreadconnect-webhook",
  (input: DeleteWebhookInput) => {
    const result = removeWebhookStep(input);
    return new WorkflowResponse(result);
  },
);
