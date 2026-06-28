import { MedusaService } from "@medusajs/framework/utils";
import type { Logger } from "@medusajs/framework/types";
import { createHmac, timingSafeEqual } from "node:crypto";
import type {
  AvailableShippingType,
  CreateOrder,
  Order,
  Subscription,
  EventType,
  Spreadconnect,
  UpdateOrder,
} from "spreadconnect-js-sdk" with { "resolution-mode": "import" };

export type SpreadconnectOptions = {
  baseUrl: string;
  token: string;
  medusaUrl: string;
  webhookSecret: string;
  defaultCurrencyCode?: string;
  defaultStockLocationId: string;
  shippingProfileId?: string;
};

type InjectedDependencies = {
  logger: Logger;
};

type SpreadconnectArticleDeleteResult = {
  status: "deleted" | "not_found";
  articleId: number;
  responseStatus?: number;
};

type SpreadconnectApiResponse<T> = {
  status: number;
  data?: T;
  rawBody?: string;
};

class SpreadconnectService extends MedusaService({}) {
  protected options_: SpreadconnectOptions;
  protected client_: Spreadconnect | null = null;
  protected logger_: Logger;

  constructor({ logger }: InjectedDependencies, options: SpreadconnectOptions) {
    super(...arguments);
    this.options_ = options;
    this.logger_ = logger;
  }

  private async getClient() {
    if (this.client_) {
      return this.client_;
    }

    try {
      const sdkModule = await import("spreadconnect-js-sdk");
      const Spreadconnect = sdkModule.Spreadconnect;

      this.client_ = new Spreadconnect({
        baseUrl: this.options_.baseUrl,
        token: this.options_.token,
      });
      return this.client_;
    } catch (error) {
      this.logger_.error("Failed to load Spreadconnect SDK", error);
      throw error;
    }
  }

  async listWebhooks() {
    const client: Spreadconnect = await this.getClient();
    this.logger_.info("Getting webhooks from spreadconnect");

    try {
      const response = await client.subscriptions.list();
      if (response.status >= 400) {
        throw new Error(
          `Spreadconnect API Error: ${response.status} - ${response.rawBody}`,
        );
      }

      return response.data || [];
    } catch (e) {
      this.logger_.error("Failed to fetch active webhooks");
      throw e;
    }
  }

  async removeWebhook(subscriptionId: string) {
    const client: Spreadconnect = await this.getClient();
    this.logger_.info("Removing a webhook from spreadconnect");

    try {
      const response = await client.subscriptions.delete(subscriptionId);
      this.logger_.info(`Subscription with id: ${subscriptionId} was removed`);
      return {
        status: 200,
        message: `Subscription with id: ${subscriptionId} was removed`,
      };
    } catch (e) {
      this.logger_.error(
        `Subscription with id: ${subscriptionId} could not be removed`,
      );
      return {
        status: 500,
        message: `Subscription with id: ${subscriptionId} could not be removed`,
      };
    }
  }

  async deleteArticle(
    articleId: number,
  ): Promise<SpreadconnectArticleDeleteResult> {
    const client: Spreadconnect = await this.getClient();

    try {
      const response = await client.articles.delete(articleId);

      if (response.status === 404) {
        this.logger_.warn(
          `Spreadconnect article ${articleId} was already missing during delete sync.`,
        );

        return {
          status: "not_found",
          articleId,
          responseStatus: response.status,
        };
      }

      if (response.status >= 400) {
        throw new Error(
          `Spreadconnect API Error: ${response.status} - ${response.rawBody}`,
        );
      }

      this.logger_.info(`Spreadconnect article ${articleId} was deleted`);

      return {
        status: "deleted",
        articleId,
        responseStatus: response.status,
      };
    } catch (e) {
      this.logger_.error(
        `Failed to delete Spreadconnect article ${articleId}`,
        e,
      );
      throw e;
    }
  }

  private assertSuccessfulResponse<T>(
    response: SpreadconnectApiResponse<T>,
    operation: string,
  ): T {
    if (response.status >= 400) {
      throw new Error(
        `Spreadconnect API Error during ${operation}: ${response.status} - ${response.rawBody}`,
      );
    }

    return response.data as T;
  }

