import {
  acquireLockStep,
  createOrderFulfillmentWorkflow,
  releaseLockStep,
} from "@medusajs/medusa/core-flows";
import {
  createWorkflow,
  transform,
  when,
  WorkflowResponse,
} from "@medusajs/framework/workflows-sdk";

import {
  preparePaidSpreadconnectFulfillmentStep,
  type PreparedFulfillment,
} from "./steps/prepare-paid-spreadconnect-fulfillment.js";
import {
  resolveReconciliationTargetStep,
  type ReconcileSpreadconnectOrderInput,
} from "./steps/resolve-reconciliation-target.js";

export const reconcileSpreadconnectOrderPaymentWorkflow = createWorkflow(
  "reconcile-spreadconnect-order-payment",
  function (input: ReconcileSpreadconnectOrderInput) {
    const target = resolveReconciliationTargetStep(input);
    const lock = transform({ target }, ({ target }) => ({
      key: target.resolved ? `spreadconnect:order-fulfillment:${target.order_id}` : [],
    }));

    acquireLockStep({
      key: lock.key,
      timeout: 30,
      ttl: 300,
    });

    const prepared = preparePaidSpreadconnectFulfillmentStep(target);
    const fulfillmentInput = transform(
      { prepared },
      ({ prepared }: { prepared: PreparedFulfillment }) => {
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
      },
    );
    const fulfillment = when(
      "create-paid-spreadconnect-fulfillment",
      { prepared },
      ({ prepared }) => prepared.eligible,
    ).then(() =>
      createOrderFulfillmentWorkflow.runAsStep({
        input: fulfillmentInput,
      }),
    );

    releaseLockStep({
      key: lock.key,
    });

    return new WorkflowResponse({
      target,
      prepared,
      fulfillment,
    });
  },
);
