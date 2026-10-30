const assert = require("node:assert/strict");
const { it } = require("node:test");
const path = require("node:path");
const { createHmac } = require("node:crypto");
const {
  root,
  fixture,
  articlePayload,
  makeLogger,
  container,
  load,
} = require("./helpers/plugin.cjs");
const Service = require("../.medusa/server/src/modules/spreadconnect/service.js").default;
function webhookHarness({ fail = false } = {}) {
  const calls = [],
    logger = makeLogger();
  const service = new Service(
    { logger },
    { baseUrl: "https://example.invalid", token: "fixture", webhookSecret: "fixture-secret" },
  );
  const overrides = {
    [path.join(root, "workflows/webhooks/receive-webhook.js")]: {
      receiveSpreadconnectWebhookWorkflow: (scope) => ({
        run: async (input) => {
          calls.push(["workflow", input, scope]);
          if (fail) throw new Error("storage failed");
        },
      }),
    },
  };
  const { POST } = load("api/spreadconnect/webhooks/route.js", overrides);
  const scope = container({ logger, spreadconnect: service });
  return {
    calls,
    logger,
    run: async (body, validSignature = true) => {
      const rawBody = Buffer.from(JSON.stringify(body));
      const signature = createHmac("sha256", "fixture-secret").update(rawBody).digest("base64");
      const res = {
        code: 200,
        status(code) {
          this.code = code;
          return this;
        },
        json(body) {
          calls.push(["response", this.code, body]);
          return this;
        },
      };
      await POST(
        {
          body,
          rawBody,
          scope,
          get: (name) => {
            assert.equal(name, "x-sprd-signature");
            return validSignature ? signature : "invalid";
          },
        },
        res,
      );
      await new Promise((resolve) => setImmediate(resolve));
    },
  };
}
it("webhook rejects invalid signatures without persistence", async () => {
  const h = webhookHarness();
  await h.run(articlePayload(), false);
  assert.deepEqual(h.calls, [["response", 401, { message: "Invalid signature." }]]);
});
for (const event of ["Article.added", "Article.updated", "Article.removed"]) {
  it(`${event} is persisted before acknowledgment`, async () => {
    const h = webhookHarness(),
      payload = articlePayload(event);
    await h.run(payload);
    assert.deepEqual(h.calls[0][1], { input: { payload } });
    assert.deepEqual(h.calls[1], ["response", 202, ["accepted"]]);
  });
}
it("receipt failure prevents acknowledgment", async () => {
  const h = webhookHarness({ fail: true });
  await assert.rejects(h.run(articlePayload()), /storage failed/);
  assert.equal(
    h.calls.some((x) => x[0] === "response"),
    false,
  );
});
for (const [route, method, workflowFile, workflowName, input, result, expected] of [
  [
    "hooks",
    "GET",
    "list-webhooks",
    "listSpreadconnectWebhooksWorkflow",
    {},
    fixture("subscriptions.list").data,
    { subscriptions: fixture("subscriptions.list").data },
  ],
  [
    "hooks/register",
    "POST",
    "register-webhooks",
    "registerSpreadconnectWebhooksWorkflow",
    {},
    [{ status: "success" }],
    { message: "Spreadconnect webhook registration executed", data: [{ status: "success" }] },
  ],
  [
    "hooks/[id]",
    "DELETE",
    "delete-webhook",
    "deleteSpreadconnectWebhookWorkflow",
    { id: "sub" },
    { status: 200 },
    { status: 200 },
  ],
])
  it(`admin ${method} ${route} forwards input, returns results, and propagates errors`, async () => {
    const scope = {},
      received = [];
    let fail = false;
    const handler = load(`api/admin/spreadconnect/${route}/route.js`, {
      [path.join(root, `workflows/webhooks/${workflowFile}.js`)]: {
        [workflowName]: (value) => {
          assert.equal(value, scope);
          return {
            run: async (args) => {
              assert.deepEqual(args, { input });
              if (fail) throw new Error("failed");
              return { result };
            },
          };
        },
      },
    })[method];
    const req = { scope, params: { id: "sub" } },
      res = { json: (body) => received.push(body) };
    await handler(req, res);
    assert.deepEqual(received, [expected]);
    fail = true;
    await assert.rejects(handler(req, res), /failed/);
  });
it("webhook middleware preserves the raw body for signature validation", () => {
  const middleware = load("api/middlewares.js", {
    "@medusajs/framework/http": { defineMiddlewares: (value) => value },
  }).default;
  assert.ok(
    middleware.routes.some(
      (route) =>
        route.matcher === "/spreadconnect/webhooks" && route.bodyParser.preserveRawBody === true,
    ),
  );
});
for (const [file, workflowFile, workflowName, events] of [
  [
    "spreadconnect-product-deleted",
    "products/sync-product-delete",
    "syncProductDeleteToSpreadconnectWorkflow",
    [["product.deleted", { productId: "id" }]],
  ],
  [
    "spreadconnect-order-payment-reconciliation",
    "fulfillment/reconcile-order-payment",
    "reconcileSpreadconnectOrderPaymentWorkflow",
    [
      ["order.placed", { source: "order.placed", order_id: "id" }],
      ["payment.captured", { source: "payment.captured", payment_id: "id" }],
    ],
  ],
])
  it(`${file} dispatches subscribed events and propagates workflow failures`, async () => {
    const calls = [],
      scope = {};
    let fail = false;
    const subscriber = load(`subscribers/${file}.js`, {
      [path.join(root, `workflows/${workflowFile}.js`)]: {
        [workflowName]: (value) => {
          assert.equal(value, scope);
          return {
            run: async (input) => {
              calls.push(input);
              if (fail) throw new Error("failed");
            },
          };
        },
      },
    });
    assert.deepEqual(
      [subscriber.config.event].flat(),
      events.map((x) => x[0]),
    );
    for (const [name, input] of events) {
      await subscriber.default({ event: { name, data: { id: "id" } }, container: scope });
      assert.deepEqual(calls.at(-1), { input });
    }
    if (events.length > 1) {
      await subscriber.default({
        event: { name: "ignored", data: { id: "id" } },
        container: scope,
      });
      assert.equal(calls.length, 2);
    }
    fail = true;
    await assert.rejects(
      subscriber.default({ event: { name: events[0][0], data: { id: "id" } }, container: scope }),
      /failed/,
    );
  });
