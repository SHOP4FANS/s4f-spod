import { MedusaService } from "@medusajs/framework/utils";
import type { Logger, Query } from "@medusajs/framework/types";
import { createHash } from "node:crypto";

import SpreadconnectService from "../spreadconnect/service.js";
import SpreadconnectOrderSyncModuleService from "../spreadconnect-order-sync/service.js";
import type { SpreadconnectOrderSyncDTO } from "../spreadconnect-order-sync/types.js";
import {
  type MedusaCartLike,
  type MedusaLineItemLike,
  type MedusaOrderLike,
  type SpreadconnectOrderLineItem,
  SpreadconnectOrderMapper,
  type SpreadconnectOrderSource,
  type StoreSpreadconnectShippingType,
} from "./mappers/spreadconnect-order-mapper.js";
import {
  normalizeSpreadconnectCheckoutError,
  SpreadconnectCheckoutError,
} from "./types/errors.js";

export type SpreadconnectCheckoutOptions = {
  shippingOptionId?: string;
  staleDraftThresholdHours?: number;
};

type InjectedDependencies = {
  logger: Logger;
};

export type SpreadconnectCheckoutRuntime = {
  spreadconnectService: SpreadconnectService;
  syncService: SpreadconnectOrderSyncModuleService;
};

type ShippingTypesResponse = {
  cart_id: string;
  spreadconnect_order_id: string | null;
  fingerprint: string;
  shipping_types: StoreSpreadconnectShippingType[];
};

type SelectedShippingTypeResponse = {
  shipping_option_id: string;
  spreadconnect_order_sync_id: string;
  spreadconnect_order_id: string | null;
  spreadconnect_shipping_type_id: string;
  quoted_amount: number;
  quoted_currency: string | null;
  cart_fingerprint: string;
  shipping_type_snapshot: StoreSpreadconnectShippingType;
  shipping_method_data: Record<string, unknown>;
};

type MedusaShippingOptionLike = {
  id: string;
  name?: string | null;
  price_type?: string | null;
  shipping_profile_id?: string | null;
};

const DEFAULT_SHIPPING_OPTION_ID = "so_spreadconnect_calculated";
const DEFAULT_STALE_DRAFT_HOURS = 24;
const CONFIRMABLE_SYNC_STATES = new Set([
  "shipping_selected",
  "payment_completed",
  "needs_action",
]);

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

const normalizeString = (value: unknown): string =>
  typeof value === "string" ? value.trim() : "";

