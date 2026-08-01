import { type SubscriberArgs, type SubscriberConfig } from "@medusajs/framework";
import { OrderWorkflowEvents, PaymentEvents } from "@medusajs/framework/utils";

import { reconcileSpreadconnectOrderPaymentWorkflow } from "../workflows/spreadconnect-fulfillment/reconcile-order-payment.js";
import type { ReconcileSpreadconnectOrderInput } from "../workflows/spreadconnect-fulfillment/steps/resolve-reconciliation-target.js";

type ReconciliationEventData = {
  id: string;
};

export default async function spreadconnectOrderPaymentReconciliationHandler({
  event,
  container,
}: SubscriberArgs<ReconciliationEventData>) {
  let input: ReconcileSpreadconnectOrderInput;

  if (event.name === OrderWorkflowEvents.PLACED) {
    input = {
      source: "order.placed",
      order_id: event.data.id,
    };
  } else if (event.name === PaymentEvents.CAPTURED) {
    input = {
      source: "payment.captured",
      payment_id: event.data.id,
    };
  } else {
    return;
  }

  await reconcileSpreadconnectOrderPaymentWorkflow(container).run({
    input,
  });
}

export const config: SubscriberConfig = {
  event: [OrderWorkflowEvents.PLACED, PaymentEvents.CAPTURED],
};
