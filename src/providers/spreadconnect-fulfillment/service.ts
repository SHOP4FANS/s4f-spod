import type {
  CalculatedShippingOptionPrice,
  CalculateShippingOptionPriceDTO,
  CreateFulfillmentResult,
  CreateShippingOptionDTO,
  FulfillmentDTO,
  FulfillmentItemDTO,
  FulfillmentOption,
  FulfillmentOrderDTO,
  Logger,
  ValidateFulfillmentDataContext,
} from "@medusajs/framework/types";
import { AbstractFulfillmentProviderService } from "@medusajs/framework/utils";
import { randomUUID } from "node:crypto";
import type { Order } from "spreadconnect-js-sdk" with {
  "resolution-mode": "import",
};

import {
  SpreadconnectClient,
  type SpreadconnectClientOptions,
} from "../../lib/spreadconnect-client.js";
import { SpreadconnectValidationError } from "../../lib/spreadconnect-errors.js";
import {
  mapCartContextToQuoteOrder,
  mapConfirmedOrderResponse,
  mapOrderAndFulfillmentItemsToConfirmedOrder,
  mapQuoteOrderResponse,
  validatePreferredType,
  validateRateData,
  type SpreadconnectPreferredType,
  type SpreadconnectShippingMethodData,
} from "./mapper.js";

export type SpreadconnectFulfillmentProviderOptions = SpreadconnectClientOptions;

type InjectedDependencies = {
  logger: Logger;
};

const OPTION_PREFERRED_TYPES = {
  "spreadconnect-standard": "STANDARD",
  "spreadconnect-express": "EXPRESS",
} as const satisfies Record<string, SpreadconnectPreferredType>;

type SpreadconnectOptionId = keyof typeof OPTION_PREFERRED_TYPES;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const optionIdFor = (data: Record<string, unknown>): SpreadconnectOptionId | null => {
  const id = data.id;

  return typeof id === "string" && id in OPTION_PREFERRED_TYPES
    ? (id as SpreadconnectOptionId)
    : null;
};

const preferredTypeForOption = (data: Record<string, unknown>): SpreadconnectPreferredType => {
  const id = optionIdFor(data);

  if (
    !id ||
    data.integration !== "spreadconnect" ||
    data.is_return === true ||
    data.preferred_type !== OPTION_PREFERRED_TYPES[id]
  ) {
    throw new SpreadconnectValidationError("Invalid or manipulated Spreadconnect shipping option.");
  }

  return OPTION_PREFERRED_TYPES[id];
};

const quoteOrderId = (order: Order | null): string | null =>
  typeof order?.id === "number" || typeof order?.id === "string" ? String(order.id) : null;

class SpreadconnectFulfillmentProviderService extends AbstractFulfillmentProviderService {
  static identifier = "spreadconnect";

  protected readonly logger_: Logger;
  protected client_: SpreadconnectClient;

  constructor({ logger }: InjectedDependencies, options: SpreadconnectFulfillmentProviderOptions) {
    super();
    this.logger_ = logger;
    this.client_ = new SpreadconnectClient(options, logger);
  }

  async getFulfillmentOptions(): Promise<FulfillmentOption[]> {
    return [
      {
        id: "spreadconnect-standard",
        name: "Spreadconnect Standard",
        integration: "spreadconnect",
        preferred_type: "STANDARD",
        is_return: false,
      },
      {
        id: "spreadconnect-express",
        name: "Spreadconnect Express",
        integration: "spreadconnect",
        preferred_type: "EXPRESS",
        is_return: false,
      },
    ];
  }

  async validateFulfillmentData(
    optionData: Record<string, unknown>,
    data: Record<string, unknown>,
    context: ValidateFulfillmentDataContext,
  ): Promise<SpreadconnectShippingMethodData> {
    const preferredType = preferredTypeForOption(optionData);
    const rateData = validateRateData(data, context);

    return {
      integration: "spreadconnect",
      preferred_type: preferredType,
      email: rateData.email,
      currency_code: rateData.currency_code,
    };
  }

  async validateOption(data: Record<string, unknown>): Promise<boolean> {
    try {
      preferredTypeForOption(data);
      return true;
    } catch {
      return false;
    }
  }

