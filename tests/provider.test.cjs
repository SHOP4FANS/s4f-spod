const assert = require("node:assert/strict");
const { describe, it } = require("node:test");

const Provider =
  require("../.medusa/server/src/providers/spreadconnect-fulfillment/service.js").default;
const { SpreadconnectApiService } = require("../.medusa/server/src/services/spreadconnect-api.js");

const logger = {
  panic() {},
  shouldLog() {
    return false;
  },
  setLogLevel() {},
  unsetLogLevel() {},
  activity() {
    return "";
  },
  progress() {},
  error() {},
  failure() {},
  success() {
    return {};
  },
  silly() {},
  debug() {},
  verbose() {},
  http() {},
  info() {},
  warn() {},
  log() {},
};

const createProvider = (client) => {
  const provider = new Provider(
    { logger },
    {
      baseUrl: "https://api.example.test",
      token: "secret",
      cancelRetryDelayMs: 0,
    },
  );

  if (client) {
    provider.client_ = client;
  }

  return provider;
};

const option = (preferredType = "STANDARD") => ({
  id: preferredType === "STANDARD" ? "spreadconnect-standard" : "spreadconnect-express",
  name: preferredType === "STANDARD" ? "Spreadconnect Standard" : "Spreadconnect Express",
  integration: "spreadconnect",
  preferred_type: preferredType,
  is_return: false,
});

const context = {
  email: "buyer@example.com",
  currency_code: "eur",
  id: "cart_1",
  shipping_address: {
    first_name: "Ada",
    last_name: "Lovelace",
    address_1: "Main Street 1",
    city: "Berlin",
    country_code: "de",
    postal_code: "10115",
    phone: "+4912345",
  },
  items: [
    {
      id: "item_1",
      quantity: 2,
      unit_price: 21.5,
      variant_sku: "SKU-1",
    },
  ],
};

const quoteResponse = (preferredType = "STANDARD") => ({
  id: 42,
  state: "NEW",
  shipping: {
    type: {
      id: `shipping-${preferredType.toLowerCase()}`,
      name: preferredType,
    },
    price: {
      amount: preferredType === "STANDARD" ? 4.95 : 12.5,
      currency: "EUR",
      taxRate: 19,
      taxAmount: 0.79,
    },
  },
});

