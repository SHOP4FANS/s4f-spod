const assert = require("node:assert/strict");
const { it } = require("node:test");
const { createHmac } = require("node:crypto");
const { fixture, makeLogger } = require("./helpers/plugin.cjs");
const Service = require("../.medusa/server/src/modules/spreadconnect/service.js").default;
const options = {
  baseUrl: "https://example.invalid",
  token: "fixture-token",
  medusaUrl: "https://example.invalid/hooks",
  webhookSecret: "fixture-secret",
  defaultStockLocationId: " loc ",
};
function service(client = {}, extra = {}) {
  const s = new Service({ logger: makeLogger() }, { ...options, ...extra });
  s.client_ = client;
  return s;
}
it("service verifies HMAC over exact raw bytes and rejects changed bodies and signatures", () => {
  const body = Buffer.from('{"eventType":"Article.added"}');
  const signature = createHmac("sha256", options.webhookSecret).update(body).digest("base64");
  const s = service();
  assert.equal(s.verifyWebhookSignature(body, ` ${signature} `), true);
  for (const invalid of [undefined, "", "short", "x".repeat(signature.length)])
    assert.equal(s.verifyWebhookSignature(body, invalid), false);
  assert.equal(s.verifyWebhookSignature(Buffer.concat([body, Buffer.from(" ")]), signature), false);
  assert.equal(service({}, { webhookSecret: "" }).verifyWebhookSignature(body, signature), false);
});
it("service resolves configuration defaults, whitespace, and environment fallback", () => {
  assert.equal(service().getDefaultCurrencyCode(), "eur");
  assert.equal(service({}, { defaultCurrencyCode: " USD " }).getDefaultCurrencyCode(), "usd");
  assert.equal(service().getDefaultStockLocationId(), "loc");
  assert.throws(
    () => service({}, { defaultStockLocationId: " " }).getDefaultStockLocationId(),
    /must be configured/,
  );
  assert.equal(service().getFulfillmentProviderId(), "spreadconnect_spreadconnect");
  assert.equal(
    service({}, { fulfillmentProviderId: " custom " }).getFulfillmentProviderId(),
    "custom",
  );
  const previous = process.env.SPREADCONNECT_SHIPPING_PROFILE_ID;
  try {
    delete process.env.SPREADCONNECT_SHIPPING_PROFILE_ID;
    assert.equal(service().getShippingProfileId(), undefined);
    process.env.SPREADCONNECT_SHIPPING_PROFILE_ID = " env ";
    assert.equal(service().getShippingProfileId(), "env");
    assert.equal(
      service({}, { shippingProfileId: " configured " }).getShippingProfileId(),
      "configured",
    );
  } finally {
    if (previous === undefined) delete process.env.SPREADCONNECT_SHIPPING_PROFILE_ID;
    else process.env.SPREADCONNECT_SHIPPING_PROFILE_ID = previous;
  }
});
it("service returns subscriptions and propagates listing failures", async () => {
  assert.deepEqual(
    await service({ listWebhooks: async () => fixture("subscriptions.list").data }).listWebhooks(),
    fixture("subscriptions.list").data,
  );
  await assert.rejects(
    service({
      listWebhooks: async () => {
        throw new Error("offline");
      },
    }).listWebhooks(),
    /offline/,
  );
});
it("service delegates webhook removal and propagates failures", async () => {
  assert.equal(
    await service({ deleteWebhook: async () => undefined }).removeWebhook("sub"),
    undefined,
  );
  await assert.rejects(
    service({
      deleteWebhook: async () => {
        throw new Error("offline");
      },
    }).removeWebhook("sub"),
    /offline/,
  );
});
for (const status of ["deleted", "not_found"])
  it(`service maps article deletion ${status}`, async () => {
    const result = await service({
      deleteArticle: async (id) => {
        assert.equal(id, 42);
        return status;
      },
    }).deleteArticle(42);
    assert.equal(result, status);
  });
it("service propagates article deletion failures", async () => {
  await assert.rejects(
    service({
      deleteArticle: async () => {
        throw new Error("offline");
      },
    }).deleteArticle(42),
    /offline/,
  );
});
for (const [method, arg, normalized, empty, fallback, value] of [
  ["getProductTypeSizeChart", 20, "20", " ", null, fixture("productTypes.get_size_chart").data],
]) {
  it(`service ${method} normalizes input and safely handles missing data`, async () => {
    let calls = 0;
    const s = service({
      [method]: async (input) => {
        calls++;
        assert.equal(input, normalized);
        return value;
      },
    });
    assert.deepEqual(await s[method](arg), value);
    assert.equal(await s[method](empty), fallback);
    assert.equal(calls, 1);
    assert.equal(
      await service({
        [method]: async () => {
          throw new Error("offline");
        },
      })[method](arg),
      fallback,
    );
  });
}
for (const [method, clientMethod, args, returns] of [
  ["createOrder", "createOrder", [{}], true],

  ["cancelOrder", "cancelOrderWithRetry", ["42"], false],
])
  it(`service forwards ${method} and propagates failures`, async () => {
    const s = service({
      [clientMethod]: async (...received) => {
        assert.deepEqual(received, method === "cancelOrder" ? ["42", 3] : args);
        return "result";
      },
    });
    assert.equal(await s[method](...args), returns ? "result" : undefined);
    await assert.rejects(
      service({
        [clientMethod]: async () => {
          throw new Error("offline");
        },
      })[method](...args),
      /offline/,
    );
  });
