import { MedusaService } from "@medusajs/framework/utils";
import type { Logger } from "@medusajs/framework/types";
import { createHmac, timingSafeEqual } from "node:crypto";
import type {
  AvailableShippingType,
  CreateOrder,
  Order,
  Shipment,
  SizeChart,
  Subscription,
  EventType,
  GetStocksParams,
  UpdateOrder,
} from "spreadconnect-js-sdk" with { "resolution-mode": "import" };

import { SpreadconnectClient } from "../../lib/spreadconnect-client.js";
import WebhookReceipt from "./models/webhook-receipt.js";

export type SpreadconnectPluginOptions = {
  baseUrl: string;
  token: string;
  medusaUrl: string;
  webhookSecret: string;
  defaultCurrencyCode?: string;
  defaultStockLocationId: string;
  shippingProfileId?: string;
  fulfillmentProviderId?: string;
};

export type SpreadconnectOptions = SpreadconnectPluginOptions;

type InjectedDependencies = {
  logger: Logger;
};

type SpreadconnectArticleDeleteResult = {
  status: "deleted" | "not_found";
  articleId: number;
  responseStatus?: number;
};

class SpreadconnectService extends MedusaService({ WebhookReceipt }) {
  protected options_: SpreadconnectOptions;
  protected client_: SpreadconnectClient;
  protected logger_: Logger;

  constructor({ logger }: InjectedDependencies, options: SpreadconnectOptions) {
    super(...arguments);
    this.options_ = options;
    this.logger_ = logger;
    this.client_ = new SpreadconnectClient(options, logger);
  }

  async listWebhooks() {
    this.logger_.info("Getting webhooks from spreadconnect");

    try {
      return await this.client_.listWebhooks();
    } catch (e) {
      this.logger_.error("Failed to fetch active webhooks");
      throw e;
    }
  }

  async removeWebhook(subscriptionId: string) {
    this.logger_.info("Removing a webhook from spreadconnect");

    try {
      await this.client_.deleteWebhook(subscriptionId);
      this.logger_.info(`Subscription with id: ${subscriptionId} was removed`);
      return {
        status: 200,
        message: `Subscription with id: ${subscriptionId} was removed`,
      };
    } catch (e) {
      this.logger_.error(`Subscription with id: ${subscriptionId} could not be removed`);
      return {
        status: 500,
        message: `Subscription with id: ${subscriptionId} could not be removed`,
      };
    }
  }

  async deleteArticle(articleId: number): Promise<SpreadconnectArticleDeleteResult> {
    try {
      const status = await this.client_.deleteArticle(articleId);

      if (status === "not_found") {
        this.logger_.warn(
          `Spreadconnect article ${articleId} was already missing during delete sync.`,
        );

        return {
          status: "not_found",
          articleId,
          responseStatus: 404,
        };
      }

      this.logger_.info(`Spreadconnect article ${articleId} was deleted`);

      return {
        status: "deleted",
        articleId,
      };
    } catch (e) {
      this.logger_.error(`Failed to delete Spreadconnect article ${articleId}`, e);
      throw e;
    }
  }

  async createOrder(payload: CreateOrder): Promise<Order> {
    return this.client_.createOrder(payload);
  }

  async getOrder(orderId: string): Promise<Order> {
    return this.client_.getOrder(orderId);
  }

  async getShipments(orderId: string): Promise<Shipment[]> {
    return this.client_.getShipments(orderId);
  }

  async updateOrder(orderId: string, payload: UpdateOrder): Promise<Order> {
    return this.client_.updateOrder(orderId, payload);
  }

  async getShippingTypes(orderId: string): Promise<AvailableShippingType[]> {
    return this.client_.getShippingTypes(orderId);
  }

  async setShippingType(orderId: string, shippingTypeId: string): Promise<void> {
    await this.client_.setShippingType(orderId, shippingTypeId);
  }

  async confirmOrder(orderId: string): Promise<void> {
    await this.client_.confirmOrder(orderId);
  }

  async cancelOrder(orderId: string): Promise<void> {
    await this.client_.cancelOrderWithRetry(orderId, 3);
  }

  async listStocks(params: GetStocksParams) {
    return this.client_.listStocks(params);
  }

  async getStockBySku(sku: string): Promise<number | undefined> {
    const normalizedSku = sku.trim();

    if (!normalizedSku) {
      return undefined;
    }

    try {
      return await this.client_.getStockBySku(normalizedSku);
    } catch (e) {
      this.logger_.error(`Failed to fetch stock from spreadconnect for SKU ${normalizedSku}`, e);
      return undefined;
    }
  }

  async getProductTypeSizeChart(
    productTypeId: string | number,
  ): Promise<SizeChart | null> {
    const normalizedProductTypeId = String(productTypeId).trim();

    if (!normalizedProductTypeId) {
      return null;
    }

    try {
      return await this.client_.getProductTypeSizeChart(normalizedProductTypeId);
    } catch (e) {
      this.logger_.error(
        `Failed to fetch size chart from spreadconnect for product type ${normalizedProductTypeId}`,
        e,
      );
      return null;
    }
  }

  async registerWebhooks() {
    this.logger_.info(`Starting webhook registration for endpoint: ${this.options_.medusaUrl}`);

    const eventsToRegister: EventType[] = SpreadconnectClient.webhookEvents();

    const results: { event: EventType; status: string; error?: any }[] = [];

    for (const eventType of eventsToRegister) {
      try {
        const payload = {
          eventType: eventType,
          url: this.options_.medusaUrl,
          secret: this.options_.webhookSecret,
        } as Subscription;

        this.logger_.debug(`Registering Spreadconnect webhook for: ${eventType}`);

        await this.client_.createWebhook(payload);

        results.push({ event: eventType, status: "success" });
      } catch (e) {
        this.logger_.error(`Failed to register webhook for ${eventType}`, e);
        results.push({ event: eventType, status: "failed", error: e });
      }
    }

    return results;
  }

  getDefaultCurrencyCode(): string {
    const configuredCurrency = this.options_.defaultCurrencyCode?.trim().toLowerCase();

    return configuredCurrency || "eur";
  }

  getDefaultStockLocationId(): string {
    const configuredLocationId = this.options_.defaultStockLocationId?.trim();

    if (!configuredLocationId) {
      throw new Error("Spreadconnect option `defaultStockLocationId` must be configured.");
    }

    return configuredLocationId;
  }

  getShippingProfileId(): string | undefined {
    const configuredShippingProfileId =
      this.options_.shippingProfileId?.trim() ||
      process.env.SPREADCONNECT_SHIPPING_PROFILE_ID?.trim();

    return configuredShippingProfileId || undefined;
  }

  getFulfillmentProviderId(): string {
    return this.options_.fulfillmentProviderId?.trim() || "spreadconnect_spreadconnect";
  }

  verifyWebhookSignature(rawBody: Buffer, signatureHeader?: string): boolean {
    if (!signatureHeader || !this.options_.webhookSecret) {
      return false;
    }

    const expected = createHmac("sha256", this.options_.webhookSecret)
      .update(rawBody)
      .digest("base64");

    const received = signatureHeader.trim();

    const expectedBuffer = Buffer.from(expected, "utf8");
    const receivedBuffer = Buffer.from(received, "utf8");

    if (expectedBuffer.length !== receivedBuffer.length) {
      return false;
    }

    return timingSafeEqual(expectedBuffer, receivedBuffer);
  }
}

export default SpreadconnectService;
