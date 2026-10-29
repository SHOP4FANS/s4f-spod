import type { OrderShippingMethodDTO } from "@medusajs/framework/types";
import { Modules } from "@medusajs/framework/utils";
import { createStep, StepResponse } from "@medusajs/framework/workflows-sdk";

import type { PreparedSpreadconnectOrderSubmission } from "./prepare-paid-spreadconnect-fulfillment.js";
import type { SpreadconnectOrderSubmissionResult } from "./submit-paid-spreadconnect-order.js";

type StoreSpreadconnectSubmissionInput = {
  prepared: PreparedSpreadconnectOrderSubmission;
  submission?: SpreadconnectOrderSubmissionResult;
  status?: "submitted" | "processed";
};

type StoreSpreadconnectSubmissionResult =
  | {
      status: "skipped";
    }
  | {
      status: "stored";
      shipping_method_id: string;
      data: Record<string, unknown>;
    };

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

export const mergeSpreadconnectSubmissionData = (
  currentData: Record<string, unknown> | null | undefined,
  submission: Extract<SpreadconnectOrderSubmissionResult, { status: "submitted" }>,
  status: "submitted" | "processed" = "submitted",
): Record<string, unknown> => ({
  ...(isRecord(currentData) ? currentData : {}),
  integration: "spreadconnect",
  preferred_type: submission.preferred_type,
  spreadconnect_order_id: submission.spreadconnect_order_id,
  spreadconnect_order_reference: submission.spreadconnect_order_reference,
  external_order_reference: submission.external_order_reference,
  shipping_type: submission.shipping_type,
  shipping_price: submission.shipping_price,
  spreadconnect_status: status,
});

export const storeSpreadconnectSubmissionOnShippingMethodStep = createStep(
  "store-spreadconnect-submission-on-shipping-method",
  async (
    input: StoreSpreadconnectSubmissionInput,
    { container },
  ): Promise<
    StepResponse<
      StoreSpreadconnectSubmissionResult,
      { shipping_method_id: string; data: Record<string, unknown> | null } | void
    >
  > => {
    if (!input.prepared.eligible || input.submission?.status !== "submitted") {
      return new StepResponse({ status: "skipped" });
    }

    const orderService = container.resolve(Modules.ORDER) as {
      listOrderShippingMethods: (
        filters: Record<string, unknown>,
        config?: Record<string, unknown>,
      ) => Promise<OrderShippingMethodDTO[]>;
      updateOrderShippingMethods: (
        data: Array<{ id: string; data: Record<string, unknown> }>,
      ) => Promise<OrderShippingMethodDTO[]>;
    };
    const [current] = await orderService.listOrderShippingMethods(
      { id: input.prepared.shipping_method_id },
      { select: ["id", "data"] },
    );
    const previousData = isRecord(current?.data) ? current.data : null;
    const data = mergeSpreadconnectSubmissionData(
      previousData,
      input.submission,
      input.status ?? "submitted",
    );

    await orderService.updateOrderShippingMethods([
      {
        id: input.prepared.shipping_method_id,
        data,
      },
    ]);

    return new StepResponse(
      {
        status: "stored",
        shipping_method_id: input.prepared.shipping_method_id,
        data,
      },
      {
        shipping_method_id: input.prepared.shipping_method_id,
        data: previousData,
      },
    );
  },
  async (compensationInput, { container }) => {
    if (!compensationInput) {
      return;
    }

    const orderService = container.resolve(Modules.ORDER) as {
      updateOrderShippingMethods: (
        data: Array<{ id: string; data: Record<string, unknown> | null }>,
      ) => Promise<OrderShippingMethodDTO[]>;
    };

    await orderService.updateOrderShippingMethods([
      {
        id: compensationInput.shipping_method_id,
        data: compensationInput.data,
      },
    ]);
  },
);
