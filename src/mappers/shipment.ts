import type { CreateFulfillmentLabelDTO } from "@medusajs/framework/types";
import type { Shipment, TrackingInfo } from "spreadconnect-js-sdk" with {
  "resolution-mode": "import",
};

export const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

export const mergeShipmentData = (
  current: Record<string, unknown> | null,
  shipments: Shipment[],
): Record<string, unknown> => {
  const stored = isRecord(current?.spreadconnect_shipments)
    ? { ...current.spreadconnect_shipments }
    : {};
  for (const shipment of shipments) {
    if (!shipment.id) {
      continue;
    }
    const storedShipment = stored[String(shipment.id)];
    const previous = isRecord(storedShipment) ? storedShipment : {};
    const existingTracking = Array.isArray(previous.tracking) ? previous.tracking : [];
    const tracking = new Map<string, TrackingInfo>();
    for (const value of [...existingTracking, ...(shipment.tracking ?? [])]) {
      if (!isRecord(value)) {
        continue;
      }
      const code = typeof value.code === "string" ? value.code.trim() : "";
      const url = typeof value.url === "string" ? value.url.trim() : "";
      if (code || url) {
        const key = code ? `code:${code}` : `url:${url}`;
        tracking.set(key, {
          ...tracking.get(key),
          ...(code ? { code } : {}),
          ...(url ? { url } : {}),
        });
      }
    }
    stored[String(shipment.id)] = {
      ...previous,
      shipment_id: String(shipment.id),
      ...(shipment.sentDate ? { sent_at: shipment.sentDate } : {}),
      ...(shipment.closedDate ? { closed_at: shipment.closedDate } : {}),
      ...(shipment.orderItemReferences
        ? { order_item_references: shipment.orderItemReferences }
        : {}),
      ...(shipment.externalOrderItemReferences
        ? { line_item_ids: shipment.externalOrderItemReferences }
        : {}),
      tracking: [...tracking.values()],
    };
  }
  return { ...current, spreadconnect_shipments: stored };
};

export const shipmentTrackingLabels = (
  data: Record<string, unknown>,
): Array<Omit<CreateFulfillmentLabelDTO, "fulfillment_id">> => {
  const labels = new Map<string, Omit<CreateFulfillmentLabelDTO, "fulfillment_id">>();
  const shipments = isRecord(data.spreadconnect_shipments)
    ? Object.values(data.spreadconnect_shipments)
    : [];
  for (const shipment of shipments) {
    if (!isRecord(shipment) || !Array.isArray(shipment.tracking)) {
      continue;
    }
    for (const tracking of shipment.tracking) {
      if (!isRecord(tracking)) {
        continue;
      }
      const code = typeof tracking.code === "string" ? tracking.code : "";
      const url = typeof tracking.url === "string" ? tracking.url : "";
      if (code || url) {
        labels.set(code ? `code:${code}` : `url:${url}`, {
          tracking_number: code,
          tracking_url: url,
          label_url: "",
        });
      }
    }
  }
  return [...labels.values()];
};
