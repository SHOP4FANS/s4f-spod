import { MedusaError } from "@medusajs/framework/utils";
import {
  createStep,
  createWorkflow,
  StepResponse,
  WorkflowResponse,
} from "@medusajs/framework/workflows-sdk";
import { createHash } from "node:crypto";

import { SPREADCONNECT_MODULE } from "../../modules/spreadconnect/index";
import SpreadconnectService from "../../modules/spreadconnect/service";
import {
  getArticleRemovedWebhookArticleId,
  isArticleRemovedWebhookPayload,
  isArticleWebhookPayload,
  isOrderWebhookPayload,
  isShipmentSentWebhookPayload,
  isSpreadconnectWebhookEnvelope,
} from "../../types/webhook";

// A changed payload creates a new receipt so later tracking data can be applied.
export const spreadconnectWebhookReceiptId = (payload: unknown): string => {
  const canonicalize = (value: unknown): unknown => {
    if (Array.isArray(value)) {
      return value.map(canonicalize);
    }
    if (value && typeof value === "object") {
      return Object.fromEntries(
        Object.entries(value)
          .sort(([a], [b]) => a.localeCompare(b))
          .map(([key, entry]) => [key, canonicalize(entry)]),
      );
    }
    return value;
  };
  return `scwh_${createHash("sha256")
    .update(JSON.stringify(canonicalize(payload)))
    .digest("hex")}`;
};

export const receiveSpreadconnectWebhookStep = createStep(
  "receive-spreadconnect-webhook",
  async (
    input: { payload: unknown },
    { container },
  ): Promise<StepResponse<{ receipt_id: string | null }>> => {
    if (
      isSpreadconnectWebhookEnvelope(input.payload) &&
      ![
        "Article.added",
        "Article.updated",
        "Article.removed",
        "Order.cancelled",
        "Order.processed",
        "Order.needs-action",
        "Shipment.sent",
      ].includes(input.payload.eventType)
    ) {
      return new StepResponse({ receipt_id: null });
    }
    if (
      !isOrderWebhookPayload(input.payload) &&
      !isShipmentSentWebhookPayload(input.payload) &&
      !isArticleWebhookPayload(input.payload) &&
      !isArticleRemovedWebhookPayload(input.payload)
    ) {
      throw new MedusaError(
        MedusaError.Types.INVALID_DATA,
        "Invalid Spreadconnect webhook payload.",
      );
    }
    const service = container.resolve(SPREADCONNECT_MODULE) as SpreadconnectService;
    const id = spreadconnectWebhookReceiptId(input.payload);
    const [existing] = await service.listWebhookReceipts({ id });
    if (!existing) {
      try {
        await service.createWebhookReceipts({
          id,
          event_type: input.payload.eventType,
          resource_key: isArticleWebhookPayload(input.payload)
            ? `article:${input.payload.data.article.id}`
            : isArticleRemovedWebhookPayload(input.payload)
              ? `article:${getArticleRemovedWebhookArticleId(input.payload)}`
              : null,
          payload: input.payload,
          next_attempt_at: new Date(),
        });
      } catch (error) {
        // The primary key also prevents duplicates across concurrent requests.
        const [concurrentReceipt] = await service.listWebhookReceipts({ id });
        if (!concurrentReceipt) {
          throw error;
        }
      }
    }
    // Receipts survive workflow errors and process restarts.
    return new StepResponse({ receipt_id: id });
  },
);

export const receiveSpreadconnectWebhookWorkflow = createWorkflow(
  "receive-spreadconnect-webhook",
  function (input: { payload: unknown }) {
    return new WorkflowResponse(receiveSpreadconnectWebhookStep(input));
  },
);