const stableJson = (value: unknown): string => {
  if (Array.isArray(value)) {
    return `[${value.map((item) => stableJson(item)).join(",")}]`;
  }

  if (isObject(value)) {
    return `{${Object.keys(value)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${stableJson(value[key])}`)
      .join(",")}}`;
  }

  return JSON.stringify(value);
};

const isCompleteAddress = (address?: MedusaCartLike["shipping_address"]) =>
  Boolean(
    address?.address_1 &&
      address.city &&
      address.country_code &&
      address.postal_code &&
      (address.last_name || address.company),
  );

class SpreadconnectCheckoutService extends MedusaService({}) {
  protected logger_: Logger;
  protected options_: SpreadconnectCheckoutOptions;

  constructor(deps: InjectedDependencies, options: SpreadconnectCheckoutOptions = {}) {
    super(...arguments);
    this.logger_ = deps.logger;
    this.options_ = options;
  }

  private variantSpreadconnectMetadata(
    item: MedusaLineItemLike,
  ): Record<string, unknown> | null {
    const candidates = [
      item.variant?.metadata,
      item.metadata,
    ].filter(Boolean) as Record<string, unknown>[];

    for (const metadata of candidates) {
      if (isObject(metadata.spreadconnect)) {
        return metadata.spreadconnect;
      }
    }

    return null;
  }

  private productSpreadconnectMetadata(
    item: MedusaLineItemLike,
  ): Record<string, unknown> | null {
    const metadata = item.variant?.product?.metadata;

    if (isObject(metadata?.spreadconnect)) {
      return metadata.spreadconnect;
    }

    return null;
  }

  private getSpreadconnectSkuForLineItem(
    item: MedusaLineItemLike,
  ): string | null {
    const spreadconnect = this.variantSpreadconnectMetadata(item);
    const metadataSku = normalizeString(spreadconnect?.sku);
    const sku =
      metadataSku ||
      normalizeString(item.variant?.sku) ||
      normalizeString(item.variant_sku);

    return sku || null;
  }

  private getSpreadconnectArticleReferenceForLineItem(
    item: MedusaLineItemLike,
  ): string | null {
    const productMetadata = this.productSpreadconnectMetadata(item);
    const variantMetadata = this.variantSpreadconnectMetadata(item);
    const articleId =
      productMetadata?.article_id ??
      variantMetadata?.article_id ??
      variantMetadata?.articleId;

    if (articleId === undefined || articleId === null) {
      return null;
    }

    return String(articleId).trim() || null;
  }

  private isSpreadconnectLineItem(item: MedusaLineItemLike): boolean {
    const metadataCandidates = [
      item.variant?.metadata,
      item.metadata,
      item.variant?.product?.metadata,
    ];

    return metadataCandidates.some(
      (metadata) => isObject(metadata) && "spreadconnect" in metadata,
    );
  }

  private mapLineItemToSpreadconnectOrderLineItem(
    item: MedusaLineItemLike,
  ): SpreadconnectOrderLineItem {
    const sku = this.getSpreadconnectSkuForLineItem(item);
    const articleReference =
      this.getSpreadconnectArticleReferenceForLineItem(item);

    if (!sku) {
      throw new Error(`Line item ${item.id} is missing Spreadconnect SKU metadata.`);
    }

    if (!articleReference) {
      throw new Error(
        `Line item ${item.id} is missing Spreadconnect article_id metadata.`,
      );
    }

    return {
      id: item.id,
      sku,
      quantity: item.quantity,
      unit_price: item.unit_price,
    };
  }

  private buildSpreadconnectOrderSourceFromCart(
    cart: MedusaCartLike,
  ): SpreadconnectOrderSource {
    return {
      id: cart.id,
      email: cart.email,
      currency_code: cart.currency_code,
      shipping_address: cart.shipping_address,
      items: (cart.items ?? [])
        .filter((item) => this.isSpreadconnectLineItem(item))
        .map((item) => this.mapLineItemToSpreadconnectOrderLineItem(item)),
    };
  }

  private buildSpreadconnectOrderSourceFromOrder(
    order: MedusaOrderLike,
  ): SpreadconnectOrderSource {
    const flattenedItems = (order.items ?? [])
      .map((orderItem) => ({
        ...(orderItem.item ?? {}),
        id: orderItem.item?.id ?? orderItem.id,
        quantity: toNumber(orderItem.quantity),
        unit_price: orderItem.unit_price ?? orderItem.item?.unit_price ?? 0,
      }))
      .filter((item) => item.id) as MedusaLineItemLike[];

    return {
      id: order.id,
      email: order.email,
      currency_code: order.currency_code,
      shipping_address: order.shipping_address,
      items: flattenedItems
        .filter((item) => this.isSpreadconnectLineItem(item))
        .map((item) => this.mapLineItemToSpreadconnectOrderLineItem(item)),
    };
  }

  private buildCartFingerprint(cart: MedusaCartLike): string {
    const payload = {
      cart_id: cart.id,
      email: cart.email ?? null,
      phone: cart.shipping_address?.phone ?? null,
      currency: cart.currency_code,
      shipping_address: {
        company: cart.shipping_address?.company ?? null,
        first_name: cart.shipping_address?.first_name ?? null,
        last_name: cart.shipping_address?.last_name ?? null,
        address_1: cart.shipping_address?.address_1 ?? null,
        address_2: cart.shipping_address?.address_2 ?? null,
        city: cart.shipping_address?.city ?? null,
        country_code: cart.shipping_address?.country_code ?? null,
        province: cart.shipping_address?.province ?? null,
        postal_code: cart.shipping_address?.postal_code ?? null,
      },
      items: (cart.items ?? [])
        .filter((item) => this.isSpreadconnectLineItem(item))
        .map((item) => ({
          id: item.id,
          variant_id: item.variant_id ?? item.variant?.id ?? null,
          sku: this.getSpreadconnectSkuForLineItem(item),
          article_reference: this.getSpreadconnectArticleReferenceForLineItem(item),
          quantity: item.quantity,
        }))
        .sort((a, b) => a.id.localeCompare(b.id)),
    };

    return createHash("sha256").update(stableJson(payload)).digest("hex");
  }

  private getShippingOptionId(): string {
    return (
      this.options_.shippingOptionId?.trim() ||
      process.env.SPREADCONNECT_SHIPPING_OPTION_ID ||
      DEFAULT_SHIPPING_OPTION_ID
    );
  }

  private async loadCart(
    cartId: string,
    query: Query,
  ): Promise<MedusaCartLike> {
    const { data } = await query.graph({
      entity: "cart",
      fields: [
        "id",
        "email",
        "currency_code",
        "shipping_address.company",
        "shipping_address.first_name",
        "shipping_address.last_name",
        "shipping_address.address_1",
        "shipping_address.address_2",
        "shipping_address.city",
        "shipping_address.country_code",
        "shipping_address.province",
        "shipping_address.postal_code",
        "shipping_address.phone",
        "items.id",
        "items.title",
        "items.quantity",
        "items.requires_shipping",
        "items.variant_id",
        "items.variant_sku",
        "items.unit_price",
        "items.metadata",
      ],
      filters: {
        id: cartId,
      },
    });

    const cart = data[0] as MedusaCartLike | undefined;

    if (!cart) {
      throw new SpreadconnectCheckoutError({
        code: "cart_not_found",
        message: `Cart ${cartId} was not found.`,
        retryable: false,
      });
    }

    return this.enrichLineItemsWithVariantMetadata(cart, query);
  }

  private async loadOrder(
    orderId: string,
    query: Query,
  ): Promise<MedusaOrderLike> {
    const { data } = await query.graph({
      entity: "order",
      fields: [
        "id",
        "display_id",
        "email",
        "currency_code",
        "metadata",
        "shipping_address.company",
        "shipping_address.first_name",
        "shipping_address.last_name",
        "shipping_address.address_1",
        "shipping_address.address_2",
        "shipping_address.city",
        "shipping_address.country_code",
        "shipping_address.province",
        "shipping_address.postal_code",
        "shipping_address.phone",
        "items.id",
        "items.quantity",
        "items.unit_price",
        "items.item.id",
        "items.item.title",
        "items.item.quantity",
        "items.item.requires_shipping",
        "items.item.variant_id",
        "items.item.variant_sku",
        "items.item.unit_price",
        "items.item.metadata",
        "shipping_methods.id",
        "shipping_methods.shipping_method.id",
        "shipping_methods.shipping_method.data",
      ],
      filters: {
        id: orderId,
      },
    });

    const order = data[0] as MedusaOrderLike | undefined;

    if (!order) {
      throw new SpreadconnectCheckoutError({
        code: "order_not_found",
        message: `Order ${orderId} was not found.`,
        retryable: false,
      });
    }

    const flattenedItems = (order.items ?? [])
      .map((item) => item.item)
      .filter(Boolean) as MedusaLineItemLike[];

    const enriched = await this.enrichLineItemsWithVariantMetadata({
      id: order.id,
      email: order.email,
      currency_code: order.currency_code,
      shipping_address: order.shipping_address,
      items: flattenedItems,
    }, query);

    const itemById = new Map((enriched.items ?? []).map((item) => [item.id, item]));
    order.items = (order.items ?? []).map((orderItem) => ({
      ...orderItem,
      item: orderItem.item ? itemById.get(orderItem.item.id) ?? orderItem.item : orderItem.item,
    }));

    return order;
  }

  private async enrichLineItemsWithVariantMetadata<T extends MedusaCartLike>(
    source: T,
    query: Query,
  ): Promise<T> {
    const variantIds = Array.from(
      new Set(
        (source.items ?? [])
          .map((item) => item.variant_id)
          .filter((id): id is string => Boolean(id)),
      ),
    );

    if (!variantIds.length) {
      return source;
    }

    const { data: variants } = await query.graph({
      entity: "product_variant",
      fields: [
        "id",
        "sku",
        "metadata",
        "product.metadata",
        "product.shipping_profile.id",
        "product.shipping_profile.name",
      ],
      filters: {
        id: variantIds,
      },
    });

    const variantById = new Map(
      (variants as NonNullable<MedusaLineItemLike["variant"]>[]).map(
        (variant) => [variant.id, variant],
      ),
    );

    return {
      ...source,
      items: (source.items ?? []).map((item) => ({
        ...item,
        variant: item.variant_id ? variantById.get(item.variant_id) ?? null : null,
      })),
    };
  }

  private async validateSpreadconnectShippingOptionForCart(
    cart: MedusaCartLike,
    query: Query,
  ): Promise<string> {
    const shippingOptionId = this.getShippingOptionId();
    const shippableSpreadconnectItems = (cart.items ?? []).filter(
      (item) => this.isSpreadconnectLineItem(item) && item.requires_shipping !== false,
    );

    if (!shippableSpreadconnectItems.length) {
      return shippingOptionId;
    }

    const missingProfileItems = shippableSpreadconnectItems.filter(
      (item) => !item.variant?.product?.shipping_profile?.id,
    );

    if (missingProfileItems.length) {
      throw new SpreadconnectCheckoutError({
        code: "spreadconnect_item_missing_shipping_profile",
        message:
          "One or more shippable Spreadconnect line items are missing a product shipping profile.",
        retryable: false,
        context: {
          cart_id: cart.id,
          shipping_option_id: shippingOptionId,
          line_item_ids: missingProfileItems.map((item) => item.id),
        },
      });
    }

    const shippingProfileIds = Array.from(
      new Set(
        shippableSpreadconnectItems
          .map((item) => item.variant?.product?.shipping_profile?.id)
          .filter((id): id is string => Boolean(id)),
      ),
    );

    if (shippingProfileIds.length > 1) {
      throw new SpreadconnectCheckoutError({
        code: "unsupported_spreadconnect_shipping_profiles",
        message:
          "Spreadconnect checkout supports exactly one Medusa shipping profile per cart.",
        retryable: false,
        context: {
          cart_id: cart.id,
          shipping_option_id: shippingOptionId,
          shipping_profile_ids: shippingProfileIds,
          line_item_ids: shippableSpreadconnectItems.map((item) => item.id),
        },
      });
    }

    const requiredShippingProfileId = shippingProfileIds[0];
    const { data } = await query.graph({
      entity: "shipping_options",
      fields: ["id", "name", "price_type", "shipping_profile_id"],
      filters: {
        id: shippingOptionId,
      },
    });
    const shippingOption = data[0] as MedusaShippingOptionLike | undefined;

    if (!shippingOption) {
      throw new SpreadconnectCheckoutError({
        code: "spreadconnect_shipping_option_not_found",
        message:
          "The configured Spreadconnect Medusa shipping option was not found.",
        retryable: false,
        context: {
          cart_id: cart.id,
          shipping_option_id: shippingOptionId,
          expected_shipping_profile_id: requiredShippingProfileId,
          line_item_ids: shippableSpreadconnectItems.map((item) => item.id),
        },
      });
    }

    if (shippingOption.shipping_profile_id !== requiredShippingProfileId) {
      throw new SpreadconnectCheckoutError({
        code: "invalid_spreadconnect_shipping_option_profile",
        message:
          "The configured Spreadconnect Medusa shipping option does not match the cart's Spreadconnect shipping profile.",
        retryable: false,
        context: {
          cart_id: cart.id,
          shipping_option_id: shippingOptionId,
          expected_shipping_profile_id: requiredShippingProfileId,
          actual_shipping_profile_id: shippingOption.shipping_profile_id ?? null,
          line_item_ids: shippableSpreadconnectItems.map((item) => item.id),
        },
      });
    }

    if (shippingOption.price_type !== "calculated") {
      throw new SpreadconnectCheckoutError({
        code: "invalid_spreadconnect_shipping_option_price_type",
        message:
          "The configured Spreadconnect Medusa shipping option must use calculated pricing.",
        retryable: false,
        context: {
          cart_id: cart.id,
          shipping_option_id: shippingOptionId,
          expected_shipping_profile_id: requiredShippingProfileId,
          actual_shipping_profile_id: shippingOption.shipping_profile_id ?? null,
          actual_price_type: shippingOption.price_type ?? null,
          line_item_ids: shippableSpreadconnectItems.map((item) => item.id),
        },
      });
    }

    return shippingOptionId;
  }

  private validateCartForQuote(cart: MedusaCartLike): void {
    const items = cart.items ?? [];
    const spreadconnectItems = items.filter((item) =>
      this.isSpreadconnectLineItem(item),
    );

    if (!spreadconnectItems.length) {
      throw new SpreadconnectCheckoutError({
        code: "no_spreadconnect_items",
        message: "Cart does not contain any Spreadconnect-backed items.",
        retryable: false,
        context: {
          cart_id: cart.id,
        },
      });
    }

    if (!isCompleteAddress(cart.shipping_address)) {
      throw new SpreadconnectCheckoutError({
        code: "incomplete_shipping_address",
        message: "A complete shipping address is required for Spreadconnect shipping.",
        retryable: false,
        context: {
          cart_id: cart.id,
        },
      });
    }

    if (!cart.email) {
      throw new SpreadconnectCheckoutError({
        code: "missing_email",
        message: "Cart email is required for Spreadconnect shipping.",
        retryable: false,
        context: {
          cart_id: cart.id,
        },
      });
    }

    if (!cart.shipping_address?.phone) {
      throw new SpreadconnectCheckoutError({
        code: "missing_phone",
        message: "Shipping phone is required for Spreadconnect shipping.",
        retryable: false,
        context: {
          cart_id: cart.id,
        },
      });
    }

    const unmappableItems = spreadconnectItems.filter(
      (item) => !this.getSpreadconnectSkuForLineItem(item),
    );

    if (unmappableItems.length) {
      throw new SpreadconnectCheckoutError({
        code: "spreadconnect_item_missing_sku",
        message: "One or more Spreadconnect line items cannot be mapped to a Spreadconnect SKU.",
        retryable: false,
        context: {
          cart_id: cart.id,
          line_item_ids: unmappableItems.map((item) => item.id),
        },
      });
    }

    const itemsMissingArticleId = spreadconnectItems.filter(
      (item) => !this.getSpreadconnectArticleReferenceForLineItem(item),
    );

    if (itemsMissingArticleId.length) {
      throw new SpreadconnectCheckoutError({
        code: "spreadconnect_item_missing_article_id",
        message:
          "One or more Spreadconnect line items are missing article_id metadata.",
        retryable: false,
        context: {
          cart_id: cart.id,
          line_item_ids: itemsMissingArticleId.map((item) => item.id),
        },
      });
    }
  }

  private async ensureDraftOrder(cart: MedusaCartLike, runtime: SpreadconnectCheckoutRuntime): Promise<{
    sync: SpreadconnectOrderSyncDTO;
    fingerprint: string;
    refreshed: boolean;
  }> {
    const fingerprint = this.buildCartFingerprint(cart);
    const spreadconnectOrderSource =
      this.buildSpreadconnectOrderSourceFromCart(cart);
    let sync = await runtime.syncService.findByCartId(cart.id);

    if (!sync) {
      sync = await runtime.syncService.createForCart({
        cart_id: cart.id,
        external_order_reference: `medusa-cart-${cart.id}`,
        external_order_name: `Medusa Cart ${cart.id}`,
        cart_fingerprint: fingerprint,
      });

      try {
        const payload = SpreadconnectOrderMapper.mapMedusaCartToSpreadconnectCreateOrderPayload(
          spreadconnectOrderSource,
          sync.external_order_reference,
          sync.external_order_name,
        );
        const spreadconnectOrder = await runtime.spreadconnectService.createOrder(payload);
        sync = await runtime.syncService.updateAfterSpreadconnectOrderCreated({
          id: sync.id,
          expected_state: sync.state,
          spreadconnect_order_id: String(spreadconnectOrder.id),
          spreadconnect_order_reference: spreadconnectOrder.orderReference,
        });
      } catch (error) {
        const normalized = normalizeSpreadconnectCheckoutError(error, {
          cart_id: cart.id,
          operation: "create_order",
        });
        await runtime.syncService.markNeedsAction({
          id: sync.id,
          expected_state: sync.state,
          last_error: normalized.toJSON(),
        });
        throw normalized;
      }

      return { sync, fingerprint, refreshed: true };
    }

    if (!sync.spreadconnect_order_id) {
      try {
        const payload = SpreadconnectOrderMapper.mapMedusaCartToSpreadconnectCreateOrderPayload(
          spreadconnectOrderSource,
          sync.external_order_reference,
          sync.external_order_name,
        );
        const spreadconnectOrder = await runtime.spreadconnectService.createOrder(payload);
        sync = await runtime.syncService.updateAfterSpreadconnectOrderCreated({
          id: sync.id,
          expected_state: sync.state,
          spreadconnect_order_id: String(spreadconnectOrder.id),
          spreadconnect_order_reference: spreadconnectOrder.orderReference,
        });
      } catch (error) {
        const normalized = normalizeSpreadconnectCheckoutError(error, {
          cart_id: cart.id,
          operation: "create_missing_order",
        });
        await runtime.syncService.markNeedsAction({
          id: sync.id,
          expected_state: sync.state,
          last_error: normalized.toJSON(),
        });
        throw normalized;
      }

      return { sync, fingerprint, refreshed: true };
    }

    if (sync.cart_fingerprint !== fingerprint) {
      try {
        const payload = SpreadconnectOrderMapper.mapMedusaCartToSpreadconnectUpdateOrderPayload(
          spreadconnectOrderSource,
          sync,
        );
        await runtime.spreadconnectService.updateOrder(sync.spreadconnect_order_id, payload);
        sync = await runtime.syncService.clearSelectedShippingType({
          id: sync.id,
          expected_state: sync.state,
          cart_fingerprint: fingerprint,
        });
      } catch (error) {
        const normalized = normalizeSpreadconnectCheckoutError(error, {
          cart_id: cart.id,
          spreadconnect_order_id: sync.spreadconnect_order_id,
          operation: "update_order_after_fingerprint_change",
        });
        await runtime.syncService.markNeedsAction({
          id: sync.id,
          expected_state: sync.state,
          last_error: normalized.toJSON(),
        });
        throw normalized;
      }

      return { sync, fingerprint, refreshed: true };
    }

    return { sync, fingerprint, refreshed: false };
  }

  private async fetchAndPersistShippingTypes(input: {
    sync: SpreadconnectOrderSyncDTO;
    cartId: string;
    fingerprint: string;
    runtime: SpreadconnectCheckoutRuntime;
  }): Promise<{
    sync: SpreadconnectOrderSyncDTO;
    shippingTypes: StoreSpreadconnectShippingType[];
  }> {
    if (!input.sync.spreadconnect_order_id) {
      throw new SpreadconnectCheckoutError({
        code: "missing_spreadconnect_order",
        message: "Spreadconnect draft order is missing.",
        retryable: false,
        context: {
          cart_id: input.cartId,
          sync_id: input.sync.id,
        },
      });
    }

    try {
      const shippingTypes = await input.runtime.spreadconnectService.getShippingTypes(
        input.sync.spreadconnect_order_id,
      );
      const mapped =
        SpreadconnectOrderMapper.mapSpreadconnectShippingTypesToStoreResponse(shippingTypes);
      const sync = await input.runtime.syncService.updateAfterQuoteFetched({
        id: input.sync.id,
        expected_state: input.sync.state,
        cart_fingerprint: input.fingerprint,
        shipping_quote_snapshot: mapped,
      });

      return { sync, shippingTypes: mapped };
    } catch (error) {
      const normalized = normalizeSpreadconnectCheckoutError(error, {
        cart_id: input.cartId,
        spreadconnect_order_id: input.sync.spreadconnect_order_id,
        operation: "get_shipping_types",
      });
      await input.runtime.syncService.persistLastError({
        id: input.sync.id,
        expected_state: input.sync.state,
        last_error: normalized.toJSON(),
      });
      throw normalized;
    }
  }

  async getShippingTypesForCart(
    cartId: string,
    query: Query,
    runtime: SpreadconnectCheckoutRuntime,
  ): Promise<ShippingTypesResponse> {
    const cart = await this.loadCart(cartId, query);
    this.validateCartForQuote(cart);

    const { sync, fingerprint } = await this.ensureDraftOrder(cart, runtime);
    const quote = await this.fetchAndPersistShippingTypes({
      sync,
      cartId,
      fingerprint,
      runtime,
    });

    return {
      cart_id: cart.id,
      spreadconnect_order_id: quote.sync.spreadconnect_order_id,
      fingerprint,
      shipping_types: quote.shippingTypes,
    };
  }

  private currentQuote(sync: SpreadconnectOrderSyncDTO): StoreSpreadconnectShippingType[] {
    return Array.isArray(sync.shipping_quote_snapshot)
      ? (sync.shipping_quote_snapshot as StoreSpreadconnectShippingType[])
      : [];
  }

  async selectShippingTypeForCart(
    cartId: string,
    shippingTypeId: string,
    query: Query,
    runtime: SpreadconnectCheckoutRuntime,
  ): Promise<SelectedShippingTypeResponse> {
    if (!shippingTypeId?.trim()) {
      throw new SpreadconnectCheckoutError({
        code: "missing_shipping_type_id",
        message: "shipping_type_id is required.",
        retryable: false,
      });
    }

    const cart = await this.loadCart(cartId, query);
    this.validateCartForQuote(cart);
    const shippingOptionId = await this.validateSpreadconnectShippingOptionForCart(
      cart,
      query,
    );

    let { sync, fingerprint, refreshed } = await this.ensureDraftOrder(cart, runtime);

    let quote = this.currentQuote(sync);
    if (refreshed || !quote.length) {
      const refreshedQuote = await this.fetchAndPersistShippingTypes({
        sync,
        cartId,
        fingerprint,
        runtime,
      });
      sync = refreshedQuote.sync;
      quote = refreshedQuote.shippingTypes;
    }

    const selected = quote.find((shippingType) => shippingType.id === shippingTypeId);

    if (!selected) {
      throw new SpreadconnectCheckoutError({
        code: "invalid_shipping_type",
        message: "Selected Spreadconnect shipping type is not available for this cart.",
        retryable: false,
        context: {
          cart_id: cartId,
          shipping_type_id: shippingTypeId,
        },
      });
    }

    sync = await runtime.syncService.updateAfterShippingTypeSelected({
      id: sync.id,
      expected_state: sync.state,
      selected_shipping_type_id: shippingTypeId,
      selected_shipping_type_snapshot: selected,
    });

    if (!sync.spreadconnect_order_id) {
      throw new SpreadconnectCheckoutError({
        code: "missing_spreadconnect_order",
        message: "Spreadconnect draft order is missing.",
        retryable: false,
        context: {
          cart_id: cartId,
          sync_id: sync.id,
        },
      });
    }

    const shippingMethodData =
      SpreadconnectOrderMapper.mapSelectedShippingTypeToShippingMethodData({
        sync,
        shippingType: selected,
        cartFingerprint: fingerprint,
      });

    return {
      shipping_option_id: shippingOptionId,
      spreadconnect_order_sync_id: sync.id,
      spreadconnect_order_id: sync.spreadconnect_order_id,
      spreadconnect_shipping_type_id: shippingTypeId,
      quoted_amount: selected.amount,
      quoted_currency: selected.currency,
      cart_fingerprint: fingerprint,
      shipping_type_snapshot: selected,
      shipping_method_data: shippingMethodData,
    };
  }

  private extractShippingMethodData(
    order: MedusaOrderLike,
  ): Record<string, unknown>[] {
    return (order.shipping_methods ?? [])
      .map((shipping) => shipping.shipping_method?.data ?? shipping.data)
      .filter((data): data is Record<string, unknown> => isObject(data));
  }

  private async findSyncForOrder(
    order: MedusaOrderLike,
    runtime: SpreadconnectCheckoutRuntime,
  ): Promise<SpreadconnectOrderSyncDTO | null> {
    const byOrderId = await runtime.syncService.findByOrderId(order.id);
    if (byOrderId) {
      return byOrderId;
    }

    for (const data of this.extractShippingMethodData(order)) {
      const syncId = typeof data.spreadconnect_order_sync_id === "string"
        ? data.spreadconnect_order_sync_id
        : null;
      const spreadconnectOrderId = typeof data.spreadconnect_order_id === "string"
        ? data.spreadconnect_order_id
        : null;

      if (syncId) {
        const rows = await (runtime.syncService as any).listSpreadconnectOrderSyncs(
          { id: syncId },
          { take: 1 },
        );
        if (rows[0]) {
          return rows[0] as SpreadconnectOrderSyncDTO;
        }
      }

      if (spreadconnectOrderId) {
        const bySpreadconnectOrder = await runtime.syncService.findBySpreadconnectOrderId(spreadconnectOrderId);
        if (bySpreadconnectOrder) {
          return bySpreadconnectOrder;
        }
      }
    }

    return null;
  }

  async confirmOrderAfterPayment(orderId: string, query: Query, runtime: SpreadconnectCheckoutRuntime): Promise<{
    status: "confirmed" | "already_confirmed";
    sync_id: string;
    spreadconnect_order_id: string | null;
  }> {
    const order = await this.loadOrder(orderId, query);
    let sync = await this.findSyncForOrder(order, runtime);

    if (!sync) {
      throw new SpreadconnectCheckoutError({
        code: "spreadconnect_sync_not_found",
        message: `No Spreadconnect checkout sync was found for order ${orderId}.`,
        retryable: false,
        context: {
          order_id: orderId,
        },
      });
    }

    if (sync.state === "confirmed") {
      return {
        status: "already_confirmed",
        sync_id: sync.id,
        spreadconnect_order_id: sync.spreadconnect_order_id,
      };
    }

    if (!CONFIRMABLE_SYNC_STATES.has(sync.state)) {
      throw new SpreadconnectCheckoutError({
        code: "invalid_spreadconnect_sync_state",
        message: `Spreadconnect order sync ${sync.id} cannot be confirmed from state ${sync.state}.`,
        retryable: false,
        context: {
          order_id: orderId,
          sync_id: sync.id,
          state: sync.state,
        },
      });
    }

    if (!sync.selected_shipping_type_id) {
      const error = new SpreadconnectCheckoutError({
        code: "missing_selected_shipping_type",
        message: "Spreadconnect order cannot be confirmed without a selected shipping type.",
        retryable: false,
        context: {
          order_id: orderId,
          sync_id: sync.id,
        },
      });
      await runtime.syncService.markNeedsAction({
        id: sync.id,
        expected_state: sync.state,
        order_id: orderId,
        last_error: error.toJSON(),
      });
      throw error;
    }
    const selectedShippingTypeId = sync.selected_shipping_type_id;

    if (!sync.spreadconnect_order_id) {
      const error = new SpreadconnectCheckoutError({
        code: "missing_spreadconnect_order",
        message: "Spreadconnect order cannot be confirmed because the draft order is missing.",
        retryable: false,
        context: {
          order_id: orderId,
          sync_id: sync.id,
        },
      });
      await runtime.syncService.markNeedsAction({
        id: sync.id,
        expected_state: sync.state,
        order_id: orderId,
        last_error: error.toJSON(),
      });
      throw error;
    }
    const spreadconnectOrderId = sync.spreadconnect_order_id;

    const display = order.display_id ? `#${order.display_id}` : order.id;
    sync = await runtime.syncService.updateAfterMedusaOrderPlaced({
      id: sync.id,
      expected_state: sync.state,
      order_id: order.id,
      external_order_reference: `medusa-order-${order.id}`,
      external_order_name: `Medusa Order ${display}`,
    });
    sync = await runtime.syncService.markPaymentCompleted({
      id: sync.id,
      expected_state: sync.state,
      order_id: order.id,
    });

    try {
      const finalPayload = SpreadconnectOrderMapper.mapMedusaOrderToFinalSpreadconnectUpdatePayload(
        this.buildSpreadconnectOrderSourceFromOrder(order),
        `Medusa Order ${display}`,
        sync,
      );
      const updatedOrder = await runtime.spreadconnectService.updateOrder(
        spreadconnectOrderId,
        finalPayload,
      );
      await runtime.spreadconnectService.setShippingType(
        spreadconnectOrderId,
        selectedShippingTypeId,
      );
      await runtime.spreadconnectService.confirmOrder(spreadconnectOrderId);
      sync = await runtime.syncService.markConfirmed({
        id: sync.id,
        expected_state: sync.state,
        order_id: order.id,
        spreadconnect_order_reference: updatedOrder.orderReference,
      });

      return {
        status: "confirmed",
        sync_id: sync.id,
        spreadconnect_order_id: sync.spreadconnect_order_id,
      };
    } catch (error) {
      const normalized = normalizeSpreadconnectCheckoutError(error, {
        order_id: orderId,
        sync_id: sync.id,
        spreadconnect_order_id: sync.spreadconnect_order_id,
        operation: "confirm_order_after_payment",
      });
      await runtime.syncService.markNeedsAction({
        id: sync.id,
        expected_state: sync.state,
        order_id: order.id,
        last_error: normalized.toJSON(),
      });
      throw normalized;
    }
  }

  async cancelStaleDraftOrders(runtime: SpreadconnectCheckoutRuntime, input?: {
    olderThan?: Date;
    limit?: number;
  }): Promise<{
    cancelled: number;
    failed: number;
  }> {
    const threshold = input?.olderThan ?? new Date(
      Date.now() -
        (this.options_.staleDraftThresholdHours ?? DEFAULT_STALE_DRAFT_HOURS) *
          60 *
          60 *
        1000,
    );
    const staleSyncs = await runtime.syncService.listStaleDrafts({
      olderThan: threshold,
      limit: input?.limit,
    });

    let cancelled = 0;
    let failed = 0;

    for (const sync of staleSyncs) {
      if (!sync.spreadconnect_order_id) {
        continue;
      }

      try {
        await runtime.spreadconnectService.cancelOrder(sync.spreadconnect_order_id);
        await runtime.syncService.markCancelled({
          id: sync.id,
          expected_state: sync.state,
        });
        cancelled += 1;
      } catch (error) {
        failed += 1;
        const normalized = normalizeSpreadconnectCheckoutError(error, {
          sync_id: sync.id,
          spreadconnect_order_id: sync.spreadconnect_order_id,
          operation: "cancel_stale_draft",
        });
        await runtime.syncService.markNeedsAction({
          id: sync.id,
          expected_state: sync.state,
          last_error: normalized.toJSON(),
        });
      }
    }

    return { cancelled, failed };
  }
}

export default SpreadconnectCheckoutService;
