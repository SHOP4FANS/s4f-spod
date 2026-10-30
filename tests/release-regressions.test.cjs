const assert = require("node:assert/strict");
const { describe, it } = require("node:test");
const { asValue } = require("@medusajs/framework/awilix");
const { createMedusaContainer, Modules } = require("@medusajs/framework/utils");
const { calculateShippingOptionsPricesWorkflow } = require("@medusajs/medusa/core-flows");
require("../.medusa/server/src/workflows/hooks/shipping-context.js");
const Provider =
  require("../.medusa/server/src/providers/spreadconnect-fulfillment/service.js").default;
const Service = require("../.medusa/server/src/modules/spreadconnect/service.js").default;
const { validateRateData } = require("../.medusa/server/src/mappers/fulfillment.js");
const {
  registerWebhooks,
} = require("../.medusa/server/src/workflows/webhooks/register-webhooks.js");
const {
  submitPaidOrder,
} = require("../.medusa/server/src/workflows/fulfillment/steps/submit-paid-spreadconnect-order.js");
const {
  resolveArticleWebhookVariantStocks,
} = require("../.medusa/server/src/workflows/products/resolve-article-variant-stocks.js");
const {
  mapArticleWebhookToCreateProductInput,
  mapArticleWebhookToUpdateProductInput,
} = require("../.medusa/server/src/mappers/product.js");
const logger = { info() {}, warn() {}, error() {}, debug() {} };
const address = {
  first_name: "Ada",
  last_name: "Lovelace",
  address_1: "Main Street 1",
  city: "Berlin",
  country_code: "de",
  postal_code: "10115",
  phone: "+4912345",
};
const shippingData = { integration: "spreadconnect", preferred_type: "STANDARD" };
const optionData = { ...shippingData, id: "spreadconnect-standard", is_return: false };
const remoteOrder = {
  id: 9001,
  state: "CONFIRMED",
  externalOrderReference: "medusa:order_1",
  shipping: { type: { id: "standard" }, price: { amount: 4.95, currency: "EUR" } },
};
const article = {
  eventType: "Article.updated",
  data: {
    pointOfSaleId: 1,
    article: { id: 1, title: "Test", variants: [{ id: 1, sku: "SC-1", d2cPrice: 20 }] },
  },
};

function submissionHarness() {
  const method = { id: "sm_1", data: { ...shippingData } };
  const prepared = {
    eligible: true,
    order_id: "order_1",
    shipping_method_id: method.id,
    shipping_option_id: "so_1",
    preferred_type: "STANDARD",
    fulfillment_items: [{ line_item_id: "item_1", quantity: 2 }],
    order: {
      id: "order_1",
      email: "buyer@example.com",
      currency_code: "eur",
      shipping_address: address,
      items: [{ id: "item_1", quantity: 2, variant_sku: "SC-1", unit_price: 20 }],
      shipping_methods: [{ ...method, amount: 4.95 }],
    },
  };
  const orderService = {
    async listOrderShippingMethods() {
      return [structuredClone(method)];
    },
    async updateOrderShippingMethods([update]) {
      Object.assign(method, structuredClone(update));
      return [method];
    },
  };
  return { method, prepared, orderService };
}

describe("standard Medusa checkout", () => {
  it("calculates through the core workflow without plugin-specific Store API data", async () => {
    const container = createMedusaContainer();
    const cart = {
      id: "cart_1",
      email: "buyer@example.com",
      currency_code: "eur",
      shipping_address: address,
      items: [
        {
          id: "item_1",
          variant_sku: "SC-1",
          quantity: 2,
          unit_price: 20,
          variant: { product: { shipping_profile: { id: "sp_1" } } },
        },
      ],
    };
    let submitted;
    const provider = new Provider(
      { logger },
      { baseUrl: "https://example.invalid", token: "test" },
    );
    provider.client_ = {
      async createOrder(payload) {
        submitted = payload;
        return { ...remoteOrder, state: "NEW" };
      },
      async cancelOrderWithRetry() {
        return { status: "canceled" };
      },
    };
    container.register({
      logger: asValue(logger),
      query: asValue({
        async graph({ entity, fields }) {
          const records = {
            cart: [{ ...cart, email: fields.includes("email") ? cart.email : undefined }],
            shipping_option: [
              {
                id: "so_1",
                provider_id: "spreadconnect_spreadconnect",
                data: optionData,
                shipping_profile_id: "sp_1",
                service_zone: { fulfillment_set_id: "fs_1" },
              },
            ],
            location_fulfillment_set: [{ stock_location_id: "sloc_1", fulfillment_set_id: "fs_1" }],
            stock_location: [{ id: "sloc_1" }],
          };
          assert.ok(records[entity], entity);
          return { data: records[entity] };
        },
      }),
      [Modules.FULFILLMENT]: asValue({
        async calculateShippingOptionsPrices(input) {
          return Promise.all(
            input.map(async (entry) => ({
              id: entry.id,
              ...(await provider.calculatePrice(entry.optionData, entry.data, entry.context)),
            })),
          );
        },
      }),
      [Modules.EVENT_BUS]: asValue({
        async releaseGroupedEvents() {},
        async clearGroupedEvents() {},
      }),
    });
    const { result } = await calculateShippingOptionsPricesWorkflow(container).run({
      input: { cart_id: cart.id, shipping_options: [{ id: "so_1" }] },
    });
    assert.equal(result[0].calculated_amount, 4.95);
    assert.equal(submitted.email, cart.email);
    assert.equal(submitted.phone, address.phone);
    assert.equal(submitted.shipping.customerPrice.currency, "EUR");
  });
  it("ignores client currency and contact overrides, and rejects missing saved fields", () => {
    assert.deepEqual(
      validateRateData(
        { email: "other@example.com", currency_code: "USD" },
        { email: "buyer@example.com", currency_code: "eur" },
      ),
      { email: "buyer@example.com", currency_code: "EUR" },
    );
    assert.throws(
      () => validateRateData({ email: "other@example.com", currency_code: "USD" }, {}),
      /valid email/,
    );
  });
});

