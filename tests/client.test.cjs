const assert = require("node:assert/strict");
const { it } = require("node:test");
const { fixture, makeLogger } = require("./helpers/plugin.cjs");
const {
  SpreadconnectClient: Client,
} = require("../.medusa/server/src/lib/spreadconnect-client.js");
const errors = require("../.medusa/server/src/lib/spreadconnect-errors.js");
const options = {
  baseUrl: " https://example.invalid ",
  token: " fixture-token ",
  cancelRetryDelayMs: 0,
};
const cases = [
  ["createOrder", "orders", "create", [{}], "orders.create"],
  ["updateOrder", "orders", "update", ["42", {}], "orders.update"],
  [
    "getShippingTypes",
    "orders",
    "get_available_shipping_types",
    ["42"],
    "orders.get_available_shipping_types",
  ],
  ["setShippingType", "orders", "set_shipping_type", ["42", "type"], "orders.set_shipping_type"],
  ["confirmOrder", "orders", "confirm", ["42"], "orders.confirm"],
  ["listWebhooks", "subscriptions", "list", [], "subscriptions.list"],
  ["createWebhook", "subscriptions", "create", [{}], "subscriptions.create"],
  ["deleteWebhook", "subscriptions", "delete", ["sub"], "subscriptions.delete"],
  ["getStockBySku", "stocks", "get", ["SKU"], "stocks.get"],
  [
    "getProductTypeSizeChart",
    "productTypes",
    "get_size_chart",
    ["20"],
    "productTypes.get_size_chart",
  ],
  ["deleteArticle", "articles", "delete", [42], "articles.delete"],
];
const voidMethods = new Set(["setShippingType", "confirmOrder", "createWebhook", "deleteWebhook"]);
for (const [method, group, endpoint, args, name] of cases) {
  it(`client ${method}: captured response and exact SDK arguments`, async () => {
    const response = fixture(name);
    let calls = 0;
    const client = new Client(options, makeLogger(), async () => ({
      [group]: {
        [endpoint]: async (...received) => {
          calls++;
          assert.deepEqual(received, args);
          return response;
        },
      },
    }));
    const expected =
      method === "deleteArticle" ? "deleted" : voidMethods.has(method) ? undefined : response.data;
    assert.deepEqual(await client[method](...args), expected);
    assert.equal(calls, 1);
  });
  for (const status of [400, 401, 404, 408, 425, 429, 500, 502, 503, 504]) {
    it(`client ${method}: HTTP ${status}`, async () => {
      const client = new Client(options, makeLogger(), async () => ({
        [group]: { [endpoint]: async () => ({ status, rawBody: "private response" }) },
      }));
      if (method === "deleteArticle" && status === 404)
        return assert.equal(await client[method](...args), "not_found");
      await assert.rejects(client[method](...args), (error) => {
        assert.equal(error.status, status);
        assert.equal(error.retryable, [408, 425, 429, 500, 502, 503, 504].includes(status));
        assert.equal(error.code, status === 404 ? "not_found" : "api_error");
        assert.ok(!error.message.includes("private response"));
        return true;
      });
    });
  }
  it(`client ${method}: transport error retains cause`, async () => {
    const cause = new Error("connection closed");
    const client = new Client(options, makeLogger(), async () => ({
      [group]: {
        [endpoint]: async () => {
          throw cause;
        },
      },
    }));
    await assert.rejects(
      client[method](...args),
      (error) => error.cause === cause && error.retryable,
    );
  });
}
it("client configuration rejects empty credentials", () => {
  for (const key of ["baseUrl", "token"])
    assert.throws(
      () => new Client({ ...options, [key]: " " }, makeLogger()),
      errors.SpreadconnectConfigurationError,
    );
});
it("client initializes the SDK once and preserves typed errors", async () => {
  let calls = 0;
  const error = new errors.SpreadconnectValidationError("invalid");
  const client = new Client(options, makeLogger(), async () => {
    calls++;
    return {
      stocks: {
        get: async () => {
          throw error;
        },
      },
    };
  });
  for (let i = 0; i < 2; i++) await assert.rejects(client.getStockBySku("sku"), (e) => e === error);
  assert.equal(calls, 1);
});
it("client reports SDK initialization failure and can retry initialization", async () => {
  let calls = 0;
  const logger = makeLogger();
  const client = new Client(options, logger, async () => {
    if (++calls === 1) throw "failed";
    return { stocks: { get: async () => fixture("stocks.get") } };
  });
  await assert.rejects(client.getStockBySku("sku"), (e) => e.retryable && e.cause === "failed");
  assert.equal(await client.getStockBySku("sku"), 27);
  assert.equal(logger.calls[0][0], "error");
});
it("client handles absent optional response data and invalid stock", async () => {
  const client = new Client(options, makeLogger(), async () => ({
    subscriptions: { list: async () => ({ status: 204 }) },
    orders: { get_available_shipping_types: async () => ({ status: 204 }) },
    productTypes: { get_size_chart: async () => ({ status: 204 }) },
    stocks: { get: async () => ({ status: 200, data: "27" }) },
  }));
  assert.deepEqual(await client.listWebhooks(), []);
  assert.deepEqual(await client.getShippingTypes("42"), []);
  assert.equal(await client.getProductTypeSizeChart("20"), null);
  assert.equal(await client.getStockBySku("sku"), undefined);
});
it("cancellation retries transient failures, then returns captured success", async () => {
  let calls = 0;
  const client = new Client(options, makeLogger(), async () => ({
    orders: { cancel: async () => (++calls < 3 ? { status: 429 } : fixture("orders.cancel")) },
  }));
  assert.deepEqual(await client.cancelOrderWithRetry("42"), { status: "canceled" });
  assert.equal(calls, 3);
});
for (const status of [400, 401, 403, 409, 422])
  it(`cancellation does not retry permanent ${status}`, async () => {
    let calls = 0;
    const client = new Client(options, makeLogger(), async () => ({
      orders: {
        cancel: async () => {
          calls++;
          return { status };
        },
      },
    }));
    await assert.rejects(client.cancelOrderWithRetry("42"), errors.SpreadconnectNotCancelableError);
    assert.equal(calls, 1);
  });
