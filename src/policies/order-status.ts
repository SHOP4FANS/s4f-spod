import {
  getMedusaOrderIdFromSpreadconnectExternalReference,
  getSpreadconnectWebhookExternalOrderReference,
  getSpreadconnectWebhookOrderId,
  isOrderProcessedWebhookPayload,
  type OrderNeedsActionWebhookPayload,
  type OrderProcessedWebhookPayload,
} from "../types/webhook";
import { type ReconciliationOrder } from "../workflows/fulfillment/steps/prepare-paid-spreadconnect-fulfillment";

export type HandleOrderStatusWebhookInput = {
  payload: unknown;
};

export type HandleOrderStatusWebhookOutput = {
  status: "ignored" | "logged";
  eventType?: string;
  priority?: "info" | "warn";
};

export type SpreadconnectOrderProcessedLockTarget =
  | {
      action: "ignored";
      reason: "invalid_payload" | "missing_medusa_reference";
      spreadconnect_order_id?: string;
      external_order_reference?: string | null;
    }
  | {
      action: "lock";
      order_id: string;
      spreadconnect_order_id: string;
      spreadconnect_order_reference: string | null;
      external_order_reference: string;
    };

export type SpreadconnectOrderProcessedTarget =
  | {
      action: "ignored";
      reason:
        | "invalid_payload"
        | "missing_medusa_reference"
        | "order_not_found"
        | "order_canceled"
        | "not_spreadconnect"
        | "spreadconnect_order_mismatch";
      spreadconnect_order_id?: string;
      external_order_reference?: string | null;
    }
  | {
      action: "already_fulfilled";
      order_id: string;
      fulfillment_id: string;
      spreadconnect_order_id: string;
      external_order_reference: string;
    }
  | {
      action: "fulfill";
      order_id: string;
      shipping_method_id: string;
      spreadconnect_order_id: string;
      spreadconnect_order_reference: string | null;
      external_order_reference: string;
    };

export const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

export const toNonEmptyString = (value: unknown): string | undefined => {
  if (typeof value === "string") {
    const normalized = value.trim();

    return normalized || undefined;
  }

  if (typeof value === "number" && Number.isFinite(value)) {
    return String(value);
  }

  return undefined;
};

export const orderStatusLogPayload = (
  payload: OrderProcessedWebhookPayload | OrderNeedsActionWebhookPayload,
) => ({
  spreadconnect_order_id: getSpreadconnectWebhookOrderId(payload),
  spreadconnect_order_reference:
    toNonEmptyString(payload.data.order?.orderReference ?? payload.data.orderReference) ?? null,
  external_order_reference: getSpreadconnectWebhookExternalOrderReference(payload),
  state: payload.data.order?.state ?? payload.data.state,
});

export const getSpreadconnectOrderIdFromData = (
  data: Record<string, unknown> | null | undefined,
): string | undefined =>
  isRecord(data) ? toNonEmptyString(data.spreadconnect_order_id) : undefined;

export const isMatchingSpreadconnectFulfillment = (
  fulfillment: NonNullable<ReconciliationOrder["fulfillments"]>[number],
  spreadconnectOrderId: string,
): boolean => {
  if (fulfillment.canceled_at) {
    return false;
  }

  const data = isRecord(fulfillment.data) ? fulfillment.data : {};
  const fulfillmentOrderId = toNonEmptyString(data.spreadconnect_order_id);
  const isSpreadconnect = data.integration === "spreadconnect" || Boolean(fulfillmentOrderId);

  return isSpreadconnect && fulfillmentOrderId === spreadconnectOrderId;
};

export const resolveSpreadconnectShippingMethod = (
  order: ReconciliationOrder,
  spreadconnectOrderId: string,
) => {
  const spreadconnectMethods = (order.shipping_methods ?? []).filter((method) => {
    const data = isRecord(method.data) ? method.data : {};

    return data.integration === "spreadconnect" || Boolean(data.spreadconnect_order_id);
  });
  const matchingStoredMethod = spreadconnectMethods.find(
    (method) => getSpreadconnectOrderIdFromData(method.data) === spreadconnectOrderId,
  );

  if (matchingStoredMethod) {
    return matchingStoredMethod;
  }

  if (spreadconnectMethods.some((method) => getSpreadconnectOrderIdFromData(method.data))) {
    return undefined;
  }

  return spreadconnectMethods[0];
};