  async canCalculate(data: CreateShippingOptionDTO): Promise<boolean> {
    if (!isRecord(data.data)) {
      return false;
    }

    return this.validateOption(data.data);
  }

  async calculatePrice(
    optionData: CalculateShippingOptionPriceDTO["optionData"],
    data: CalculateShippingOptionPriceDTO["data"],
    context: CalculateShippingOptionPriceDTO["context"],
  ): Promise<CalculatedShippingOptionPrice> {
    const preferredType = preferredTypeForOption(optionData);
    const rateData = validateRateData(data, context);
    const payload = mapCartContextToQuoteOrder({
      context,
      rateData,
      preferredType,
      externalOrderReference: `medusa-quote:${context.id}:${preferredType}:${randomUUID()}`,
    });
    let quoteOrder: Order | null = null;

    try {
      quoteOrder = await this.client_.createOrder(payload);
      const quote = mapQuoteOrderResponse(quoteOrder, rateData.currency_code);

      return {
        calculated_amount: quote.shippingPrice.amount,
        is_calculated_price_tax_inclusive: true,
      };
    } finally {
      const orderId = quoteOrderId(quoteOrder);

      if (orderId) {
        try {
          await this.client_.cancelOrderWithRetry(orderId, 3);
        } catch (cancelError) {
          this.logger_.error(
            JSON.stringify({
              event: "spreadconnect_quote_cancel_failed",
              spreadconnect_order_id: orderId,
              error_class:
                cancelError instanceof Error ? cancelError.constructor.name : "UnknownError",
            }),
            cancelError instanceof Error ? cancelError : undefined,
          );

          throw cancelError;
        }
      }
    }
  }

  async createFulfillment(
    data: Record<string, unknown>,
    items: Partial<Omit<FulfillmentItemDTO, "fulfillment">>[],
    order: Partial<FulfillmentOrderDTO> | undefined,
    _fulfillment: Partial<Omit<FulfillmentDTO, "provider_id" | "data" | "items">>,
  ): Promise<CreateFulfillmentResult> {
    if (data.integration !== "spreadconnect" || !order || !Array.isArray(items)) {
      throw new SpreadconnectValidationError("Invalid Spreadconnect fulfillment data.");
    }

    const preferredType = validatePreferredType(data.preferred_type);
    const payload = mapOrderAndFulfillmentItemsToConfirmedOrder({
      order,
      items,
      preferredType,
    });
    const spreadconnectOrder = await this.client_.createOrder(payload);
    const mapped = mapConfirmedOrderResponse(
      spreadconnectOrder,
      payload.shipping.customerPrice.currency ?? "",
    );
    const medusaOrderId = order.id?.trim();

    if (!medusaOrderId) {
      throw new SpreadconnectValidationError(
        "Medusa order ID is missing from the fulfillment context.",
      );
    }

    return {
      data: {
        integration: "spreadconnect",
        medusa_order_id: medusaOrderId,
        spreadconnect_order_id: mapped.orderId,
        spreadconnect_order_reference: mapped.orderReference,
        external_order_reference: mapped.externalOrderReference ?? payload.externalOrderReference,
        preferred_type: preferredType,
        shipping_type: mapped.shippingType,
        shipping_price: mapped.shippingPrice,
      },
      labels: [],
    };
  }

  async cancelFulfillment(data: Record<string, unknown>): Promise<Record<string, unknown>> {
    const orderId =
      typeof data.spreadconnect_order_id === "string" ? data.spreadconnect_order_id.trim() : "";

    if (!orderId) {
      throw new SpreadconnectValidationError(
        "Spreadconnect fulfillment data is missing `spreadconnect_order_id`.",
      );
    }

    const result = await this.client_.cancelOrderWithRetry(orderId, 3);

    return {
      spreadconnect_order_id: orderId,
      cancellation_status: result.status,
    };
  }

  async createReturnFulfillment(): Promise<CreateFulfillmentResult> {
    throw new SpreadconnectValidationError("Spreadconnect return fulfillments are not supported.");
  }
}

export default SpreadconnectFulfillmentProviderService;