describe("Spreadconnect fulfillment provider", () => {
  it("exposes exactly Standard and Express", async () => {
    const options = await createProvider().getFulfillmentOptions();

    assert.deepEqual(options, [option("STANDARD"), option("EXPRESS")]);
  });

  it("strictly validates option/preferred-type mappings", async () => {
    const provider = createProvider();

    assert.equal(await provider.validateOption(option("STANDARD")), true);
    assert.equal(await provider.validateOption(option("EXPRESS")), true);
    assert.equal(
      await provider.validateOption({
        ...option("STANDARD"),
        preferred_type: "EXPRESS",
      }),
      false,
    );
    assert.equal(
      await provider.canCalculate({
        data: option("EXPRESS"),
      }),
      true,
    );
    assert.equal(await provider.canCalculate({ data: {} }), false);
  });

  it("normalizes fulfillment data and drops manipulated storefront fields", async () => {
    const result = await createProvider().validateFulfillmentData(
      option("STANDARD"),
      {
        email: "buyer@example.com",
        currency_code: "eur",
        preferred_type: "EXPRESS",
        token: "must-not-be-stored",
      },
      context,
    );

    assert.deepEqual(result, {
      integration: "spreadconnect",
      preferred_type: "STANDARD",
      email: "buyer@example.com",
      currency_code: "EUR",
    });
  });

  it("validates fulfillment data from top-level cart context when storefront data is missing", async () => {
    const result = await createProvider().validateFulfillmentData(
      option("EXPRESS"),
      {},
      {
        email: "buyer@example.com",
        currency_code: "eur",
      },
    );

    assert.deepEqual(result, {
      integration: "spreadconnect",
      preferred_type: "EXPRESS",
      email: "buyer@example.com",
      currency_code: "EUR",
    });
  });

  it("validates fulfillment data from nested cart context when storefront data is missing", async () => {
    const result = await createProvider().validateFulfillmentData(
      option("EXPRESS"),
      {},
      {
        cart: {
          email: "buyer@example.com",
          currency_code: "eur",
        },
      },
    );

    assert.deepEqual(result, {
      integration: "spreadconnect",
      preferred_type: "EXPRESS",
      email: "buyer@example.com",
      currency_code: "EUR",
    });
  });

  for (const preferredType of ["STANDARD", "EXPRESS"]) {
    it(`calculates and cancels a ${preferredType} quote`, async () => {
      let payload;
      let canceledId;
      const client = {
        async createOrder(input) {
          payload = input;
          return quoteResponse(preferredType);
        },
        async cancelOrderWithRetry(orderId, attempts) {
          canceledId = { orderId, attempts };
          return { status: "canceled" };
        },
      };
      const result = await createProvider(client).calculatePrice(
        option(preferredType),
        {
          email: "buyer@example.com",
          currency_code: "eur",
        },
        context,
      );

      assert.equal(payload.shipping.preferredType, preferredType);
      assert.equal(payload.state, "NEW");
      assert.equal(payload.orderItems[0].customerPrice.amount, 21.5);
      assert.equal(result.calculated_amount, preferredType === "STANDARD" ? 4.95 : 12.5);
      assert.equal(result.is_calculated_price_tax_inclusive, true);
      assert.deepEqual(canceledId, { orderId: "42", attempts: 3 });
    });
  }

  it("uses saved cart data instead of stale shipping method data", async () => {
    let payload;
    const client = {
      async createOrder(input) {
        payload = input;
        return quoteResponse("STANDARD");
      },
      async cancelOrderWithRetry() {
        return { status: "canceled" };
      },
    };
    const result = await createProvider(client).calculatePrice(
      option("STANDARD"),
      {
        integration: "spreadconnect",
        preferred_type: "STANDARD",
        email: "stale@example.com",
        currency_code: "USD",
      },
      {
        ...context,
        email: "cart-buyer@example.com",
        currency_code: "eur",
      },
    );

    assert.equal(payload.email, "cart-buyer@example.com");
    assert.equal(payload.shipping.customerPrice.currency, "EUR");
    assert.equal(payload.orderItems[0].customerPrice.currency, "EUR");
    assert.equal(result.calculated_amount, 4.95);
  });

  it("cancels a quote even when response mapping fails", async () => {
    let canceled = false;
    const provider = createProvider({
      async createOrder() {
        return {
          id: 42,
          state: "NEW",
          shipping: {
            type: { id: "standard" },
            price: { amount: 4.95, currency: "USD" },
          },
        };
      },
      async cancelOrderWithRetry() {
        canceled = true;
        return { status: "canceled" };
      },
    });

    await assert.rejects(
      provider.calculatePrice(
        option("STANDARD"),
        { email: "buyer@example.com", currency_code: "EUR" },
        context,
      ),
      /does not match EUR/,
    );
    assert.equal(canceled, true);
  });

  it("validates quote contact, address, currency, and SKU before creating", async () => {
    let creates = 0;
    const provider = createProvider({
      async createOrder() {
        creates += 1;
      },
    });

    await assert.rejects(
      provider.calculatePrice(option("STANDARD"), {}, { ...context, email: "" }),
      /valid email/,
    );
    await assert.rejects(
      provider.calculatePrice(option("STANDARD"), {}, { ...context, currency_code: "EU" }),
      /three-letter currency/,
    );
    await assert.rejects(
      provider.calculatePrice(
        option("STANDARD"),
        { email: "buyer@example.com", currency_code: "EUR" },
        {
          ...context,
          shipping_address: {
            ...context.shipping_address,
            phone: "",
          },
        },
      ),
      /phone number/,
    );
    await assert.rejects(
      provider.calculatePrice(
        option("STANDARD"),
        { email: "buyer@example.com", currency_code: "EUR" },
        {
          ...context,
          items: [
            {
              id: "item_1",
              quantity: 1,
              unit_price: 10,
            },
          ],
        },
      ),
      /missing a SKU/,
    );
    assert.equal(creates, 0);
  });

  it("fails a successful calculation when the quote cannot be canceled", async () => {
    const provider = createProvider({
      async createOrder() {
        return quoteResponse("STANDARD");
      },
      async cancelOrderWithRetry() {
        throw new Error("cancel failed");
      },
    });

    await assert.rejects(
      provider.calculatePrice(
        option("STANDARD"),
        { email: "buyer@example.com", currency_code: "EUR" },
        context,
      ),
      /cancel failed/,
    );
  });

  it("creates fulfillment metadata from a pre-submitted Spreadconnect order", async () => {
    let creates = 0;
    const provider = createProvider({
      async createOrder() {
        creates += 1;
        throw new Error("createOrder should not be called");
      },
    });
    const result = await provider.createFulfillment(
      {
        integration: "spreadconnect",
        preferred_type: "STANDARD",
        spreadconnect_order_id: "9001",
        spreadconnect_order_reference: "321",
        external_order_reference: "medusa:order_1",
        shipping_type: { id: "shipping-standard", name: "Standard" },
        shipping_price: { amount: 5.5, currency: "EUR" },
      },
      [
        {
          id: "fulitem_2",
          line_item_id: "item_2",
          quantity: 1,
          sku: "SKU-2",
        },
      ],
      {
        id: "order_1",
        display_id: 1001,
        email: "buyer@example.com",
        currency_code: "eur",
        shipping_address: context.shipping_address,
        items: [
          { id: "item_1", variant_sku: "SKU-1", unit_price: 10 },
          { id: "item_2", variant_sku: "SKU-2", unit_price: 25 },
        ],
        shipping_methods: [
          {
            amount: 5.5,
            data: {
              integration: "spreadconnect",
              preferred_type: "STANDARD",
            },
          },
        ],
      },
      {},
    );

    assert.equal(creates, 0);
    assert.equal(result.data.medusa_order_id, "order_1");
    assert.equal(result.data.spreadconnect_order_id, "9001");
    assert.equal(result.data.spreadconnect_order_reference, "321");
    assert.equal(result.data.external_order_reference, "medusa:order_1");
    assert.equal(result.data.preferred_type, "STANDARD");
    assert.equal(result.data.shipping_type.id, "shipping-standard");
  });

  it("defaults fulfillment external reference from the Medusa order ID", async () => {
    const provider = createProvider({
      async createOrder() {
        throw new Error("createOrder should not be called");
      },
    });

    const result = await provider.createFulfillment(
      {
        integration: "spreadconnect",
        preferred_type: "EXPRESS",
        spreadconnect_order_id: 9002,
      },
      [
        {
          id: "fulitem_2",
          line_item_id: "item_2",
          quantity: 1,
          sku: "SKU-2",
        },
      ],
      {
        id: "order_1",
        display_id: 1001,
        currency_code: "eur",
        shipping_address: context.shipping_address,
        items: [{ id: "item_2", variant_sku: "SKU-2", unit_price: 25 }],
        shipping_methods: [
          {
            amount: 12.5,
            data: {
              integration: "spreadconnect",
              preferred_type: "EXPRESS",
              email: "buyer@example.com",
              currency_code: "EUR",
            },
          },
        ],
      },
      {},
    );

    assert.equal(result.data.spreadconnect_order_id, "9002");
    assert.equal(result.data.external_order_reference, "medusa:order_1");
    assert.equal(result.data.preferred_type, "EXPRESS");
  });

  it("rejects fulfillment creation before the Spreadconnect order is submitted", async () => {
    const provider = createProvider({
      async createOrder() {
        throw new Error("createOrder should not be called");
      },
    });

    await assert.rejects(
      provider.createFulfillment(
        { integration: "spreadconnect", preferred_type: "STANDARD" },
        [
          {
            line_item_id: "item_1",
            quantity: 1,
            sku: "SKU-1",
          },
        ],
        {
          id: "order_1",
          email: "buyer@example.com",
          currency_code: "eur",
          shipping_address: context.shipping_address,
          items: [{ id: "item_1", unit_price: 10, variant_sku: "SKU-1" }],
        },
        {},
      ),
      /must be submitted before fulfillment/,
    );
  });

  it("cancels by fulfillment data ID only and rejects returns", async () => {
    let receivedId;
    const provider = createProvider({
      async cancelOrderWithRetry(id) {
        receivedId = id;
        return { status: "already_canceled" };
      },
    });

    const result = await provider.cancelFulfillment({
      spreadconnect_order_id: "external_1",
      email: "ignored@example.com",
      medusa_order_id: "ignored",
    });

    assert.equal(receivedId, "external_1");
    assert.equal(result.cancellation_status, "already_canceled");
    await assert.rejects(
      provider.createReturnFulfillment({}),
      /return fulfillments are not supported/,
    );
    await assert.rejects(
      provider.cancelFulfillment({
        email: "not-an-id@example.com",
      }),
      /spreadconnect_order_id/,
    );
  });
});

