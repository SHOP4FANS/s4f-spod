import {
  createWorkflow,
  transform,
  when,
  WorkflowResponse,
} from "@medusajs/framework/workflows-sdk";
import { acquireLockStep, releaseLockStep } from "@medusajs/medusa/core-flows";
import { spreadconnectOrderLockKey } from "../../lib/order-lock";

import { preparePaidSpreadconnectFulfillmentStep } from "./steps/prepare-paid-spreadconnect-fulfillment";
import {
  resolveReconciliationTargetStep,
  type ReconcileSpreadconnectOrderInput,
} from "./steps/resolve-reconciliation-target";
import { submitPaidSpreadconnectOrderStep } from "./steps/submit-paid-spreadconnect-order";

export const reconcileSpreadconnectOrderPaymentWorkflow = createWorkflow(
  "reconcile-spreadconnect-order-payment",
  function (input: ReconcileSpreadconnectOrderInput) {
    const target = resolveReconciliationTargetStep(input);
    const lock = transform({ target }, ({ target }) => ({
      key: target.resolved ? spreadconnectOrderLockKey(target.order_id) : [],
      timeout: 30,
      ttl: 300,
      executeOnSubWorkflow: true,
    }));

    const acquiredLock = acquireLockStep(lock);

    const prepared = preparePaidSpreadconnectFulfillmentStep({ target, acquiredLock });
    const submission = when(
      "submit-paid-spreadconnect-order",
      { prepared },
      ({ prepared }) => prepared.eligible,
    ).then(() => submitPaidSpreadconnectOrderStep(prepared));

    const releaseLockInput = transform({ target, submission }, ({ target }) => ({
      key: target.resolved ? spreadconnectOrderLockKey(target.order_id) : [],
      executeOnSubWorkflow: true,
    }));

    releaseLockStep(releaseLockInput);

    return new WorkflowResponse({
      target,
      prepared,
      submission,
    });
  },
);
