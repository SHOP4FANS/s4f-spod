import type { Logger } from "@medusajs/framework/types";
import type {
  AvailableShippingType,
  CreateOrder,
  EventType,
  GetStocksParams,
  GetStocksResponse,
  Order,
  Shipment,
  SizeChart,
  Spreadconnect,
  Subscription,
  UpdateOrder,
} from "spreadconnect-js-sdk" with { "resolution-mode": "import" };

import {
  SpreadconnectConfigurationError,
  SpreadconnectError,
  SpreadconnectNotCancelableError,
  SpreadconnectNotFoundError,
  isSpreadconnectError,
} from "./spreadconnect-errors.js";

export type SpreadconnectClientOptions = {
  baseUrl: string;
  token: string;
  cancelRetryDelayMs?: number;
};

export type SpreadconnectCancelResult =
  | { status: "canceled" }
  | { status: "already_canceled" }
  | { status: "not_found" };

type SpreadconnectApiResponse<T> = {
  status: number;
  data?: T;
  rawBody?: string;
};

type SdkFactory = () => Promise<Spreadconnect>;

const TRANSIENT_STATUS_CODES = new Set([408, 425, 429, 500, 502, 503, 504]);

const safeReason = (response: SpreadconnectApiResponse<unknown>): string => {
  if (
    response.data &&
    typeof response.data === "object" &&
    "reason" in response.data &&
    typeof response.data.reason === "string"
  ) {
    return response.data.reason.toLowerCase();
  }

  return "";
};

const isAlreadyCanceledResponse = (response: SpreadconnectApiResponse<unknown>): boolean => {
  const reason = safeReason(response);
  const mentionsCanceled = reason.includes("cancelled") || reason.includes("canceled");

  return (
    mentionsCanceled &&
    (reason.includes("already") ||
      reason.includes("is cancelled") ||
      reason.includes("is canceled"))
  );
};

const wait = async (milliseconds: number): Promise<void> => {
  if (milliseconds <= 0) {
    return;
  }

  await new Promise<void>((resolve) => setTimeout(resolve, milliseconds));
};

export class SpreadconnectClient {
  private readonly options_: SpreadconnectClientOptions;
  private readonly logger_: Logger;
  private readonly sdkFactory_: SdkFactory;
  private sdk_: Spreadconnect | null = null;

  constructor(options: SpreadconnectClientOptions, logger: Logger, sdkFactory?: SdkFactory) {
    const baseUrl = options.baseUrl?.trim();
    const token = options.token?.trim();

    if (!baseUrl) {
      throw new SpreadconnectConfigurationError(
        "Spreadconnect option `baseUrl` must be configured.",
      );
    }

    if (!token) {
      throw new SpreadconnectConfigurationError("Spreadconnect option `token` must be configured.");
    }

    this.options_ = {
      ...options,
      baseUrl,
      token,
    };
    this.logger_ = logger;
    this.sdkFactory_ =
      sdkFactory ??
      (async () => {
        const sdkModule = await import("spreadconnect-js-sdk");

        return new sdkModule.Spreadconnect({
          baseUrl: this.options_.baseUrl,
          token: this.options_.token,
        });
      });
  }

  private async sdk(): Promise<Spreadconnect> {
    if (!this.sdk_) {
      try {
        this.sdk_ = await this.sdkFactory_();
      } catch (error) {
        this.logger_.error(
          "spreadconnect_sdk_initialization_failed",
          error instanceof Error ? error : undefined,
        );
        throw this.normalizeTransportError(error, "SDK initialization");
      }
    }

    return this.sdk_;
  }

  private normalizeTransportError(error: unknown, operation: string): SpreadconnectError {
    if (isSpreadconnectError(error)) {
      return error;
    }

    return new SpreadconnectError(`Spreadconnect request failed during ${operation}.`, {
      retryable: true,
      cause: error,
    });
  }

  private assertSuccessful<T>(response: SpreadconnectApiResponse<T>, operation: string): T {
    if (response.status === 404) {
      throw new SpreadconnectNotFoundError(
        `Spreadconnect resource was not found during ${operation}.`,
      );
    }

    if (response.status >= 400) {
      throw new SpreadconnectError(
        `Spreadconnect request failed during ${operation} with status ${response.status}.`,
        {
          status: response.status,
          retryable: TRANSIENT_STATUS_CODES.has(response.status),
        },
      );
    }

    return response.data as T;
  }

  async createOrder(payload: CreateOrder): Promise<Order> {
    try {
      const client = await this.sdk();
      const response = await client.orders.create(payload);

      return this.assertSuccessful(response, "order create");
    } catch (error) {
      throw this.normalizeTransportError(error, "order create");
    }
  }

  async updateOrder(orderId: string, payload: UpdateOrder): Promise<Order> {
    try {
      const client = await this.sdk();
      const response = await client.orders.update(orderId, payload);

      return this.assertSuccessful(response, "order update");
    } catch (error) {
      throw this.normalizeTransportError(error, "order update");
    }
  }

  async getOrder(orderId: string): Promise<Order> {
    try {
      const client = await this.sdk();
      return this.assertSuccessful(await client.orders.get(orderId), "get order");
    } catch (error) {
      throw this.normalizeTransportError(error, "get order");
    }
  }

  async getShipments(orderId: string): Promise<Shipment[]> {
    try {
      const client = await this.sdk();
      return this.assertSuccessful(await client.orders.get_shipments(orderId), "get shipments") ?? [];
    } catch (error) {
      throw this.normalizeTransportError(error, "get shipments");
    }
  }

