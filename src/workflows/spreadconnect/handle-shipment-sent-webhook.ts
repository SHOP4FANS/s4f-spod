import type {
  CreateFulfillmentLabelDTO,
  FulfillmentDTO,
  Query,
  UpdateFulfillmentDTO,
} from "@medusajs/framework/types";
import { ContainerRegistrationKeys } from "@medusajs/framework/utils";
import {
  createStep,
  createWorkflow,
  StepResponse,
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
import type { Order, Shipment, TrackingInfo } from "spreadconnect-js-sdk" with {
  "resolution-mode": "import",
};

import { spreadconnectOrderLockKey } from "../../lib/spreadconnect-order-lock.js";
import { SPREADCONNECT_MODULE } from "../../modules/spreadconnect/index.js";
import SpreadconnectService from "../../modules/spreadconnect/service.js";
import {
  getMedusaOrderIdFromExternalReference,
  isShipmentSentWebhookPayload,
  type ShipmentSentWebhookPayload,
} from "../../modules/spreadconnect/types/webhook.js";

export type ShipmentWebhookResult = {
  status: "completed" | "pending" | "ignored";
  reason: string;
  fulfillment_id?: string;
};

type ShipmentOrder = {
  id: string;
  status: string;
  shipping_methods?: Array<{ data?: Record<string, unknown> | null }>;
  fulfillments?: FulfillmentDTO[];
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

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

// Shipment references have no quantities. The order item state confirms completion.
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

const resolveShipmentOrderStep = createStep(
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

type PreparedShipment = {
  result: ShipmentWebhookResult;
  update?: UpdateFulfillmentDTO & { id: string };
  order_id?: string;
  fulfillment_id?: string;
  ship: boolean;
};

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
    const query = container.resolve(ContainerRegistrationKeys.QUERY) as unknown as Query;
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
      // Medusa 2.18 derives shipment quantities from the fulfillment items.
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
