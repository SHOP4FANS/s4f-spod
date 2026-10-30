import { MathBN } from "@medusajs/framework/utils";
import {
  isRecord,
  SpreadconnectWebhookFulfillmentRecord,
  SpreadconnectWebhookOrderRecord,
  toNonEmptyString,
} from "../policies/order-cancellation";

export const getInventoryId = (value: unknown): string | undefined => {
  if (typeof value === "string") {
    return toNonEmptyString(value);
  }

  if (isRecord(value)) {
    return toNonEmptyString(value.id);
  }

  return undefined;
};

export const prepareCancelOrderFulfillmentItems = (input: {
  order: SpreadconnectWebhookOrderRecord;
  fulfillment: SpreadconnectWebhookFulfillmentRecord;
}) => {
  const fulfillmentItems = input.fulfillment.items ?? [];
  const lineItemIds = Array.from(
    new Set(
      fulfillmentItems
        .map((item) => toNonEmptyString(item.line_item_id))
        .filter((id): id is string => Boolean(id)),
    ),
  );

  return lineItemIds.map((lineItemId) => {
    const orderItem = input.order.items?.find((item) => item.id === lineItemId);
    const fulfillmentItem = fulfillmentItems.find((item) => item.line_item_id === lineItemId);
    const inventoryItems = orderItem?.variant?.manage_inventory
      ? orderItem.variant.inventory_items
      : undefined;
    let quantity = fulfillmentItem?.quantity;

    if (inventoryItems?.length && fulfillmentItem?.inventory_item_id) {
      const inventoryItem = inventoryItems.find(
        (item) => getInventoryId(item.inventory) === fulfillmentItem.inventory_item_id,
      );

      if (inventoryItem?.required_quantity) {
        quantity = MathBN.div(
          quantity as Parameters<typeof MathBN.div>[0],
          inventoryItem.required_quantity as Parameters<typeof MathBN.div>[1],
        );
      }
    }

    return {
      id: lineItemId,
      quantity,
    };
  });
};