describe("production submission recovery", () => {
  it("stores the submission before allowing a repeated event to proceed", async () => {
    const h = submissionHarness();
    let creates = 0;
    const service = {
      async createOrder() {
        creates++;
        assert.equal(h.method.data.spreadconnect_status, "submitting");
        return remoteOrder;
      },
    };
    assert.equal((await submitPaidOrder(h.prepared, service, h.orderService)).status, "submitted");
    assert.equal(h.method.data.spreadconnect_order_id, "9001");
    assert.equal((await submitPaidOrder(h.prepared, service, h.orderService)).status, "skipped");
    assert.equal(creates, 1);
  });
  it("does not resubmit after a lost external response", async () => {
    const h = submissionHarness();
    let creates = 0;
    const service = {
      async createOrder() {
        creates++;
        throw new Error("Connection lost");
      },
    };
    await assert.rejects(submitPaidOrder(h.prepared, service, h.orderService), /Connection lost/);
    assert.equal(h.method.data.spreadconnect_status, "submission_unknown");
    assert.equal((await submitPaidOrder(h.prepared, service, h.orderService)).status, "skipped");
    assert.equal(creates, 1);
  });
  it("retains a known external ID when response validation fails", async () => {
    const h = submissionHarness();
    await assert.rejects(
      submitPaidOrder(
        h.prepared,
        {
          async createOrder() {
            return { id: 9001, state: "CONFIRMED" };
          },
        },
        h.orderService,
      ),
    );
    assert.equal(h.method.data.spreadconnect_order_id, "9001");
    assert.equal(h.method.data.spreadconnect_status, "submission_unknown");
  });
  it("keeps the pre-call marker when local persistence fails after remote success", async () => {
    const h = submissionHarness();
    let writes = 0;
    let creates = 0;
    const save = h.orderService.updateOrderShippingMethods;
    h.orderService.updateOrderShippingMethods = async (input) => {
      if (++writes > 1) throw new Error("Database unavailable");
      return save(input);
    };
    const service = {
      async createOrder() {
        creates++;
        return remoteOrder;
      },
    };
    await assert.rejects(
      submitPaidOrder(h.prepared, service, h.orderService),
      /Database unavailable/,
    );
    assert.equal(h.method.data.spreadconnect_status, "submitting");
    assert.equal((await submitPaidOrder(h.prepared, service, h.orderService)).status, "skipped");
    assert.equal(creates, 1);
  });
});

describe("product import stock and publication rules", () => {
  it("propagates stock failures without changing the input payload", async () => {
    for (const result of [undefined, -1, NaN]) {
      const original = structuredClone(article);
      await assert.rejects(
        resolveArticleWebhookVariantStocks({
          payload: original,
          logger,
          spreadconnectService: {
            async getStockBySku() {
              return result;
            },
          },
        }),
        /Unable to resolve/,
      );
      assert.deepEqual(original, article);
    }
    const service = new Service({ logger }, { baseUrl: "https://example.invalid", token: "test" });
    service.client_ = {
      async getStockBySku() {
        throw new Error("Stock unavailable");
      },
    };
    await assert.rejects(service.getStockBySku("SC-1"), /Stock unavailable/);
  });
  it("preserves zero stock and keeps draft status without assigning a sales channel", async () => {
    const payload = await resolveArticleWebhookVariantStocks({
      payload: article,
      logger,
      spreadconnectService: {
        async getStockBySku() {
          return 0;
        },
      },
    });
    const created = mapArticleWebhookToCreateProductInput({ payload, currencyCode: "eur" });
    const updated = mapArticleWebhookToUpdateProductInput({
      payload,
      currencyCode: "eur",
      existingProduct: { id: "prod_1", status: "published", variants: [], images: [] },
    });
    for (const mapped of [created, updated]) {
      assert.equal(mapped.status, "draft");
      assert.equal(mapped.sales_channels, undefined);
      assert.equal(mapped.variants[0].manage_inventory, true);
      assert.equal(mapped.variants[0].allow_backorder, false);
      assert.equal(mapped.variants[0].metadata.spreadconnect.stock, 0);
    }
  });
});

describe("webhook registration", () => {
  it("retains successful registrations and retries only missing events", async () => {
    const subscriptions = [];
    let fail = true;
    const service = {
      getWebhookConfiguration() {
        return { url: "https://backend.example/spreadconnect/webhooks", secret: "test" };
      },
      async listWebhooks() {
        return subscriptions;
      },
      async createWebhook(input) {
        if (fail && input.eventType === "Shipment.sent") throw new Error("External failure");
        subscriptions.push(input);
      },
    };
    const first = await registerWebhooks(service);
    assert.equal(first.filter((entry) => entry.status === "failed").length, 1);
    assert.equal(subscriptions.length, 6);
    fail = false;
    const second = await registerWebhooks(service);
    assert.equal(second.filter((entry) => entry.status === "existing").length, 6);
    assert.equal(subscriptions.length, 7);
    assert.ok((await registerWebhooks(service)).every((entry) => entry.status === "existing"));
  });
});