for (const reason of ["Already CANCELLED", "Order is canceled", "Order already canceled"])
  it(`cancellation accepts ${reason}`, async () => {
    const client = new Client(options, makeLogger(), async () => ({
      orders: { cancel: async () => ({ status: 409, data: { reason } }) },
    }));
    assert.deepEqual(await client.cancelOrderWithRetry("42"), { status: "already_canceled" });
  });
it("error subclasses retain codes, status, cause, and identity", () => {
  const cause = new Error("cause");
  for (const [Type, code] of [
    [errors.SpreadconnectValidationError, "validation_error"],
    [errors.SpreadconnectConfigurationError, "configuration_error"],
    [errors.SpreadconnectNotFoundError, "not_found"],
    [errors.SpreadconnectNotCancelableError, "not_cancelable"],
  ]) {
    const error = new Type("message");
    assert.equal(error.code, code);
    assert.equal(error.retryable, false);
    assert.equal(errors.isSpreadconnectError(error), true);
  }
  assert.equal(new errors.SpreadconnectValidationError("invalid", cause).cause, cause);
  assert.equal(errors.isSpreadconnectError(new Error()), false);
});
it("cancellation waits between retryable errors and honors a single-attempt limit", async () => {
  let calls = 0;
  const client = new Client({ ...options, cancelRetryDelayMs: 1 }, makeLogger(), async () => ({
    orders: {
      cancel: async () => {
        if (++calls === 1) throw new Error("offline");
        return fixture("orders.cancel");
      },
    },
  }));
  assert.deepEqual(await client.cancelOrderWithRetry("42"), { status: "canceled" });
  assert.equal(calls, 2);
  calls = 0;
  await assert.rejects(client.cancelOrderWithRetry("42", 0), (error) => error.retryable);
  assert.equal(calls, 1);
});
