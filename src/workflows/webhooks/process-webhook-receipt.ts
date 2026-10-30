import type { ILockingModule, Logger } from "@medusajs/framework/types";
import { Modules } from "@medusajs/framework/utils";
import {
  createStep,
  createWorkflow,
  StepResponse,
  WorkflowResponse,
} from "@medusajs/framework/workflows-sdk";
import { syncArticleWorkflow } from "../products/sync-article";

import { SPREADCONNECT_MODULE } from "../../modules/spreadconnect/index";
import SpreadconnectService from "../../modules/spreadconnect/service";
import { handleSpreadconnectOrderCancelledWebhookWorkflow } from "../orders/handle-order-cancelled-webhook";
import { handleSpreadconnectOrderStatusWebhookWorkflow } from "../orders/handle-order-status-webhook";
import {
  handleSpreadconnectShipmentSentWebhookWorkflow,
  type ShipmentWebhookResult,
} from "../orders/handle-shipment-sent-webhook";

import { importArticleRemovedWebhookWorkflow } from "../products/import-article-removed-webhook";

export const webhookRetryDate = (attempts: number, now = new Date()): Date =>
  new Date(now.getTime() + Math.min(60 * 2 ** Math.min(attempts - 1, 6), 3600) * 1000);

export const processSpreadconnectWebhookReceiptStep = createStep(
  "process-spreadconnect-webhook-receipt",
  async (input: { receipt_id: string }, { container }) => {
    const service = container.resolve(SPREADCONNECT_MODULE) as SpreadconnectService;
    const locking = container.resolve(Modules.LOCKING) as ILockingModule;
    const logger = container.resolve("logger") as Logger;
    const result = await locking.execute(
      `spreadconnect:receipt:${input.receipt_id}`,
      async () => {
        const receipt = await service.retrieveWebhookReceipt(input.receipt_id);
        const process = async () => {
          if (
            receipt.status !== "pending" ||
            new Date(receipt.next_attempt_at).getTime() > Date.now()
          ) {
            return { status: receipt.status, reason: "not_due" };
          }
          const attempts = receipt.attempts + 1;
          let outcome: ShipmentWebhookResult;
          try {
            if (receipt.event_type.startsWith("Article.")) {
              outcome = await (async () => {
                const [newer] = await service.listWebhookReceipts(
                  {
                    resource_key: receipt.resource_key,
                    status: "completed",
                    created_at: { $gt: receipt.created_at },
                  },
                  { take: 1 },
                );
                if (newer) return { status: "ignored" as const, reason: "superseded" };
                if (receipt.event_type === "Article.removed") {
                  await importArticleRemovedWebhookWorkflow(container).run({
                    input: { payload: receipt.payload },
                  });
                } else {
                  await syncArticleWorkflow(container).run({ input: { payload: receipt.payload } });
                }
                return { status: "completed" as const, reason: "synchronized" };
              })();
            } else if (receipt.event_type === "Shipment.sent") {
              const { result } = await handleSpreadconnectShipmentSentWebhookWorkflow(
                container,
              ).run({
                input: { payload: receipt.payload },
              });
              outcome = result;
            } else if (receipt.event_type === "Order.cancelled") {
              const { result } = await handleSpreadconnectOrderCancelledWebhookWorkflow(
                container,
              ).run({ input: { payload: receipt.payload } });
              if (result.target.action === "ignored") {
                outcome = {
                  status: result.target.reason === "order_not_found" ? "pending" : "ignored",
                  reason: result.target.reason,
                };
              } else {
                outcome = {
                  status:
                    result.canceledOrder?.status === "active_order_change"
                      ? "pending"
                      : "completed",
                  reason: result.canceledOrder?.status ?? "already_canceled",
                };
              }
            } else {
              const { result } = await handleSpreadconnectOrderStatusWebhookWorkflow(container).run(
                {
                  input: { payload: receipt.payload },
                },
              );
              if (
                receipt.event_type === "Order.needs-action" ||
                result.target.action === "already_fulfilled" ||
                result.fulfillment
              ) {
                outcome = { status: "completed", reason: "processed" };
              } else if (result.target.action === "ignored") {
                outcome = {
                  status: result.target.reason === "order_not_found" ? "pending" : "ignored",
                  reason: result.target.reason,
                };
              } else {
                outcome = {
                  status: "pending",
                  reason: result.prepared.eligible
                    ? "fulfillment_not_created"
                    : result.prepared.reason,
                };
              }
            }
          } catch (error) {
            // Store only the error class. External errors can contain customer data.
            outcome = {
              status: "pending",
              reason: error instanceof Error ? error.constructor.name : "UnknownError",
            };
            logger.warn(
              JSON.stringify({
                event: "spreadconnect_webhook_retry",
                receipt_id: receipt.id,
                error_class: outcome.reason,
              }),
            );
          }
          await service.updateWebhookReceipts({
            id: receipt.id,
            attempts,
            status: outcome.status,
            next_attempt_at: webhookRetryDate(attempts),
            last_error: outcome.status === "pending" ? outcome.reason : null,
          });
          return outcome;
        };
        return receipt.event_type.startsWith("Article.")
          ? locking.execute("spreadconnect:product-sync", process, { timeout: 30 })
          : process();
      },
      { timeout: 30 },
    );
    return new StepResponse(result);
  },
);

export const processSpreadconnectWebhookReceiptWorkflow = createWorkflow(
  "process-spreadconnect-webhook-receipt",
  function (input: { receipt_id: string }) {
    return new WorkflowResponse(processSpreadconnectWebhookReceiptStep(input));
  },
);
