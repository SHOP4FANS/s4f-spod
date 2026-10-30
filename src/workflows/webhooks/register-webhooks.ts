import type { ILockingModule } from "@medusajs/framework/types";
import { Modules } from "@medusajs/framework/utils";
import {
  createStep,
  createWorkflow,
  StepResponse,
  WorkflowResponse,
} from "@medusajs/framework/workflows-sdk";
import type { EventType } from "spreadconnect-js-sdk" with { "resolution-mode": "import" };
import { SPREADCONNECT_MODULE } from "../../modules/spreadconnect/index";
import SpreadconnectService from "../../modules/spreadconnect/service";
import { SpreadconnectApiService } from "../../services/spreadconnect-api";

export type WebhookRegistrationResult = {
  event: EventType;
  status: "created" | "existing" | "failed";
  error?: string;
};

export async function registerWebhooks(
  service: SpreadconnectService,
): Promise<WebhookRegistrationResult[]> {
  const configuration = service.getWebhookConfiguration();
  const subscriptions = await service.listWebhooks();
  const results: WebhookRegistrationResult[] = [];
  for (const event of SpreadconnectApiService.webhookEvents()) {
    if (
      subscriptions.some((entry) => entry.eventType === event && entry.url === configuration.url)
    ) {
      results.push({ event, status: "existing" });
      continue;
    }
    try {
      await service.createWebhook({ ...configuration, eventType: event });
      results.push({ event, status: "created" });
    } catch (error) {
      results.push({
        event,
        status: "failed",
        error: error instanceof Error ? error.name : "UnknownError",
      });
    }
  }
  return results;
}

const registerWebhooksStep = createStep(
  "register-spreadconnect-webhooks",
  async (_, { container }) => {
    const service = container.resolve<SpreadconnectService>(SPREADCONNECT_MODULE);
    const locking = container.resolve<ILockingModule>(Modules.LOCKING);
    const result = await locking.execute(
      "spreadconnect:webhook-registration",
      () => registerWebhooks(service),
      { timeout: 30 },
    );
    return new StepResponse(result);
  },
);

export const registerSpreadconnectWebhooksWorkflow = createWorkflow(
  "register-spreadconnect-webhooks",
  function () {
    return new WorkflowResponse(registerWebhooksStep());
  },
);
