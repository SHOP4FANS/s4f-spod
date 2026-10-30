import {
  getMedusaOrderIdFromSpreadconnectExternalReference,
  getSpreadconnectWebhookExternalOrderReference,
  getSpreadconnectWebhookOrderId,
  isOrderCancelledWebhookPayload,
  type OrderCancelledWebhookPayload,
} from "../types/webhook";

export type HandleOrderCancelledWebhookInput = {
  payload: unknown;
};

export type SpreadconnectWebhookFulfillmentRecord = {
  id: string;
  provider_id?: string | null;
  canceled_at?: string | Date | null;
  shipped_at?: string | Date | null;
  items?: SpreadconnectWebhookFulfillmentItemRecord[] | null;
  data?: Record<string, unknown> | null;
};

export type SpreadconnectWebhookFulfillmentItemRecord = {
  id?: string;
  quantity: unknown;
  line_item_id?: string | null;
  inventory_item_id?: string | null;
};

export type SpreadconnectWebhookOrderItemRecord = {
  id: string;
  variant?: {
    manage_inventory?: boolean | null;
    inventory_items?:
      | {
          inventory?: { id?: string | null } | string | null;
          required_quantity?: unknown;
        }[]
      | null;
  } | null;
};

export type SpreadconnectWebhookOrderRecord = {
  id: string;
  status?: string | null;
  items?: SpreadconnectWebhookOrderItemRecord[] | null;
  fulfillments?: SpreadconnectWebhookFulfillmentRecord[] | null;
  shipping_methods?: Array<{ data?: Record<string, unknown> | null }> | null;
};

export type SpreadconnectOrderCancellationLockTarget =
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
      external_order_reference: string;
    };

export type SpreadconnectOrderCancellationTarget =
  | {
      action: "ignored";
      reason:
        | "invalid_payload"
        | "missing_medusa_reference"
        | "order_not_found"
        | "spreadconnect_order_mismatch";
      spreadconnect_order_id?: string;
      external_order_reference?: string | null;
    }
  | {
      action: "already_canceled";
      order_id: string;
      spreadconnect_order_id: string;
      external_order_reference: string;
    }
  | {
      action: "cancel";
      order_id: string;
      spreadconnect_order_id: string;
      external_order_reference: string;
      fulfillment_id?: string;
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

export const isMatchingSpreadconnectFulfillment = (
  fulfillment: SpreadconnectWebhookFulfillmentRecord,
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

export const resolveSpreadconnectOrderCancellationLockState = (input: {
  payload: unknown;
}): SpreadconnectOrderCancellationLockTarget => {
  if (!isOrderCancelledWebhookPayload(input.payload)) {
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
    external_order_reference: externalOrderReference,
  };
};

export const resolveSpreadconnectOrderCancellationTargetState = (input: {
  payload: OrderCancelledWebhookPayload;
  order?: SpreadconnectWebhookOrderRecord;
}): SpreadconnectOrderCancellationTarget => {
  const spreadconnectOrderId = getSpreadconnectWebhookOrderId(input.payload);
  const externalOrderReference =
    getSpreadconnectWebhookExternalOrderReference(input.payload) || null;
  const medusaOrderId = getMedusaOrderIdFromSpreadconnectExternalReference(input.payload);

  if (!medusaOrderId) {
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
      action: "already_canceled",
      order_id: input.order.id,
      spreadconnect_order_id: spreadconnectOrderId,
      external_order_reference: externalOrderReference ?? `medusa:${input.order.id}`,
    };
  }

  const fulfillment = input.order.fulfillments?.find((fulfillment) =>
    isMatchingSpreadconnectFulfillment(fulfillment, spreadconnectOrderId),
  );

  const hasStoredMatch =
    (input.order.shipping_methods ?? []).some(
      (method) => toNonEmptyString(method.data?.spreadconnect_order_id) === spreadconnectOrderId,
    ) ||
    (input.order.fulfillments ?? []).some(
      (entry) =>
        entry.data?.integration === "spreadconnect" &&
        toNonEmptyString(entry.data.spreadconnect_order_id) === spreadconnectOrderId,
    );
  const hasUncertainMatch = (input.order.shipping_methods ?? []).some(
    (method) =>
      method.data?.integration === "spreadconnect" &&
      !method.data.spreadconnect_order_id &&
      method.data.external_order_reference === externalOrderReference &&
      ["submitting", "submission_unknown"].includes(String(method.data.spreadconnect_status)),
  );
  if (!hasStoredMatch && !hasUncertainMatch) {
    return {
      action: "ignored",
      reason: "spreadconnect_order_mismatch",
      spreadconnect_order_id: spreadconnectOrderId,
      external_order_reference: externalOrderReference,
    };
  }

  return {
    action: "cancel",
    order_id: input.order.id,
    spreadconnect_order_id: spreadconnectOrderId,
    external_order_reference: externalOrderReference ?? `medusa:${input.order.id}`,
    fulfillment_id: fulfillment?.id,
  };
};

export const getErrorMessage = (error: unknown): string =>
  error instanceof Error
    ? error.message
    : isRecord(error) && typeof error.message === "string"
      ? error.message
      : "";

export const isActiveOrderChangeError = (error: unknown): boolean =>
  getErrorMessage(error).includes("already has an existing active order change");

export const isOrderAlreadyCanceledError = (error: unknown): boolean =>
  getErrorMessage(error).includes("has been canceled");
