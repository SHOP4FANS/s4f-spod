const assert = require("node:assert/strict");
const { it } = require("node:test");
const Module = require("node:module");
const {
  validateLiveStock,
} = require("../.medusa/server/src/workflows/inventory/validate-live-stock.js");
const { SpreadconnectApiService } = require("../.medusa/server/src/services/spreadconnect-api.js");

const hooks = {};
const load = Module._load;
Module._load = function (name, ...args) {
  if (name === "@medusajs/medusa/core-flows") {
    return Object.fromEntries(
      [
        "createCartWorkflow",
        "addToCartWorkflow",
        "updateLineItemInCartWorkflow",
        "completeCartWorkflow",
      ].map((name) => [
        name,
        {
          hooks: {
            validate: (handler) => {
              hooks[name] = handler;
            },
          },
        },
      ]),
    );
  }
  return load.call(this, name, ...args);
};
try {
  require("../.medusa/server/src/workflows/hooks/spreadconnect-stock.js");
} finally {
  Module._load = load;
}

const variant = (id = "v1", sku = "sku1") => ({ id, sku, metadata: { spreadconnect: {} } });
const line = (quantity, variant_id = "v1", id = "item1") => ({ id, variant_id, quantity });
function setup(stock = 5, variants = [variant()]) {
  const calls = [];
  const container = {
    resolve(name) {
      if (name === "query") return { graph: async () => ({ data: variants }) };
      if (name === "spreadconnect")
        return {
          getShippingProfileId: () => "sc_profile",
          getStockBySku: async (sku) => {
            calls.push(sku);
            if (stock instanceof Error) throw stock;
            return stock;
          },
        };
      throw new Error(`Unexpected dependency: ${name}`);
    },
  };
  return { container, calls };
}
const insufficient = (error) =>
  error.code === "spreadconnect_insufficient_stock" && error.type === "invalid_data";
const unavailable = (error) => error.code === "spreadconnect_stock_check_failed";

it("uses the SDK stocks.get method", async () => {
  const calls = [];
  const client = new SpreadconnectApiService(
    { baseUrl: "https://example.test", token: "test" },
    { error() {} },
    async () => ({
      stocks: {
        get: async (sku) => {
          calls.push(sku);
          return { status: 200, data: 7 };
        },
      },
    }),
  );
  assert.equal(await client.getStockBySku("sku1"), 7);
  assert.deepEqual(calls, ["sku1"]);
});

it("accepts exact stock and makes a fresh request each time", async () => {
  const { container, calls } = setup();
  await validateLiveStock([line(5)], container);
  await validateLiveStock([line(5)], container);
  assert.deepEqual(calls, ["sku1", "sku1"]);
});

it("aggregates all lines and variants with the same supplier SKU", async () => {
  const { container, calls } = setup(5, [variant(), variant("v2")]);
  await assert.rejects(validateLiveStock([line(3), line(3, "v2")], container), insufficient);
  assert.deepEqual(calls, ["sku1"]);
});

it("rejects zero stock", async () => {
  await assert.rejects(validateLiveStock([line(1)], setup(0).container), insufficient);
});

it("blocks unknown stock and supplier errors", async () => {
  for (const stock of [undefined, NaN, Infinity, -1, "10", new Error("timeout")]) {
    const env = setup(null);
    const service = env.container.resolve("spreadconnect");
    service.getStockBySku = async () => {
      if (stock instanceof Error) throw stock;
      return stock;
    };
    const resolve = env.container.resolve;
    env.container.resolve = (name) => (name === "spreadconnect" ? service : resolve(name));
    await assert.rejects(validateLiveStock([line(1)], env.container), unavailable);
  }
});

it("blocks missing variants, missing SKUs, and invalid quantities", async () => {
  await assert.rejects(validateLiveStock([line(1)], setup(5, []).container), unavailable);
  await assert.rejects(
    validateLiveStock([line(1)], setup(5, [variant("v1", "")]).container),
    unavailable,
  );
  await assert.rejects(validateLiveStock([line(NaN)], setup().container), unavailable);
});

it("ignores other products and does not trust line metadata", async () => {
  const { container, calls } = setup(0, [{ id: "other", sku: "other" }]);
  await validateLiveStock([line(10, "other")], container);
  assert.deepEqual(calls, []);
  await assert.rejects(
    validateLiveStock([{ ...line(1), metadata: { spreadconnect: false } }], setup(0).container),
    insufficient,
  );
});

it("recognizes imported products and configured shipping profiles", async () => {
  for (const product of [
    { metadata: { spreadconnect: {} } },
    { external_id: "spreadconnect:article:123" },
    { shipping_profile: { id: "sc_profile" } },
  ]) {
    await assert.rejects(
      validateLiveStock([line(1)], setup(0, [{ id: "v1", sku: "sku1", product }]).container),
      insufficient,
    );
  }
});

it("checks initial cart items and existing plus added quantities", async () => {
  const context = setup();
  await assert.rejects(
    hooks.createCartWorkflow({ cart: { items: [line(6)] } }, context),
    insufficient,
  );
  await assert.rejects(
    hooks.addToCartWorkflow({ cart: { items: [line(4)] }, input: { items: [line(2)] } }, context),
    insufficient,
  );
});

it("checks replacement quantities without counting the old quantity twice", async () => {
  const context = setup();
  const data = { cart: { items: [line(4)] }, input: { item_id: "item1", update: { quantity: 5 } } };
  await hooks.updateLineItemInCartWorkflow(data, context);
  data.input.update.quantity = 6;
  await assert.rejects(hooks.updateLineItemInCartWorkflow(data, context), insufficient);
});

it("rechecks stock at completion and preserves completed-cart retries", async () => {
  await assert.rejects(
    hooks.completeCartWorkflow({ cart: { items: [line(1)] } }, setup(0)),
    insufficient,
  );
  await assert.rejects(
    hooks.completeCartWorkflow({ cart: { items: [line(1)] } }, setup(new Error("offline"))),
    unavailable,
  );
  const context = setup(0);
  await hooks.completeCartWorkflow(
    { cart: { completed_at: new Date(), items: [line(1)] } },
    context,
  );
  assert.deepEqual(context.calls, []);
});

it("rejects fractional supplier stock and unsafe aggregate quantities", async () => {
  await assert.rejects(validateLiveStock([line(1)], setup(1.5).container), unavailable);
  await assert.rejects(
    validateLiveStock(
      [line(Number.MAX_SAFE_INTEGER), line(1)],
      setup(Number.MAX_SAFE_INTEGER).container,
    ),
    unavailable,
  );
});
