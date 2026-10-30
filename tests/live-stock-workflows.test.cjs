const assert = require("node:assert/strict");
const { it } = require("node:test");
const { createMedusaContainer } = require("@medusajs/framework/utils");
const { asValue } = require("@medusajs/framework/awilix");
const { completeCartWorkflow } = require("@medusajs/medusa/core-flows");
const { errorHandler } = require("@medusajs/framework/http");
require("../.medusa/server/src/workflows/hooks/spreadconnect-stock.js");
const {
  validateSpreadconnectPaymentStock,
} = require("../.medusa/server/src/api/validate-spreadconnect-payment-stock.js");

function setup(stock) {
  const calls = [];
  const container = createMedusaContainer();
  const cart = {
    id: "cart1",
    total: 10,
    credit_line_total: 0,
    items: [{ variant_id: "v1", quantity: 1 }],
    payment_collection: { payment_sessions: [{ id: "ps1", status: "pending" }] },
  };
  const sideEffects = new Proxy(
    {},
    {
      get: (_, method) => async () => {
        calls.push(method);
        throw new Error(`Unexpected side effect: ${String(method)}`);
      },
    },
  );
  container.register({
    logger: asValue({ info() {}, error() {}, warn() {} }),
    locking: asValue({ acquire: async () => {}, release: async () => {} }),
    order: asValue(sideEffects),
    payment: asValue(sideEffects),
    spreadconnect: asValue({
      getShippingProfileId: () => undefined,
      getStockBySku: async () => stock,
    }),
    query: asValue({
      graph: async ({ entity, filters }) => {
        if (entity === "cart_payment_collection") {
          assert.deepEqual(filters, { payment_collection_id: "paycol1" });
          return { data: [{ cart_id: "cart1" }] };
        }
        const data = {
          order_cart: [],
          cart: [cart],
          payment_session: [],
          variant: [{ id: "v1", sku: "sku1", metadata: { spreadconnect: {} } }],
        };
        assert.ok(entity in data, `Unexpected query: ${entity}`);
        return { data: data[entity] };
      },
    }),
  });
  return { container, calls };
}

for (const stock of [0, undefined]) {
  it(`stops the real complete-cart workflow before order/payment mutations with stock ${stock}`, async () => {
    const { container, calls } = setup(stock);
    const result = await completeCartWorkflow(container).run({
      input: { id: "cart1" },
      throwOnError: false,
    });
    assert.equal(result.transaction.hasFinished(), true);
    assert.equal(result.errors.length, 1);
    const error = result.errors[0].error;
    assert.equal(
      error.code,
      stock === 0 ? "spreadconnect_insufficient_stock" : "spreadconnect_stock_check_failed",
    );
    assert.deepEqual(calls, []);

    let status;
    let body;
    errorHandler()(
      error,
      { scope: container },
      {
        status(value) {
          status = value;
          return this;
        },
        json(value) {
          body = value;
        },
      },
      () => {},
    );
    assert.equal(status, 400);
    assert.equal(body.code, error.code);
    assert.equal(body.type, "invalid_data");
  });
}

it("blocks the payment-session route before its handler runs", async () => {
  const { container, calls } = setup(0);
  let routeInvoked = false;
  let failure;
  await validateSpreadconnectPaymentStock(
    { scope: container, params: { id: "paycol1" } },
    {},
    (error) => {
      if (error) failure = error;
      else routeInvoked = true;
    },
  );
  assert.equal(failure.code, "spreadconnect_insufficient_stock");
  assert.equal(routeInvoked, false);
  assert.deepEqual(calls, []);
});

it("allows payment-session creation after the stock check succeeds", async () => {
  const { container } = setup(1);
  let routeInvoked = false;
  await validateSpreadconnectPaymentStock(
    { scope: container, params: { id: "paycol1" } },
    {},
    (error) => {
      assert.equal(error, undefined);
      routeInvoked = true;
    },
  );
  assert.equal(routeInvoked, true);
});
