import type { UpdateFulfillmentDTO } from "@medusajs/framework/types";
import { ContainerRegistrationKeys } from "@medusajs/framework/utils";
import { createStep, StepResponse } from "@medusajs/framework/workflows-sdk";
import { mergeShipmentData, shipmentTrackingLabels } from "../../../mappers/shipment";
import { SPREADCONNECT_MODULE } from "../../../modules/spreadconnect/index";
import SpreadconnectService from "../../../modules/spreadconnect/service";
import {
  areFulfillmentItemsSent,
  PreparedShipment,
  resolveShipmentFulfillment,
  ShipmentOrder,
} from "../../../policies/shipment";
import {
  getMedusaOrderIdFromExternalReference,
  isShipmentSentWebhookPayload,
  type ShipmentSentWebhookPayload,
} from "../../../types/webhook";

export const resolveShipmentOrderStep = createStep(
  "resolve-spreadconnect-shipment-order",
  async (input: { payload: unknown }, { container }) => {
    if (!isShipmentSentWebhookPayload(input.payload)) {
      throw new Error("Invalid Shipment.sent payload.");
    }
    const shipment = input.payload.data.shipment;
    let reference = shipment.externalOrderReference;
    if (!reference) {
      const service = container.resolve(SPREADCONNECT_MODULE) as SpreadconnectService;
      reference = (await service.getOrder(String(shipment.orderId))).externalOrderReference;
    }
    return new StepResponse({
      payload: input.payload,
      order_id: getMedusaOrderIdFromExternalReference(reference),
    });
  },
);

export const prepareShipmentSentStep = createStep(
  "prepare-spreadconnect-shipment-sent",
  async (
    input: { payload: ShipmentSentWebhookPayload; order_id?: string; acquiredLock?: unknown },
    { container },
  ): Promise<StepResponse<PreparedShipment>> => {
    if (!input.order_id) {
      return new StepResponse({
        ship: false,
        result: { status: "ignored", reason: "missing_medusa_reference" },
      });
    }
    const query = container.resolve(ContainerRegistrationKeys.QUERY);
    const { data: orders } = await query.graph({
      entity: "order",
      fields: [
        "id",
        "status",
        "shipping_methods.data",
        "fulfillments.id",
        "fulfillments.data",
        "fulfillments.canceled_at",
        "fulfillments.shipped_at",
        "fulfillments.items.line_item_id",
        "fulfillments.labels.id",
        "fulfillments.labels.tracking_number",
        "fulfillments.labels.tracking_url",
        "fulfillments.labels.label_url",
      ],
      filters: { id: input.order_id },
    });
    const shipment = input.payload.data.shipment;
    const resolved = resolveShipmentFulfillment(orders[0] as ShipmentOrder | undefined, shipment);
    if (!resolved.fulfillment) {
      return new StepResponse({ ship: false, result: resolved.result! });
    }
    const fulfillment = resolved.fulfillment;
    const service = container.resolve(SPREADCONNECT_MODULE) as SpreadconnectService;
    const [externalOrder, externalShipments] = await Promise.all([
      service.getOrder(String(shipment.orderId)),
      service.getShipments(String(shipment.orderId)),
    ]);
    if (
      String(externalOrder.id) !== String(shipment.orderId) ||
      getMedusaOrderIdFromExternalReference(externalOrder.externalOrderReference) !== input.order_id
    ) {
      return new StepResponse({
        ship: false,
        result: { status: "ignored", reason: "external_order_mismatch" },
      });
    }
    const externalItems = externalOrder.orderItems ?? [];
    if (
      shipment.externalOrderItemReferences?.some(
        (reference) => !externalItems.some((item) => item.externalOrderItemReference === reference),
      ) ||
      shipment.orderItemReferences?.some(
        (reference) => !externalItems.some((item) => item.orderItemReference === reference),
      )
    ) {
      return new StepResponse({
        ship: false,
        result: { status: "ignored", reason: "shipment_item_mismatch" },
      });
    }
    const relatedShipments = externalShipments.filter(
      (entry) => entry.id && String(entry.orderId) === String(shipment.orderId) && entry.sentDate,
    );
    const data = mergeShipmentData(fulfillment.data, [...relatedShipments, shipment]);
    const allSent = areFulfillmentItemsSent(fulfillment, externalOrder);
    const shipped = Boolean(fulfillment.shipped_at);
    data.spreadconnect_status = shipped || allSent ? "shipped" : "partially_shipped";
    const trackingLabels = shipmentTrackingLabels(data);
    const labels: NonNullable<UpdateFulfillmentDTO["labels"]> = (fulfillment.labels ?? []).map(
      (label) => ({ id: label.id }),
    );
    for (const label of trackingLabels) {
      const existing = fulfillment.labels?.find((entry) =>
        label.tracking_number
          ? entry.tracking_number === label.tracking_number
          : entry.tracking_url === label.tracking_url,
      );
      if (existing) {
        const index = labels.findIndex((entry) => "id" in entry && entry.id === existing.id);
        labels[index] = { ...label, id: existing.id };
      } else {
        labels.push(label);
      }
    }
    return new StepResponse({
      order_id: input.order_id,
      fulfillment_id: fulfillment.id,
      update: { id: fulfillment.id, data, labels },
      ship: allSent && !shipped,
      result: {
        status: shipped || allSent ? "completed" : "pending",
        reason: shipped ? "already_shipped" : allSent ? "shipped" : "partial_shipment",
        fulfillment_id: fulfillment.id,
      },
    });
  },
);