export const resolveSpreadconnectOrderProcessedLockState = (input: {
  payload: unknown;
}): SpreadconnectOrderProcessedLockTarget => {
  if (!isOrderProcessedWebhookPayload(input.payload)) {
    return {
      action: "ignored",
      reason: "invalid_payload",
    };
  }

  const spreadconnectOrderId = getSpreadconnectWebhookOrderId(input.payload);
  const externalOrderReference =
    getSpreadconnectWebhookExternalOrderReference(input.payload) || null;
  const medusaOrderId = getMedusaOrderIdFromSpreadconnectExternalReference(input.payload);

  if (!medusaOrderId || !externalOrderReference) {
    return {
      action: "ignored",
      reason: "missing_medusa_reference",
      spreadconnect_order_id: spreadconnectOrderId,
      external_order_reference: externalOrderReference,
    };
  }

  return {
    action: "lock",
    order_id: medusaOrderId,
    spreadconnect_order_id: spreadconnectOrderId,
    spreadconnect_order_reference:
      toNonEmptyString(
        input.payload.data.order?.orderReference ?? input.payload.data.orderReference,
      ) ?? null,
    external_order_reference: externalOrderReference,
  };
};

export const resolveSpreadconnectOrderProcessedTargetState = (input: {
  payload: unknown;
  order?: ReconciliationOrder;
}): SpreadconnectOrderProcessedTarget => {
  if (!isOrderProcessedWebhookPayload(input.payload)) {
    return {
      action: "ignored",
      reason: "invalid_payload",
    };
  }

  const spreadconnectOrderId = getSpreadconnectWebhookOrderId(input.payload);
  const externalOrderReference =
    getSpreadconnectWebhookExternalOrderReference(input.payload) || null;
  const medusaOrderId = getMedusaOrderIdFromSpreadconnectExternalReference(input.payload);

  if (!medusaOrderId || !externalOrderReference) {
    return {
      action: "ignored",
      reason: "missing_medusa_reference",
      spreadconnect_order_id: spreadconnectOrderId,
      external_order_reference: externalOrderReference,
    };
  }

  if (!input.order) {
    return {
      action: "ignored",
      reason: "order_not_found",
      spreadconnect_order_id: spreadconnectOrderId,
      external_order_reference: externalOrderReference,
    };
  }

  if (input.order.status === "canceled") {
    return {
      action: "ignored",
      reason: "order_canceled",
      spreadconnect_order_id: spreadconnectOrderId,
      external_order_reference: externalOrderReference,
    };
  }

  const fulfillment = input.order.fulfillments?.find((fulfillment) =>
    isMatchingSpreadconnectFulfillment(fulfillment, spreadconnectOrderId),
  );

  if (fulfillment) {
    return {
      action: "already_fulfilled",
      order_id: input.order.id,
      fulfillment_id: fulfillment.id,
      spreadconnect_order_id: spreadconnectOrderId,
      external_order_reference: externalOrderReference,
    };
  }

  const shippingMethod = resolveSpreadconnectShippingMethod(input.order, spreadconnectOrderId);

  if (!shippingMethod?.id) {
    const hasSubmittedSpreadconnectMethod = (input.order.shipping_methods ?? []).some((method) =>
      getSpreadconnectOrderIdFromData(method.data),
    );

    return {
      action: "ignored",
      reason: hasSubmittedSpreadconnectMethod
        ? "spreadconnect_order_mismatch"
        : "not_spreadconnect",
      spreadconnect_order_id: spreadconnectOrderId,
      external_order_reference: externalOrderReference,
    };
  }

  return {
    action: "fulfill",
    order_id: input.order.id,
    shipping_method_id: shippingMethod.id,
    spreadconnect_order_id: spreadconnectOrderId,
    spreadconnect_order_reference:
      toNonEmptyString(
        input.payload.data.order?.orderReference ?? input.payload.data.orderReference,
      ) ?? null,
    external_order_reference: externalOrderReference,
  };
};
