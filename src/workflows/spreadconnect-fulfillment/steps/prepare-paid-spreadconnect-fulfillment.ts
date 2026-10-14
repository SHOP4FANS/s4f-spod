import type {
  FulfillmentItemDTO,
  FulfillmentOrderDTO,
  Logger,
  PaymentCollectionDTO,
  Query,
} from "@medusajs/framework/types";
import { ContainerRegistrationKeys, MathBN } from "@medusajs/framework/utils";
import { createStep, StepResponse } from "@medusajs/framework/workflows-sdk";

import { SPREADCONNECT_MODULE } from "../../../modules/spreadconnect/index.js";
import SpreadconnectService from "../../../modules/spreadconnect/service.js";
import type { SpreadconnectPreferredType } from "../../../providers/spreadconnect-fulfillment/mapper.js";
import type { ReconciliationTarget } from "./resolve-reconciliation-target.js";

export type PreparedSpreadconnectOrderSubmissionReason =
  | "payment_not_found"
  | "payment_collection_not_found"
  | "payment_not_fully_captured"
  | "order_not_found"
  | "order_canceled"
  | "not_spreadconnect"
  | "already_submitted"
  | "already_fulfilled"
  | "no_shippable_items";

export type PreparedSpreadconnectOrderSubmission =
  | {
      eligible: true;
      order_id: string;
      payment_collection_id: string;
      shipping_method_id: string;
      shipping_option_id: string;
      preferred_type: SpreadconnectPreferredType;
      items: Array<{
        id: string;
        quantity: number;
      }>;
      fulfillment_items: Partial<Omit<FulfillmentItemDTO, "fulfillment">>[];
      order: Partial<FulfillmentOrderDTO>;
    }
  | {
      eligible: false;
      reason: PreparedSpreadconnectOrderSubmissionReason;
      order_id?: string;
      payment_collection_id?: string;
    };

export type PreparedFulfillmentReason = PreparedSpreadconnectOrderSubmissionReason;
export type PreparedFulfillment = PreparedSpreadconnectOrderSubmission;

export type ReconciliationPaymentCollection = {
  id: string;
  status: string;
  amount: PaymentCollectionDTO["amount"];
  captured_amount?: PaymentCollectionDTO["captured_amount"];
};

export type ReconciliationShippingOption = {
  id: string;
  provider_id?: string | null;
  shipping_profile_id?: string | null;
};

export type ReconciliationOrder = {
  id: string;
  status?: string | null;
  display_id?: string | number | null;
  email?: string | null;
  currency_code?: string | null;
  shipping_address?: FulfillmentOrderDTO["shipping_address"] | null;
  payment_collections?: Array<{ id?: string | null }> | null;
  items?: Array<{
    id: string;
    title?: string | null;
    variant_title?: string | null;
    variant_sku?: string | null;
    unit_price?: unknown;
    quantity: unknown;
    raw_quantity?: unknown;
    fulfilled_quantity?: unknown;
    raw_fulfilled_quantity?: unknown;
    requires_shipping?: boolean | null;
    detail?: {
      quantity?: unknown;
      raw_quantity?: unknown;
      fulfilled_quantity?: unknown;
      raw_fulfilled_quantity?: unknown;
    } | null;
    variant?: {
      sku?: string | null;
      barcode?: string | null;
      product?: {
        shipping_profile?: {
          id?: string | null;
        } | null;
      } | null;
    } | null;
  }> | null;
  shipping_methods?: Array<{
    id?: string;
    shipping_option_id?: string | null;
    amount?: unknown;
    data?: Record<string, unknown> | null;
  }> | null;
  fulfillments?: Array<{
    id: string;
    provider_id?: string | null;
    canceled_at?: string | Date | null;
    data?: Record<string, unknown> | null;
    items?: Array<{
      line_item_id?: string | null;
      quantity: unknown;
    }> | null;
  }> | null;
};

