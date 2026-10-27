import type {
  CalculateShippingOptionPriceDTO,
  CreateFulfillmentResult,
  FulfillmentItemDTO,
  FulfillmentOrderDTO,
} from "@medusajs/framework/types";
import type {
  AvailableShippingType,
  CreateOrder,
  CreateOrderItem,
  Order,
  Price,
  ShippingType,
} from "spreadconnect-js-sdk" with { "resolution-mode": "import" };

import { SpreadconnectValidationError } from "../../lib/spreadconnect-errors.js";

export type SpreadconnectPreferredType = "STANDARD" | "EXPRESS";

export type SpreadconnectRateData = {
  email: string;
  currency_code: string;
};

export type SpreadconnectShippingMethodData = {
  integration: "spreadconnect";
  preferred_type: SpreadconnectPreferredType;
  email: string;
  currency_code: string;
};

export type NormalizedSpreadconnectShippingType = {
  id: string;
  company: string | null;
  name: string | null;
  description: string | null;
};

export type NormalizedSpreadconnectPrice = {
  amount: number;
  currency: string;
  tax_rate: number | null;
  tax_amount: number | null;
};

type MedusaAddressLike = {
  company?: string | null;
  first_name?: string | null;
  last_name?: string | null;
  address_1?: string | null;
  address_2?: string | null;
  city?: string | null;
  country_code?: string | null;
  province?: string | null;
  postal_code?: string | null;
  phone?: string | null;
};

