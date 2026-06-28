import type {
  AvailableShippingType,
  CreateOrder,
  CreateOrderItem,
  UpdateOrder,
} from "spreadconnect-js-sdk" assert { "resolution-mode": "import" };

import type { SpreadconnectOrderSyncDTO } from "../../spreadconnect-order-sync/types.js";

export type MedusaAddressLike = {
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

export type MedusaLineItemLike = {
  id: string;
  title?: string | null;
  quantity: number;
  requires_shipping?: boolean | null;
  variant_id?: string | null;
  variant_sku?: string | null;
  unit_price?: number | string | { value?: string | number } | null;
  metadata?: Record<string, unknown> | null;
  variant?: {
    id?: string;
    sku?: string | null;
    metadata?: Record<string, unknown> | null;
    product?: {
      metadata?: Record<string, unknown> | null;
      shipping_profile?: {
        id?: string;
        name?: string | null;
      } | null;
    } | null;
  } | null;
};

export type MedusaCartLike = {
  id: string;
  email?: string | null;
  currency_code: string;
  shipping_address?: MedusaAddressLike | null;
  items?: MedusaLineItemLike[] | null;
};

export type MedusaOrderLike = {
  id: string;
  display_id?: number | string | null;
  email?: string | null;
  currency_code: string;
  shipping_address?: MedusaAddressLike | null;
  items?: {
    id: string;
    quantity: number | string | { value?: string | number };
    unit_price?: number | string | { value?: string | number } | null;
    item?: MedusaLineItemLike | null;
  }[] | null;
  shipping_methods?: {
    shipping_method?: {
      data?: Record<string, unknown> | null;
    } | null;
    data?: Record<string, unknown> | null;
  }[] | null;
};

export type SpreadconnectOrderLineItem = {
  id: string;
  sku: string;
  quantity: number | string | { value?: string | number };
  unit_price?: number | string | { value?: string | number } | null;
};

export type SpreadconnectOrderSource = {
  id: string;
  email?: string | null;
  currency_code: string;
  shipping_address?: MedusaAddressLike | null;
  items?: SpreadconnectOrderLineItem[] | null;
};

export type StoreSpreadconnectShippingType = {
  id: string;
  company: string | null;
  name: string | null;
  description: string | null;
  amount: number;
  currency: string | null;
  tax_rate: number | null;
  tax_amount: number | null;
};

type ShippingMethodDataInput = {
  sync: SpreadconnectOrderSyncDTO;
  shippingType: StoreSpreadconnectShippingType;
  cartFingerprint: string;
};

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const toNumber = (value: unknown): number => {
  if (typeof value === "number" && Number.isFinite(value)) {
    return value;
  }

  if (typeof value === "string") {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : 0;
  }

  if (isObject(value) && "value" in value) {
    return toNumber(value.value);
  }

  return 0;
};

const mapAddress = (address?: MedusaAddressLike | null) => ({
  company: address?.company ?? undefined,
  firstName: address?.first_name ?? undefined,
  lastName: address?.last_name || address?.company || "-",
  street: address?.address_1 || "",
  streetAnnex: address?.address_2 ?? undefined,
  city: address?.city || "",
  country: (address?.country_code || "").toUpperCase(),
  state: address?.province ?? undefined,
  zipCode: address?.postal_code || "",
});

const mapLineItem = (
  item: SpreadconnectOrderLineItem,
  currencyCode: string,
): CreateOrderItem => ({
  sku: item.sku,
  quantity: Math.max(1, toNumber(item.quantity)),
  externalOrderItemReference: item.id,
  customerPrice: {
    amount: toNumber(item.unit_price),
    currency: currencyCode.toUpperCase(),
  },
});

const mapCommonOrderPayload = (
  source: SpreadconnectOrderSource,
  externalOrderReference: string,
  externalOrderName?: string | null,
): CreateOrder => {
  const currency = source.currency_code.toUpperCase();
  const orderItems = (source.items ?? []).map((item) =>
    mapLineItem(item, currency),
  );

  return {
    orderItems,
    shipping: {
      address: mapAddress(source.shipping_address),
      customerPrice: {
        amount: 0,
        currency,
      },
    },
    phone: source.shipping_address?.phone || "",
    email: source.email || "",
    externalOrderReference,
    externalOrderName: externalOrderName ?? undefined,
    state: "NEW",
    origin: "medusa",
  };
};

export class SpreadconnectOrderMapper {
  static mapMedusaCartToSpreadconnectCreateOrderPayload(
    cart: SpreadconnectOrderSource,
    externalOrderReference: string,
    externalOrderName?: string | null,
  ): CreateOrder {
    return mapCommonOrderPayload(cart, externalOrderReference, externalOrderName);
  }

  static mapMedusaCartToSpreadconnectUpdateOrderPayload(
    cart: SpreadconnectOrderSource,
    existingSync: SpreadconnectOrderSyncDTO,
  ): UpdateOrder {
    return mapCommonOrderPayload(
      cart,
      existingSync.external_order_reference,
      existingSync.external_order_name,
    );
  }

  static mapMedusaOrderToFinalSpreadconnectUpdatePayload(
    order: SpreadconnectOrderSource,
    externalOrderName: string,
    existingSync: SpreadconnectOrderSyncDTO,
  ): UpdateOrder {
    return mapCommonOrderPayload(
      order,
      existingSync.external_order_reference,
      existingSync.external_order_name ?? externalOrderName,
    );
  }

  static mapSpreadconnectShippingTypesToStoreResponse(
    shippingTypes: AvailableShippingType[],
  ): StoreSpreadconnectShippingType[] {
    return shippingTypes
      .filter((shippingType) => Boolean(shippingType.id))
      .map((shippingType) => ({
        id: shippingType.id as string,
        company: shippingType.company ?? null,
        name: shippingType.name ?? null,
        description: shippingType.description ?? null,
        amount: toNumber(shippingType.price?.amount),
        currency: shippingType.price?.currency ?? null,
        tax_rate:
          typeof shippingType.price?.taxRate === "number"
            ? shippingType.price.taxRate
            : null,
        tax_amount:
          typeof shippingType.price?.taxAmount === "number"
            ? shippingType.price.taxAmount
            : null,
      }));
  }

  static mapSelectedShippingTypeToShippingMethodData(
    input: ShippingMethodDataInput,
  ): Record<string, unknown> {
    return {
      provider: "spreadconnect",
      spreadconnect_order_sync_id: input.sync.id,
      spreadconnect_order_id: input.sync.spreadconnect_order_id,
      spreadconnect_shipping_type_id: input.shippingType.id,
      cart_fingerprint: input.cartFingerprint,
      quoted_amount: input.shippingType.amount,
      quoted_currency: input.shippingType.currency,
      shipping_type_snapshot: input.shippingType,
    };
  }
}