describe("Spreadconnect client cancellation retry", () => {
  it("attempts a transient cancel at most three times", async () => {
    let attempts = 0;
    const sdk = {
      orders: {
        async cancel() {
          attempts += 1;
          return { status: 503 };
        },
      },
    };
    const client = new SpreadconnectApiService(
      {
        baseUrl: "https://api.example.test",
        token: "secret",
        cancelRetryDelayMs: 0,
      },
      logger,
      async () => sdk,
    );

    await assert.rejects(client.cancelOrderWithRetry("external_1", 10), /status 503/);
    assert.equal(attempts, 3);
  });

  it("treats already canceled and missing orders idempotently", async () => {
    const responses = [
      {
        status: 409,
        data: { reason: "Order already cancelled" },
      },
      { status: 404 },
    ];
    const sdk = {
      orders: {
        async cancel() {
          return responses.shift();
        },
      },
    };
    const client = new SpreadconnectApiService(
      {
        baseUrl: "https://api.example.test",
        token: "secret",
        cancelRetryDelayMs: 0,
      },
      logger,
      async () => sdk,
    );

    assert.deepEqual(await client.cancelOrder("external_1"), {
      status: "already_canceled",
    });
    assert.deepEqual(await client.cancelOrder("external_2"), {
      status: "not_found",
    });
  });
});
