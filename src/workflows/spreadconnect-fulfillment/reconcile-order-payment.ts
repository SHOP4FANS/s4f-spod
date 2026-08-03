import {
  acquireLockStep,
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
} from "./steps/prepare-paid-spreadconnect-fulfillment.js";
import {
  resolveReconciliationTargetStep,
  type ReconcileSpreadconnectOrderInput,
} from "./steps/resolve-reconciliation-target.js";
import { storeSpreadconnectSubmissionOnShippingMethodStep } from "./steps/store-spreadconnect-submission.js";
import { submitPaidSpreadconnectOrderStep } from "./steps/submit-paid-spreadconnect-order.js";

export const reconcileSpreadconnectOrderPaymentWorkflow = createWorkflow(
  "reconcile-spreadconnect-order-payment",
  function (input: ReconcileSpreadconnectOrderInput) {
    const target = resolveReconciliationTargetStep(input);
    const lock = transform({ target }, ({ target }) => ({
      key: target.resolved ? `spreadconnect:order-submit:${target.order_id}` : [],
    }));

    acquireLockStep({
      key: lock.key,
      timeout: 30,
      ttl: 300,
    });

    const prepared = preparePaidSpreadconnectFulfillmentStep(target);
    const submission = when(
      "submit-paid-spreadconnect-order",
      { prepared },
      ({ prepared }) => prepared.eligible,
    ).then(() => submitPaidSpreadconnectOrderStep(prepared));

    const storedSubmission = storeSpreadconnectSubmissionOnShippingMethodStep({
      prepared,
      submission,
    });

    const releaseLockInput = transform({ target, storedSubmission }, ({ target }) => ({
      key: target.resolved ? `spreadconnect:order-submit:${target.order_id}` : [],
    }));

    releaseLockStep(releaseLockInput);

    return new WorkflowResponse({
      target,
      prepared,
      submission,
      storedSubmission,
    });
  },
);