const toNumber = (value: unknown): number => {
  if (typeof value === "number" && Number.isFinite(value)) {
    return value;
  }

  if (typeof value === "string" && value.trim()) {
    const parsed = Number(value);

    if (Number.isFinite(parsed)) {
      return parsed;
    }
  }

  if (typeof value === "object" && value !== null && "value" in value) {
    return toNumber(value.value);
  }

  return 0;
};

const isSpreadconnectFulfillment = (
  fulfillment: NonNullable<ReconciliationOrder["fulfillments"]>[number],
  providerId: string,
): boolean =>
  providerIdsMatch(fulfillment.provider_id, providerId) ||
  fulfillment.data?.integration === "spreadconnect" ||
  (typeof fulfillment.data?.spreadconnect_order_id === "string" &&
    Boolean(fulfillment.data.spreadconnect_order_id.trim()));

const normalizeFulfillmentProviderId = (providerId: string | null | undefined): string =>
  providerId?.trim().replace(/^fp_/, "") ?? "";

const providerIdsMatch = (
  actualProviderId: string | null | undefined,
  configuredProviderId: string,
): boolean =>
  normalizeFulfillmentProviderId(actualProviderId) ===
  normalizeFulfillmentProviderId(configuredProviderId);

const getOrderItemQuantity = (
  item: NonNullable<ReconciliationOrder["items"]>[number],
): number => {
  const quantity = toNumber(item.raw_quantity ?? item.quantity ?? item.detail?.raw_quantity);

  if (quantity > 0) {
    return quantity;
  }

  return toNumber(item.detail?.quantity);
};

const getOrderItemFulfilledQuantity = (
  item: NonNullable<ReconciliationOrder["items"]>[number],
  fulfilledQuantities: Map<string, number>,
): number => {
  const fulfilledQuantity = toNumber(
    item.detail?.raw_fulfilled_quantity ??
      item.detail?.fulfilled_quantity ??
      item.raw_fulfilled_quantity ??
      item.fulfilled_quantity,
  );

  if (fulfilledQuantity > 0) {
    return fulfilledQuantity;
  }

  return fulfilledQuantities.get(item.id) ?? 0;
};

const toNonEmptyString = (value: unknown): string | undefined => {
  if (typeof value === "string") {
    const normalized = value.trim();

    return normalized || undefined;
  }

  if (typeof value === "number" && Number.isFinite(value)) {
    return String(value);
  }

  return undefined;
};

const getPreferredType = (
  data: Record<string, unknown> | null | undefined,
): SpreadconnectPreferredType | undefined => {
  if (data?.preferred_type === "STANDARD" || data?.preferred_type === "EXPRESS") {
    return data.preferred_type;
  }

  return undefined;
};

