import {
  createWorkflow,
  transform,
  when,
  WorkflowResponse,
} from "@medusajs/framework/workflows-sdk";
import {
  acquireLockStep,
  createOrderShipmentWorkflow,
  releaseLockStep,
  updateFulfillmentWorkflow,
} from "@medusajs/medusa/core-flows";
import { spreadconnectOrderLockKey } from "../../lib/order-lock";
import { prepareShipmentSentStep, resolveShipmentOrderStep } from "./steps/shipment";

export const handleSpreadconnectShipmentSentWebhookWorkflow = createWorkflow(
  "handle-spreadconnect-shipment-sent-webhook",
  function (input: { payload: unknown }) {
    const target = resolveShipmentOrderStep(input);
    const lock = transform({ target }, ({ target }) => ({
      key: target.order_id ? spreadconnectOrderLockKey(target.order_id) : [],
      timeout: 30,
      ttl: 300,
      executeOnSubWorkflow: true,
    }));
    const acquiredLock = acquireLockStep(lock);
    const prepared = prepareShipmentSentStep({
      payload: target.payload,
      order_id: target.order_id,
      acquiredLock,
    });
    const update = when("store-spreadconnect-shipment-data", { prepared }, ({ prepared }) =>
      Boolean(prepared.update),
    ).then(() =>
      updateFulfillmentWorkflow.runAsStep({
        input: transform({ prepared }, ({ prepared }) => prepared.update!),
      }),
    );
    const shipmentInput = transform({ prepared, update }, ({ prepared, update }) => ({
      order_id: prepared.order_id!,
      fulfillment_id: prepared.fulfillment_id!,
      // Medusa derives shipment quantities from the fulfillment items.
      items: [],
      // Keep label IDs so the core workflow does not create duplicate labels.
      labels:
        update?.labels?.map((label) => ({
          id: label.id,
          tracking_number: label.tracking_number,
          tracking_url: label.tracking_url,
          label_url: label.label_url,
        })) ?? [],
    }));
    const shipped = when(
      "register-spreadconnect-order-shipment",
      { prepared },
      ({ prepared }) => prepared.ship,
    ).then(() => createOrderShipmentWorkflow.runAsStep({ input: shipmentInput }));
    const release = transform({ target, update, shipped }, ({ target }) => ({
      key: target.order_id ? spreadconnectOrderLockKey(target.order_id) : [],
      executeOnSubWorkflow: true,
    }));
    releaseLockStep(release);
    return new WorkflowResponse(prepared.result);
  },
);
export * from "../../mappers/shipment";
export * from "../../policies/shipment";
