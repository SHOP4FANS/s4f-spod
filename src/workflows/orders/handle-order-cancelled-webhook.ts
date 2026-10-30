import {
  createWorkflow,
  transform,
  when,
  WorkflowResponse,
} from "@medusajs/framework/workflows-sdk";
import { acquireLockStep, releaseLockStep } from "@medusajs/medusa/core-flows";
import { spreadconnectOrderLockKey } from "../../lib/order-lock";
import { HandleOrderCancelledWebhookInput } from "../../policies/order-cancellation";
import {
  cancelSpreadconnectWebhookFulfillmentLocallyStep,
  cancelSpreadconnectWebhookOrderStep,
  resolveSpreadconnectOrderCancellationLockTargetStep,
  resolveSpreadconnectOrderCancellationTargetStep,
} from "./steps/order-cancellation";

export const handleSpreadconnectOrderCancelledWebhookWorkflow = createWorkflow(
  "handle-spreadconnect-order-cancelled-webhook",
  function (input: HandleOrderCancelledWebhookInput) {
    const lockTarget = resolveSpreadconnectOrderCancellationLockTargetStep(input);
    const lock = transform({ lockTarget }, ({ lockTarget }) => ({
      key: lockTarget.action === "lock" ? spreadconnectOrderLockKey(lockTarget.order_id) : [],
      timeout: 30,
      ttl: 300,
      executeOnSubWorkflow: true,
    }));

    const acquiredLock = acquireLockStep(lock);

    const target = resolveSpreadconnectOrderCancellationTargetStep({
      payload: input.payload,
      lockTarget,
      acquiredLock,
    });

    const canceledFulfillment = when(
      "cancel-spreadconnect-order-fulfillment",
      { target },
      ({ target }) => target.action === "cancel" && Boolean(target.fulfillment_id),
    ).then(() => cancelSpreadconnectWebhookFulfillmentLocallyStep(target));

    const cancelOrderTarget = transform({ target, canceledFulfillment }, ({ target }) => {
      if (target.action !== "cancel") {
        return {
          action: "ignored" as const,
          reason: "order_not_found" as const,
        };
      }

      return target;
    });

    const canceledOrder = when(
      "cancel-spreadconnect-order",
      { target },
      ({ target }) => target.action === "cancel",
    ).then(() => cancelSpreadconnectWebhookOrderStep(cancelOrderTarget));

    const releaseLockInput = transform(
      { lockTarget, canceledFulfillment, canceledOrder },
      ({ lockTarget }) => ({
        key: lockTarget.action === "lock" ? spreadconnectOrderLockKey(lockTarget.order_id) : [],
        executeOnSubWorkflow: true,
      }),
    );

    releaseLockStep(releaseLockInput);

    return new WorkflowResponse({
      target,
      canceledFulfillment,
      canceledOrder,
    });
  },
);
export * from "../../mappers/order-cancellation";
export * from "../../policies/order-cancellation";
