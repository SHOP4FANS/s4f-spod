import { createHash } from "node:crypto";
import {
  createStep,
  createWorkflow,
  StepResponse,
  WorkflowResponse,
} from "@medusajs/framework/workflows-sdk";
import { MedusaError } from "@medusajs/framework/utils";

import { SPREADCONNECT_MODULE } from "../../modules/spreadconnect/index.js";
import SpreadconnectService from "../../modules/spreadconnect/service.js";
import {
  isOrderWebhookPayload,
  isShipmentSentWebhookPayload,
} from "../../modules/spreadconnect/types/webhook.js";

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

export const receiveSpreadconnectOrderWebhookStep = createStep(
  "receive-spreadconnect-order-webhook",
  async (input: { payload: unknown }, { container }) => {
    if (!isOrderWebhookPayload(input.payload) && !isShipmentSentWebhookPayload(input.payload)) {
      throw new MedusaError(
        MedusaError.Types.INVALID_DATA,
        "Invalid Spreadconnect order or shipment payload.",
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

export const receiveSpreadconnectOrderWebhookWorkflow = createWorkflow(
  "receive-spreadconnect-order-webhook",
  function (input: { payload: unknown }) {
    return new WorkflowResponse(receiveSpreadconnectOrderWebhookStep(input));
  },
);
