import type { Logger, MedusaContainer } from "@medusajs/framework/types";

import { SPREADCONNECT_MODULE } from "../modules/spreadconnect/index.js";
import SpreadconnectService from "../modules/spreadconnect/service.js";
import { processSpreadconnectWebhookReceiptWorkflow } from "../workflows/spreadconnect/process-webhook-receipt.js";

export default async function spreadconnectWebhookRetries(container: MedusaContainer) {
  const service = container.resolve(SPREADCONNECT_MODULE) as SpreadconnectService;
  const logger = container.resolve("logger") as Logger;
  const receipts = await service.listWebhookReceipts(
    { status: "pending", next_attempt_at: { $lte: new Date() } },
    { take: 50, order: { next_attempt_at: "ASC", created_at: "ASC" } },
  );
  for (const receipt of receipts) {
    try {
      await processSpreadconnectWebhookReceiptWorkflow(container).run({
        input: { receipt_id: receipt.id },
      });
    } catch (error) {
      logger.warn(
        JSON.stringify({
          event: "spreadconnect_webhook_worker_failed",
          receipt_id: receipt.id,
          error_class: error instanceof Error ? error.constructor.name : "UnknownError",
        }),
      );
    }
  }
}

export const config = { name: "spreadconnect-webhook-retries", schedule: "* * * * *" };