type MedusaLineItemLike = {
  id: string;
  quantity: unknown;
  unit_price?: unknown;
  variant_sku?: string | null;
  sku?: string | null;
  variant?: {
    sku?: string | null;
  } | null;
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

export const toFiniteNumber = (value: unknown, field: string): number => {
  if (typeof value === "number" && Number.isFinite(value)) {
    return value;
  }

  if (typeof value === "string" && value.trim()) {
    const parsed = Number(value);

    if (Number.isFinite(parsed)) {
      return parsed;
    }
  }

  if (isRecord(value) && "value" in value) {
    return toFiniteNumber(value.value, field);
  }

  throw new SpreadconnectValidationError(`Spreadconnect ${field} must be a finite number.`);
};

export const validatePreferredType = (value: unknown): SpreadconnectPreferredType => {
  if (value === "STANDARD" || value === "EXPRESS") {
    return value;
  }

  throw new SpreadconnectValidationError(
    "Spreadconnect preferred type must be STANDARD or EXPRESS.",
  );
};

export const validateRateData = (
  data: Record<string, unknown> | null | undefined,
  context?: unknown,
): SpreadconnectRateData => {
  const contextData = isRecord(context) ? context : {};
  const cart = isRecord(contextData.cart) ? contextData.cart : {};
  const emailValue = data?.email ?? cart.email ?? contextData.email;
  const currencyValue = data?.currency_code ?? cart.currency_code ?? contextData.currency_code;
  const email = typeof emailValue === "string" ? emailValue.trim() : "";
  const currency =
    typeof currencyValue === "string" ? currencyValue.trim().toUpperCase() : "";

  if (!email || !email.includes("@")) {
    throw new SpreadconnectValidationError("A valid email is required for Spreadconnect shipping.");
  }

  if (!/^[A-Z]{3}$/.test(currency)) {
    throw new SpreadconnectValidationError(
      "A valid three-letter currency code is required for Spreadconnect shipping.",
    );
  }

  return {
    email,
    currency_code: currency,
  };
};

const validateAddress = (address: MedusaAddressLike | null | undefined) => {
  if (!address) {
    throw new SpreadconnectValidationError("A shipping address is required for Spreadconnect.");
  }

  const lastName = address.last_name?.trim() || address.company?.trim() || "";
  const street = address.address_1?.trim() || "";
  const city = address.city?.trim() || "";
  const country = address.country_code?.trim().toUpperCase() || "";
  const zipCode = address.postal_code?.trim() || "";
  const phone = address.phone?.trim() || "";

  if (!lastName || !street || !city || !/^[A-Z]{2}$/.test(country) || !zipCode) {
    throw new SpreadconnectValidationError("Spreadconnect requires a complete shipping address.");
  }

  if (!phone) {
    throw new SpreadconnectValidationError(
      "A phone number is required for Spreadconnect shipping.",
    );
  }

  return {
    company: address.company?.trim() || undefined,
    firstName: address.first_name?.trim() || undefined,
    lastName,
    street,
    streetAnnex: address.address_2?.trim() || undefined,
    city,
    country,
    state: address.province?.trim() || undefined,
    zipCode,
    phone,
  };
};

const validateQuantity = (value: unknown, itemId: string): number => {
  const quantity = toFiniteNumber(value, `quantity for item ${itemId}`);

  if (!Number.isInteger(quantity) || quantity <= 0) {
    throw new SpreadconnectValidationError(
      `Spreadconnect quantity for item ${itemId} must be a positive integer.`,
    );
  }

  return quantity;
};

const resolveSku = (item: MedusaLineItemLike): string => {
  const sku = item.sku?.trim() || item.variant_sku?.trim() || item.variant?.sku?.trim() || "";

  if (!sku) {
    throw new SpreadconnectValidationError(`Line item ${item.id} is missing a SKU.`);
  }

  return sku;
};

const mapLineItem = (item: MedusaLineItemLike, currency: string): CreateOrderItem => ({
  sku: resolveSku(item),
  quantity: validateQuantity(item.quantity, item.id),
  externalOrderItemReference: item.id,
  customerPrice: {
    amount: toFiniteNumber(item.unit_price, `unit price for item ${item.id}`),
    currency,
  },
});

const mapOrderPayload = (input: {
  externalOrderReference: string;
  externalOrderName?: string;
  email: string;
  currency: string;
  address: MedusaAddressLike | null | undefined;
  items: MedusaLineItemLike[];
  preferredType: SpreadconnectPreferredType;
  shippingCustomerPrice: number;
  state: "NEW" | "CONFIRMED";
}): CreateOrder => {
  const address = validateAddress(input.address);

  if (!input.items.length) {
    throw new SpreadconnectValidationError(
      "At least one shippable item is required for Spreadconnect.",
    );
  }

  return {
    orderItems: input.items.map((item) => mapLineItem(item, input.currency)),
    shipping: {
      address: {
        company: address.company,
        firstName: address.firstName,
        lastName: address.lastName,
        street: address.street,
        streetAnnex: address.streetAnnex,
        city: address.city,
        country: address.country,
        state: address.state,
        zipCode: address.zipCode,
      },
      preferredType: input.preferredType,
      customerPrice: {
        amount: input.shippingCustomerPrice,
        currency: input.currency,
      },
    },
    phone: address.phone,
    email: input.email,
    externalOrderReference: input.externalOrderReference,
    externalOrderName: input.externalOrderName,
    state: input.state,
    origin: "medusa",
  };
};

export const mapCartContextToQuoteOrder = (input: {
  context: CalculateShippingOptionPriceDTO["context"];
  rateData: SpreadconnectRateData;
  preferredType: SpreadconnectPreferredType;
  externalOrderReference: string;
}): CreateOrder => {
  const items = Array.isArray(input.context.items)
    ? (input.context.items as unknown as MedusaLineItemLike[])
    : [];

  return mapOrderPayload({
    externalOrderReference: input.externalOrderReference,
    externalOrderName: `Medusa shipping quote ${input.context.id}`,
    email: input.rateData.email,
    currency: input.rateData.currency_code,
    address: input.context.shipping_address as MedusaAddressLike,
    items,
    preferredType: input.preferredType,
    shippingCustomerPrice: 0,
    state: "NEW",
  });
};

export const mapOrderAndFulfillmentItemsToConfirmedOrder = (input: {
  order: Partial<FulfillmentOrderDTO>;
  items: Partial<Omit<FulfillmentItemDTO, "fulfillment">>[];
  preferredType: SpreadconnectPreferredType;
}): CreateOrder => {
  const orderId = input.order.id?.trim();
  const shippingMethod = (input.order.shipping_methods ?? []).find(
    (method) => method.data?.integration === "spreadconnect",
  );
  const shippingMethodData = isRecord(shippingMethod?.data) ? shippingMethod.data : {};
  const emailValue = input.order.email ?? shippingMethodData.email;
  const currencyValue = input.order.currency_code ?? shippingMethodData.currency_code;
  const email = typeof emailValue === "string" ? emailValue.trim() : "";
  const currency = typeof currencyValue === "string" ? currencyValue.trim().toUpperCase() : "";

  if (!orderId) {
    throw new SpreadconnectValidationError(
      "A Medusa order ID is required for Spreadconnect fulfillment.",
    );
  }

  if (!email || !email.includes("@")) {
    throw new SpreadconnectValidationError(
      "A valid order email is required for Spreadconnect fulfillment.",
    );
  }

  if (!currency || !/^[A-Z]{3}$/.test(currency)) {
    throw new SpreadconnectValidationError(
      "A valid order currency is required for Spreadconnect fulfillment.",
    );
  }

  const orderItems = new Map((input.order.items ?? []).map((item) => [item.id, item]));
  const items: MedusaLineItemLike[] = input.items.map((item, index) => {
    const lineItemId = item.line_item_id?.trim();
    const orderItem = lineItemId ? orderItems.get(lineItemId) : undefined;

    if (!lineItemId || !orderItem) {
      throw new SpreadconnectValidationError(
        `Fulfillment item ${item.id ?? index} is not linked to an order line item.`,
      );
    }

    return {
      id: lineItemId,
      quantity: item.quantity,
      sku: item.sku,
      variant_sku: orderItem.variant_sku,
      unit_price: orderItem.unit_price,
    };
  });
  const shippingCustomerPrice = shippingMethod
    ? toFiniteNumber(shippingMethod.amount, "shipping method amount")
    : 0;

  return mapOrderPayload({
    externalOrderReference: `medusa:${orderId}`,
    externalOrderName: input.order.display_id
      ? `Medusa order ${input.order.display_id}`
      : `Medusa order ${orderId}`,
    email,
    currency,
    address: input.order.shipping_address as MedusaAddressLike,
    items,
    preferredType: input.preferredType,
    shippingCustomerPrice,
    state: "CONFIRMED",
  });
};

export const normalizeShippingType = (
  shippingType: ShippingType | undefined,
): NormalizedSpreadconnectShippingType => {
  const id = shippingType?.id?.trim();

  if (!id) {
    throw new SpreadconnectValidationError(
      "Spreadconnect did not return a confirmed shipping type.",
    );
  }

  return {
    id,
    company: shippingType?.company?.trim() || null,
    name: shippingType?.name?.trim() || null,
    description: shippingType?.description?.trim() || null,
  };
};

export const normalizeShippingPrice = (
  price: Price | undefined,
  expectedCurrency: string,
): NormalizedSpreadconnectPrice => {
  const currency = price?.currency?.trim().toUpperCase() || "";

  if (currency !== expectedCurrency.toUpperCase()) {
    throw new SpreadconnectValidationError(
      `Spreadconnect shipping currency ${currency || "<missing>"} does not match ${expectedCurrency.toUpperCase()}.`,
    );
  }

  return {
    amount: toFiniteNumber(price?.amount, "shipping price"),
    currency,
    tax_rate:
      typeof price?.taxRate === "number" && Number.isFinite(price.taxRate) ? price.taxRate : null,
    tax_amount:
      typeof price?.taxAmount === "number" && Number.isFinite(price.taxAmount)
        ? price.taxAmount
        : null,
  };
};

export const mapQuoteOrderResponse = (
  order: Order,
  expectedCurrency: string,
): {
  orderId: string;
  shippingType: NormalizedSpreadconnectShippingType;
  shippingPrice: NormalizedSpreadconnectPrice;
} => {
  const orderId =
    typeof order.id === "number" || typeof order.id === "string" ? String(order.id) : "";

  if (!orderId) {
    throw new SpreadconnectValidationError(
      "Spreadconnect did not return an order ID for the shipping quote.",
    );
  }

  return {
    orderId,
    shippingType: normalizeShippingType(order.shipping?.type),
    shippingPrice: normalizeShippingPrice(order.shipping?.price, expectedCurrency),
  };
};

export const mapConfirmedOrderResponse = (order: Order, expectedCurrency: string) => {
  const mapped = mapQuoteOrderResponse(order, expectedCurrency);

  if (order.state !== "CONFIRMED") {
    throw new SpreadconnectValidationError("Spreadconnect did not confirm the fulfillment order.");
  }

  return {
    ...mapped,
    orderReference: typeof order.orderReference === "number" ? String(order.orderReference) : null,
    externalOrderReference: order.externalOrderReference?.trim() || null,
  };
};

const optionalString = (value: unknown): string | null => {
  if (typeof value === "string") {
    return value.trim() || null;
  }

  if (typeof value === "number" && Number.isFinite(value)) {
    return String(value);
  }

  return null;
};

export const mapPreSubmittedOrderToFulfillmentData = (input: {
  data: Record<string, unknown>;
  order: Partial<FulfillmentOrderDTO> | undefined;
  preferredType: SpreadconnectPreferredType;
}): CreateFulfillmentResult["data"] => {
  const medusaOrderId = input.order?.id?.trim();
  const spreadconnectOrderId = optionalString(input.data.spreadconnect_order_id);

  if (!medusaOrderId) {
    throw new SpreadconnectValidationError(
      "Medusa order ID is missing from the fulfillment context.",
    );
  }

  if (!spreadconnectOrderId) {
    throw new SpreadconnectValidationError(
      "Spreadconnect order must be submitted before fulfillment.",
    );
  }

  return {
    integration: "spreadconnect",
    medusa_order_id: medusaOrderId,
    spreadconnect_order_id: spreadconnectOrderId,
    spreadconnect_order_reference: optionalString(input.data.spreadconnect_order_reference),
    external_order_reference:
      optionalString(input.data.external_order_reference) ?? `medusa:${medusaOrderId}`,
    preferred_type: input.preferredType,
    shipping_type: isRecord(input.data.shipping_type) ? input.data.shipping_type : undefined,
    shipping_price: isRecord(input.data.shipping_price) ? input.data.shipping_price : undefined,
    spreadconnect_status: "processed",
  };
};
