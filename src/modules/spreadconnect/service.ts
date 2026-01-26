import { MedusaService } from "@medusajs/framework/utils";
import { Logger } from "@medusajs/framework/types";
import type { Subscription, EventType } from "spreadconnect-js-sdk";

export type SpreadconnectOptions = {
  baseUrl: string;
  token: string;
  medusaUrl: string;
  webhookSecret: string;
};

type InjectedDependencies = {
  logger: Logger;
};

class SpreadconnectService extends MedusaService({}) {
  protected options_: SpreadconnectOptions;
  protected client_: any;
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

  async registerWebhooks() {
    const client = await this.getClient();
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
}

export default SpreadconnectService;