export const preparePaidSpreadconnectFulfillmentState = (input: {
  order: ReconciliationOrder | undefined;
  paymentCollection: ReconciliationPaymentCollection | undefined;
  shippingOptions: ReconciliationShippingOption[];
  configuredFulfillmentProviderId: string;
  allowSubmitted?: boolean;
  shippingMethodId?: string;
  target: {
    order_id: string;
    payment_collection_id: string;
  };
}): PreparedFulfillment => {
  const base = {
    order_id: input.target.order_id,
    payment_collection_id: input.target.payment_collection_id,
  };

  if (!input.order) {
    return {
      eligible: false,
      reason: "order_not_found",
      ...base,
    };
  }

  if (input.order.status === "canceled") {
    return { eligible: false, reason: "order_canceled", ...base };
  }

  if (
    !input.paymentCollection ||
    !input.order.payment_collections?.some(
      (collection) => collection.id === input.target.payment_collection_id,
    )
  ) {
    return {
      eligible: false,
      reason: "payment_collection_not_found",
      ...base,
    };
  }

  const capturedAmount = input.paymentCollection.captured_amount ?? 0;

  if (
    input.paymentCollection.status !== "completed" ||
    !MathBN.gte(capturedAmount, input.paymentCollection.amount)
  ) {
    return {
      eligible: false,
      reason: "payment_not_fully_captured",
      ...base,
    };
  }

  const shippingOptions = new Map(input.shippingOptions.map((option) => [option.id, option]));
  const spreadconnectMethod = input.order.shipping_methods?.find((method) => {
    if (input.shippingMethodId && method.id !== input.shippingMethodId) {
      return false;
    }
    const option = method.shipping_option_id
      ? shippingOptions.get(method.shipping_option_id)
      : undefined;

    return (
      providerIdsMatch(option?.provider_id, input.configuredFulfillmentProviderId) &&
      (!method.data?.integration || method.data.integration === "spreadconnect")
    );
  });
  const spreadconnectOption = spreadconnectMethod?.shipping_option_id
    ? shippingOptions.get(spreadconnectMethod.shipping_option_id)
    : undefined;

  if (!spreadconnectMethod?.shipping_option_id || !spreadconnectOption) {
    return {
      eligible: false,
      reason: "not_spreadconnect",
      ...base,
    };
  }

  const preferredType = getPreferredType(spreadconnectMethod.data);

  if (!preferredType) {
    return {
      eligible: false,
      reason: "not_spreadconnect",
      ...base,
    };
  }

  if (
    toNonEmptyString(spreadconnectMethod.data?.spreadconnect_order_id) &&
    !input.allowSubmitted
  ) {
    return {
      eligible: false,
      reason: "already_submitted",
      ...base,
    };
  }

  const relevantItems = (input.order.items ?? []).filter(
    (item) =>
      item.requires_shipping === true &&
      item.variant?.product?.shipping_profile?.id === spreadconnectOption.shipping_profile_id,
  );

  if (!relevantItems.length) {
    return {
      eligible: false,
      reason: "no_shippable_items",
      ...base,
    };
  }

  const relevantItemIds = new Set(relevantItems.map((item) => item.id));
  const activeFulfillments = (input.order.fulfillments ?? []).filter(
    (fulfillment) => !fulfillment.canceled_at,
  );
  const hasExistingSpreadconnectFulfillment = activeFulfillments.some(
    (fulfillment) =>
      isSpreadconnectFulfillment(fulfillment, input.configuredFulfillmentProviderId) &&
      (fulfillment.items ?? []).some(
        (item) => Boolean(item.line_item_id) && relevantItemIds.has(item.line_item_id as string),
      ),
  );

  if (hasExistingSpreadconnectFulfillment) {
    return {
      eligible: false,
      reason: "already_fulfilled",
      ...base,
    };
  }

  const fulfilledQuantities = new Map<string, number>();

  for (const fulfillment of activeFulfillments) {
    for (const item of fulfillment.items ?? []) {
      if (!item.line_item_id) {
        continue;
      }

      fulfilledQuantities.set(
        item.line_item_id,
        (fulfilledQuantities.get(item.line_item_id) ?? 0) + toNumber(item.quantity),
      );
    }
  }

  const items = relevantItems
    .map((item) => ({
      id: item.id,
      quantity: Math.max(
        0,
        getOrderItemQuantity(item) - getOrderItemFulfilledQuantity(item, fulfilledQuantities),
      ),
    }))
    .filter((item) => item.quantity > 0);

  if (!items.length) {
    return {
      eligible: false,
      reason: "already_fulfilled",
      ...base,
    };
  }

  return {
    eligible: true,
    ...base,
    shipping_method_id: spreadconnectMethod.id ?? "",
    shipping_option_id: spreadconnectMethod.shipping_option_id,
    preferred_type: preferredType,
    items,
    fulfillment_items: items.map((item) => ({
      line_item_id: item.id,
      quantity: item.quantity,
    })),
    order: {
      id: input.order.id,
      display_id: input.order.display_id as FulfillmentOrderDTO["display_id"],
      email: input.order.email ?? undefined,
      currency_code: input.order.currency_code ?? undefined,
      shipping_address: input.order.shipping_address ?? undefined,
      items: relevantItems.map((item) => ({
        id: item.id,
        title: item.title ?? undefined,
        variant_title: item.variant_title ?? undefined,
        variant_sku: item.variant_sku ?? item.variant?.sku ?? undefined,
        unit_price: item.unit_price,
      })) as FulfillmentOrderDTO["items"],
      shipping_methods: [
        {
          id: spreadconnectMethod.id,
          shipping_option_id: spreadconnectMethod.shipping_option_id,
          amount: spreadconnectMethod.amount,
          data: spreadconnectMethod.data ?? {},
        },
      ] as FulfillmentOrderDTO["shipping_methods"],
    },
  };
};

