const assert = require("node:assert/strict");
const { it } = require("node:test");
const { fixture, makeLogger } = require("./helpers/plugin.cjs");
const { SpreadconnectClient } = require("../.medusa/server/src/lib/spreadconnect-client.js");
// Replay raw captured bodies through the installed SDK. No network requests leave the test process.
const payload = { state: "NEW", orderItems: [{ sku: "900000001-P20A1247S1", quantity: 1 }] };
const subscription = {
  eventType: "Article.added",
  url: "https://example.invalid/hooks",
  secret: "fixture-secret",
};
for (const [method, args, httpMethod, endpoint, name, body, expected] of [
  ["createOrder", [payload], "POST", "/orders", "orders.create", payload],
  ["updateOrder", ["42", payload], "PUT", "/orders/42", "orders.update", payload],
  [
    "getShippingTypes",
    ["42"],
    "GET",
    "/orders/42/shippingTypes",
    "orders.get_available_shipping_types",
  ],
  [
    "setShippingType",
    ["42", "type"],
    "POST",
    "/orders/42/shippingType",
    "orders.set_shipping_type",
    { id: "type" },
  ],
  ["confirmOrder", ["42"], "POST", "/orders/42/confirm", "orders.confirm"],
  [
    "cancelOrder",
    ["42"],
    "POST",
    "/orders/42/cancel",
    "orders.cancel",
    undefined,
    { status: "canceled" },
  ],
  ["listWebhooks", [], "GET", "/subscriptions", "subscriptions.list"],
  ["createWebhook", [subscription], "POST", "/subscriptions", "subscriptions.create", subscription],
  ["deleteWebhook", ["sub"], "DELETE", "/subscriptions/sub", "subscriptions.delete"],
  ["deleteArticle", [42], "DELETE", "/articles/42", "articles.delete", undefined, "deleted"],
  ["getStockBySku", ["SKU"], "GET", "/stock/SKU", "stocks.get"],
  [
    "getProductTypeSizeChart",
    ["20"],
    "GET",
    "/productTypes/20/size-chart",
    "productTypes.get_size_chart",
  ],
])
  it(`installed SDK replays ${name} through ${method}`, async (t) => {
    const response = fixture(name);
    const fetch = t.mock.method(globalThis, "fetch", async (url, options) => {
      assert.equal(url, `https://example.invalid${endpoint}`);
      assert.equal(options.method, httpMethod);
      assert.equal(options.headers["X-SPOD-ACCESS-TOKEN"], "fixture-token");
      assert.equal(options.body, body === undefined ? undefined : JSON.stringify(body));
      return new Response(response.rawBody, { status: response.status });
    });
    const client = new SpreadconnectClient(
      { baseUrl: " https://example.invalid ", token: " fixture-token " },
      makeLogger(),
    );
    const result = await client[method](...args);
    const returnsVoid = [
      "createWebhook",
      "deleteWebhook",
      "setShippingType",
      "confirmOrder",
    ].includes(method);
    assert.deepEqual(result, expected ?? (returnsVoid ? undefined : response.data));
    assert.equal(fetch.mock.callCount(), 1);
  });
it("captured fixture bodies agree with parsed data", () => {
  const fs = require("node:fs");
  const path = require("node:path");
  for (const file of fs.readdirSync(path.join(__dirname, "fixtures/spreadconnect"))) {
    if (!file.endsWith(".json") || file === "manifest.json") continue;
    const response = fixture(file.replace(/\.json$/, ""));
    if (response.rawBody) assert.deepEqual(JSON.parse(response.rawBody), response.data, file);
  }
});
