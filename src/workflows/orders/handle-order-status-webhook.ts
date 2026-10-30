import {
  createWorkflow,
  transform,
  when,
  WorkflowResponse,
} from "@medusajs/framework/workflows-sdk";
import {
  acquireLockStep,
  createOrderFulfillmentWorkflow,
  releaseLockStep,
} from "@medusajs/medusa/core-flows";
import { spreadconnectOrderLockKey } from "../../lib/order-lock";
import type {
  NormalizedSpreadconnectPrice,
  NormalizedSpreadconnectShippingType,
} from "../../mappers/fulfillment";
import { HandleOrderStatusWebhookInput, isRecord } from "../../policies/order-status";
import { storeSpreadconnectSubmissionOnShippingMethodStep } from "../fulfillment/steps/store-spreadconnect-submission";
import type { SpreadconnectOrderSubmissionResult } from "../fulfillment/steps/submit-paid-spreadconnect-order";
import {
  handleSpreadconnectOrderStatusWebhookStep,
  prepareProcessedSpreadconnectFulfillmentStep,
  resolveSpreadconnectOrderProcessedLockTargetStep,
  resolveSpreadconnectOrderProcessedTargetStep,
} from "./steps/order-status";

export const handleSpreadconnectOrderStatusWebhookWorkflow = createWorkflow(
  "handle-spreadconnect-order-status-webhook",
  function (input: HandleOrderStatusWebhookInput) {
    handleSpreadconnectOrderStatusWebhookStep(input);

    const lockTarget = resolveSpreadconnectOrderProcessedLockTargetStep(input);
    const lock = transform({ lockTarget }, ({ lockTarget }) => ({
      key: lockTarget.action === "lock" ? spreadconnectOrderLockKey(lockTarget.order_id) : [],
      timeout: 30,
      ttl: 300,
      executeOnSubWorkflow: true,
    }));

    const acquiredLock = acquireLockStep(lock);

    const target = resolveSpreadconnectOrderProcessedTargetStep({
      payload: input.payload,
      lockTarget,
      acquiredLock,
    });
    const prepared = prepareProcessedSpreadconnectFulfillmentStep(target);
    const processedSubmission = transform(
      { target, prepared },
      ({ target, prepared }): SpreadconnectOrderSubmissionResult => {
        if (target.action !== "fulfill" || !prepared.eligible) {
          return {
            status: "skipped",
          };
        }

        const methodData = prepared.order.shipping_methods?.[0]?.data;
        const data = isRecord(methodData) ? methodData : {};

        return {
          status: "submitted",
          order_id: target.order_id,
          shipping_method_id: target.shipping_method_id,
          shipping_option_id: prepared.shipping_option_id,
          preferred_type: prepared.preferred_type,
          spreadconnect_order_id: target.spreadconnect_order_id,
          spreadconnect_order_reference: target.spreadconnect_order_reference,
          external_order_reference: target.external_order_reference,
          shipping_type: isRecord(data.shipping_type)
            ? (data.shipping_type as NormalizedSpreadconnectShippingType)
            : undefined,
          shipping_price: isRecord(data.shipping_price)
            ? (data.shipping_price as NormalizedSpreadconnectPrice)
            : undefined,
        };
      },
    );
    const storedSubmission = storeSpreadconnectSubmissionOnShippingMethodStep({
      prepared,
      submission: processedSubmission,
      status: "processed",
    });
    const fulfillmentInput = transform({ prepared, storedSubmission }, ({ prepared }) => {
      if (!prepared.eligible) {
        return {
          order_id: "",
          shipping_option_id: "",
          items: [],
        };
      }

      return {
        order_id: prepared.order_id,
        shipping_option_id: prepared.shipping_option_id,
        items: prepared.items,
      };
    });
    const fulfillment = when(
      "create-processed-spreadconnect-fulfillment",
      { target, prepared },
      ({ target, prepared }) => target.action === "fulfill" && prepared.eligible,
    ).then(() =>
      createOrderFulfillmentWorkflow.runAsStep({
        input: fulfillmentInput,
      }),
    );
    const releaseLockInput = transform(
      { lockTarget, storedSubmission, fulfillment },
      ({ lockTarget }) => ({
        key: lockTarget.action === "lock" ? spreadconnectOrderLockKey(lockTarget.order_id) : [],
        executeOnSubWorkflow: true,
      }),
    );

    releaseLockStep(releaseLockInput);

    return new WorkflowResponse({
      target,
      prepared,
      storedSubmission,
      fulfillment,
    });
  },
);
export * from "../../policies/order-status";
