import {
  createStep,
  createWorkflow,
  StepResponse,
  WorkflowResponse,
} from "@medusajs/framework/workflows-sdk";
import { SPREADCONNECT_MODULE } from "../../modules/spreadconnect/index.js";
import SpreadconnectService from "../../modules/spreadconnect/service.js";

export const registerWebhooksStep = createStep(
  "register-spreadconnect-webhooks-step",
  async (_, { container }) => {
    const service: SpreadconnectService =
      container.resolve(SPREADCONNECT_MODULE);

    const result = await service.registerWebhooks();

    return new StepResponse(result);
  },
  async (_, { container }) => {
    console.log("Rollback webhook registration not implemented yet");
  },
);

export const registerSpreadconnectWebhooksWorkflow = createWorkflow(
  "register-spreadconnect-webhooks",
  () => {
    const result = registerWebhooksStep();

    return new WorkflowResponse(result);
  },
);