  async createOrder(payload: CreateOrder): Promise<Order> {
    const client: Spreadconnect = await this.getClient();
    const response = await client.orders.create(payload);

    return this.assertSuccessfulResponse(response, "order create");
  }

  async updateOrder(orderId: string, payload: UpdateOrder): Promise<Order> {
    const client: Spreadconnect = await this.getClient();
    const response = await client.orders.update(orderId, payload);

    return this.assertSuccessfulResponse(response, "order update");
  }

  async getShippingTypes(orderId: string): Promise<AvailableShippingType[]> {
    const client: Spreadconnect = await this.getClient();
    const response = await client.orders.get_available_shipping_types(orderId);

    return this.assertSuccessfulResponse(response, "get shipping types") ?? [];
  }

  async setShippingType(
    orderId: string,
    shippingTypeId: string,
  ): Promise<void> {
    const client: Spreadconnect = await this.getClient();
    const response = await client.orders.set_shipping_type(
      orderId,
      shippingTypeId,
    );

    this.assertSuccessfulResponse(response, "set shipping type");
  }

  async confirmOrder(orderId: string): Promise<void> {
    const client: Spreadconnect = await this.getClient();
    const response = await client.orders.confirm(orderId);

    this.assertSuccessfulResponse(response, "order confirm");
  }

  async cancelOrder(orderId: string): Promise<void> {
    const client: Spreadconnect = await this.getClient();
    const response = await client.orders.cancel(orderId);

    this.assertSuccessfulResponse(response, "order cancel");
  }

  async getStockBySku(sku: string): Promise<number | undefined> {
    const client: Spreadconnect = await this.getClient();
    const normalizedSku = sku.trim();

    if (!normalizedSku) {
      return undefined;
    }

    try {
      const response = await client.stocks.get(normalizedSku);
      if (response.status >= 400) {
        throw new Error(
          `Spreadconnect API Error: ${response.status} - ${response.rawBody}`,
        );
      }

      return typeof response.data === "number" &&
        Number.isFinite(response.data)
        ? response.data
        : undefined;
    } catch (e) {
      this.logger_.error(
        `Failed to fetch stock from spreadconnect for SKU ${normalizedSku}`,
        e,
      );
      return undefined;
    }
  }

  async registerWebhooks() {
    const client: Spreadconnect = await this.getClient();
    this.logger_.info(
      `Starting webhook registration for endpoint: ${this.options_.medusaUrl}`,
    );

    const eventsToRegister: EventType[] = [
      "Article.added",
      "Article.removed",
      "Article.updated",
      "Order.cancelled",
      "Order.needs-action",
      "Order.processed",
      "Shipment.sent",
    ];

    const results: { event: EventType; status: string; error?: any }[] = [];

    for (const eventType of eventsToRegister) {
      try {
        const payload = {
          eventType: eventType,
          url: this.options_.medusaUrl,
          secret: this.options_.webhookSecret,
        } as Subscription;

        this.logger_.debug(
          `Registering Spreadconnect webhook for: ${eventType}`,
        );

        await client.subscriptions.create(payload);

        results.push({ event: eventType, status: "success" });
      } catch (e) {
        this.logger_.error(`Failed to register webhook for ${eventType}`, e);
        results.push({ event: eventType, status: "failed", error: e });
      }
    }

    return results;
  }

  getDefaultCurrencyCode(): string {
    const configuredCurrency = this.options_.defaultCurrencyCode
      ?.trim()
      .toLowerCase();

    return configuredCurrency || "eur";
  }

  getDefaultStockLocationId(): string {
    const configuredLocationId = this.options_.defaultStockLocationId?.trim();

    if (!configuredLocationId) {
      throw new Error(
        "Spreadconnect option `defaultStockLocationId` must be configured.",
      );
    }

    return configuredLocationId;
  }

  getShippingProfileId(): string | undefined {
    const configuredShippingProfileId =
      this.options_.shippingProfileId?.trim() ||
      process.env.SPREADCONNECT_SHIPPING_PROFILE_ID?.trim();

    return configuredShippingProfileId || undefined;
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
