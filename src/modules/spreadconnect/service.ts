import type { Logger } from "@medusajs/framework/types";
import { MedusaService } from "@medusajs/framework/utils";
import { createHmac, timingSafeEqual } from "node:crypto";
import type {
  GetStocksParams,
  CreateOrder,
  Order,
  Shipment,
  SizeChart,
  Subscription,
} from "spreadconnect-js-sdk" with { "resolution-mode": "import" };

import { SpreadconnectApiService } from "../../services/spreadconnect-api";
import WebhookReceipt from "./models/webhook-receipt";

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

class SpreadconnectService extends MedusaService({ WebhookReceipt }) {
  protected options_: SpreadconnectOptions;
  protected client_: SpreadconnectApiService;
  protected logger_: Logger;

  constructor({ logger }: InjectedDependencies, options: SpreadconnectOptions) {
    super(...arguments);
    this.options_ = options;
    this.logger_ = logger;
    this.client_ = new SpreadconnectApiService(options, logger);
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

  async removeWebhook(subscriptionId: string): Promise<void> {
    await this.client_.deleteWebhook(subscriptionId);
  }

  async createWebhook(subscription: Subscription): Promise<void> {
    await this.client_.createWebhook(subscription);
  }

  getWebhookConfiguration(): { url: string; secret: string } {
    const url = this.options_.medusaUrl?.trim();
    const secret = this.options_.webhookSecret?.trim();
    if (!url || !secret || !/^https?:\/\//.test(url)) {
      throw new Error("Configure medusaUrl and webhookSecret before registering webhooks.");
    }
    return { url, secret };
  }

  async deleteArticle(articleId: number): Promise<"deleted" | "not_found"> {
    return this.client_.deleteArticle(articleId);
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

  async cancelOrder(orderId: string): Promise<void> {
    await this.client_.cancelOrderWithRetry(orderId, 3);
  }

  async listStocks(params: GetStocksParams) {
    return this.client_.listStocks(params);
  }

  async getStockBySku(sku: string): Promise<number | undefined> {
    return this.client_.getStockBySku(sku.trim());
  }

  async getProductTypeSizeChart(productTypeId: string | number): Promise<SizeChart | null> {
    const normalizedProductTypeId = String(productTypeId).trim();

    if (!normalizedProductTypeId) {
      return null;
    }

    try {
      return await this.client_.getProductTypeSizeChart(normalizedProductTypeId);
    } catch (e) {
      this.logger_.error(
        `Failed to fetch size chart from spreadconnect for product type ${normalizedProductTypeId}`,
      );
      return null;
    }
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