  async getShippingTypes(orderId: string): Promise<AvailableShippingType[]> {
    try {
      const client = await this.sdk();
      const response = await client.orders.get_available_shipping_types(orderId);

      return this.assertSuccessful(response, "get shipping types") ?? [];
    } catch (error) {
      throw this.normalizeTransportError(error, "get shipping types");
    }
  }

  async setShippingType(orderId: string, shippingTypeId: string): Promise<void> {
    try {
      const client = await this.sdk();
      const response = await client.orders.set_shipping_type(orderId, shippingTypeId);

      this.assertSuccessful(response, "set shipping type");
    } catch (error) {
      throw this.normalizeTransportError(error, "set shipping type");
    }
  }

  async confirmOrder(orderId: string): Promise<void> {
    try {
      const client = await this.sdk();
      const response = await client.orders.confirm(orderId);

      this.assertSuccessful(response, "order confirm");
    } catch (error) {
      throw this.normalizeTransportError(error, "order confirm");
    }
  }

  async cancelOrder(orderId: string): Promise<SpreadconnectCancelResult> {
    try {
      const client = await this.sdk();
      const response = await client.orders.cancel(orderId);

      if (response.status === 404) {
        return { status: "not_found" };
      }

      if (isAlreadyCanceledResponse(response)) {
        return { status: "already_canceled" };
      }

      if (response.status >= 400) {
        const retryable = TRANSIENT_STATUS_CODES.has(response.status);

        if (!retryable) {
          throw new SpreadconnectNotCancelableError(
            `Spreadconnect order ${orderId} cannot be canceled.`,
            response.status,
          );
        }

        throw new SpreadconnectError(
          `Spreadconnect order cancel failed with status ${response.status}.`,
          {
            status: response.status,
            retryable: true,
          },
        );
      }

      return { status: "canceled" };
    } catch (error) {
      throw this.normalizeTransportError(error, "order cancel");
    }
  }

  async cancelOrderWithRetry(orderId: string, maxAttempts = 3): Promise<SpreadconnectCancelResult> {
    const attempts = Math.max(1, Math.min(3, Math.trunc(maxAttempts)));
    let lastError: SpreadconnectError | undefined;

    for (let attempt = 1; attempt <= attempts; attempt += 1) {
      try {
        return await this.cancelOrder(orderId);
      } catch (error) {
        lastError = this.normalizeTransportError(error, "order cancel");

        if (!lastError.retryable || attempt === attempts) {
          throw lastError;
        }

        await wait((this.options_.cancelRetryDelayMs ?? 200) * attempt);
      }
    }

    throw lastError as SpreadconnectError;
  }

  async listWebhooks(): Promise<Subscription[]> {
    try {
      const client = await this.sdk();
      const response = await client.subscriptions.list();

      return this.assertSuccessful(response, "list webhooks") ?? [];
    } catch (error) {
      throw this.normalizeTransportError(error, "list webhooks");
    }
  }

  async createWebhook(subscription: Subscription): Promise<void> {
    try {
      const client = await this.sdk();
      const response = await client.subscriptions.create(subscription);

      this.assertSuccessful(response, "create webhook");
    } catch (error) {
      throw this.normalizeTransportError(error, "create webhook");
    }
  }

  async deleteWebhook(subscriptionId: string): Promise<void> {
    try {
      const client = await this.sdk();
      const response = await client.subscriptions.delete(subscriptionId);

      this.assertSuccessful(response, "delete webhook");
    } catch (error) {
      throw this.normalizeTransportError(error, "delete webhook");
    }
  }

  async deleteArticle(articleId: number): Promise<"deleted" | "not_found"> {
    try {
      const client = await this.sdk();
      const response = await client.articles.delete(articleId);

      if (response.status === 404) {
        return "not_found";
      }

      this.assertSuccessful(response, "delete article");
      return "deleted";
    } catch (error) {
      throw this.normalizeTransportError(error, "delete article");
    }
  }

  async listStocks(params: GetStocksParams): Promise<GetStocksResponse> {
    try {
      const client = await this.sdk();
      const response = await client.stocks.list(params);
      const page = this.assertSuccessful(response, "list stocks");
      if (
        !page ||
        !page.items ||
        typeof page.items !== "object" ||
        Array.isArray(page.items) ||
        !Number.isSafeInteger(page.limit) ||
        page.limit <= 0 ||
        (page.offset !== undefined && page.offset !== params.offset)
      ) {
        throw new SpreadconnectError("Spreadconnect returned an invalid stock page.");
      }
      return page;
    } catch (error) {
      throw this.normalizeTransportError(error, "list stocks");
    }
  }

  async getStockBySku(sku: string): Promise<number | undefined> {
    try {
      const client = await this.sdk();
      const response = await client.stocks.get(sku);
      const stock = this.assertSuccessful(response, "get stock");

      return typeof stock === "number" && Number.isFinite(stock) ? stock : undefined;
    } catch (error) {
      throw this.normalizeTransportError(error, "get stock");
    }
  }

  async getProductTypeSizeChart(productTypeId: string): Promise<SizeChart | null> {
    try {
      const client = await this.sdk();
      const response = await client.productTypes.get_size_chart(productTypeId);

      return this.assertSuccessful(response, "get product type size chart") ?? null;
    } catch (error) {
      throw this.normalizeTransportError(error, "get product type size chart");
    }
  }

  static webhookEvents(): EventType[] {
    return [
      "Article.added",
      "Article.removed",
      "Article.updated",
      "Order.cancelled",
      "Order.needs-action",
      "Order.processed",
      "Shipment.sent",
    ];
  }
}
