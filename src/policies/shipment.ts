import type { FulfillmentDTO, UpdateFulfillmentDTO } from "@medusajs/framework/types";
import type { Order, Shipment } from "spreadconnect-js-sdk" with {
  "resolution-mode": "import",
};

export type ShipmentWebhookResult = {
  status: "completed" | "pending" | "ignored";
  reason: string;
  fulfillment_id?: string;
};

export type ShipmentOrder = {
  id: string;
  status: string;
  shipping_methods?: Array<{ data?: Record<string, unknown> | null }>;
  fulfillments?: FulfillmentDTO[];
};

export const resolveShipmentFulfillment = (
  order: ShipmentOrder | undefined,
  shipment: Shipment,
): { result?: ShipmentWebhookResult; fulfillment?: FulfillmentDTO } => {
  if (!order) {
    return { result: { status: "pending", reason: "order_not_found" } };
  }
  if (order.status === "canceled") {
    return { result: { status: "ignored", reason: "order_canceled" } };
  }
  const orderId = String(shipment.orderId);
  const matching = (order.fulfillments ?? []).filter(
    (fulfillment) =>
      fulfillment.data?.integration === "spreadconnect" &&
      String(fulfillment.data.spreadconnect_order_id) === orderId,
  );
  const active = matching.filter((fulfillment) => !fulfillment.canceled_at);
  if (active.length > 1) {
    return { result: { status: "ignored", reason: "ambiguous_fulfillment" } };
  }
  if (active.length === 1) {
    return { fulfillment: active[0] };
  }
  if (matching.length) {
    return { result: { status: "ignored", reason: "fulfillment_canceled" } };
  }
  const methods = order.shipping_methods ?? [];
  if (methods.some((method) => String(method.data?.spreadconnect_order_id) === orderId)) {
    return { result: { status: "pending", reason: "fulfillment_not_found" } };
  }
  if (
    methods.some(
      (method) =>
        method.data?.integration === "spreadconnect" && !method.data.spreadconnect_order_id,
    )
  ) {
    return { result: { status: "pending", reason: "submission_not_stored" } };
  }
  return { result: { status: "ignored", reason: "spreadconnect_order_mismatch" } };
};

export const areFulfillmentItemsSent = (
  fulfillment: Pick<FulfillmentDTO, "items">,
  order: Order,
): boolean => {
  const lineIds = [...new Set(fulfillment.items.map((item) => item.line_item_id))];
  return (
    lineIds.length > 0 &&
    lineIds.every((id) => {
      const items = (order.orderItems ?? []).filter(
        (item) => item.externalOrderItemReference === id,
      );
      return Boolean(id) && items.length > 0 && items.every((item) => item.state === "SENT");
    })
  );
};

export type PreparedShipment = {
  result: ShipmentWebhookResult;
  update?: UpdateFulfillmentDTO & { id: string };
  order_id?: string;
  fulfillment_id?: string;
  ship: boolean;
};