export const preparePaidSpreadconnectFulfillmentStep = createStep(
  "prepare-paid-spreadconnect-fulfillment",
  async (
    input: { target: ReconciliationTarget; acquiredLock?: unknown },
    { container },
  ): Promise<StepResponse<PreparedFulfillment>> => {
    const { target } = input;
    if (!target.resolved) {
      return new StepResponse({
        eligible: false,
        reason: target.reason,
      });
    }

    const query = container.resolve(ContainerRegistrationKeys.QUERY) as unknown as Query;
    const logger = container.resolve(ContainerRegistrationKeys.LOGGER) as Logger;
    const spreadconnectService = container.resolve(SPREADCONNECT_MODULE) as SpreadconnectService;
    const configuredFulfillmentProviderId = spreadconnectService.getFulfillmentProviderId();
    const { data: orders } = await query.graph({
      entity: "order",
      fields: [
        "id",
        "display_id",
        "email",
        "currency_code",
        "shipping_address.*",
        "payment_collections.id",
        "items.id",
        "items.title",
        "items.variant_title",
        "items.variant_sku",
        "items.unit_price",
        "items.quantity",
        "items.raw_quantity",
        "items.fulfilled_quantity",
        "items.raw_fulfilled_quantity",
        "items.detail.quantity",
        "items.detail.raw_quantity",
        "items.detail.fulfilled_quantity",
        "items.detail.raw_fulfilled_quantity",
        "items.requires_shipping",
        "items.variant.sku",
        "items.variant.product.shipping_profile.id",
        "shipping_methods.id",
        "shipping_methods.shipping_option_id",
        "shipping_methods.amount",
        "shipping_methods.data",
        "fulfillments.id",
        "fulfillments.provider_id",
        "fulfillments.canceled_at",
        "fulfillments.data",
        "fulfillments.items.line_item_id",
        "fulfillments.items.quantity",
      ],
      filters: { id: target.order_id },
    });
    const order = orders[0] as ReconciliationOrder | undefined;
    const { data: paymentCollections } = await query.graph({
      entity: "payment_collection",
      fields: [
        "id",
        "status",
        "amount",
        "captured_amount",
        "payments.id",
        "payments.captured_amount",
      ],
      filters: { id: target.payment_collection_id },
    });
    const paymentCollection = paymentCollections[0] as ReconciliationPaymentCollection | undefined;
    const shippingOptionIds = (order?.shipping_methods ?? [])
      .map((method) => method.shipping_option_id)
      .filter((id): id is string => Boolean(id));
    const { data: shippingOptions } = shippingOptionIds.length
      ? await query.graph({
          entity: "shipping_option",
          fields: ["id", "provider_id", "shipping_profile_id"],
          filters: { id: shippingOptionIds },
        })
      : { data: [] };
    const prepared = preparePaidSpreadconnectFulfillmentState({
      order,
      paymentCollection,
      shippingOptions: shippingOptions as unknown as ReconciliationShippingOption[],
      configuredFulfillmentProviderId,
      target,
    });

    logger.info(
      JSON.stringify({
        event: "spreadconnect_order_payment_reconciliation",
        order_id: target.order_id,
        payment_collection_id: target.payment_collection_id,
        eligible: prepared.eligible,
        reason: prepared.eligible ? "eligible" : prepared.reason,
      }),
    );

    return new StepResponse(prepared);
  },
);
