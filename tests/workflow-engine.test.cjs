const assert = require("node:assert/strict");
const { it } = require("node:test");
const { createMedusaContainer } = require("@medusajs/framework/utils");
const {
  createStep,
  createWorkflow,
  StepResponse,
  WorkflowResponse,
} = require("@medusajs/framework/workflows-sdk");
const { acquireLockStep, releaseLockStep } = require("@medusajs/medusa/core-flows");
const { load, fixture, articlePayload, makeLogger } = require("./helpers/plugin.cjs");
const scope = (services) => {
  const c = createMedusaContainer();
  for (const [name, value] of Object.entries({ logger: makeLogger(), ...services }))
    c.register(name, { resolve: () => value });
  return c;
};
it("native workflow runner executes webhook listing, registration, and removal", async () => {
  const records = fixture("subscriptions.list").data;
  const c = scope({
    spreadconnect: {
      listWebhooks: async () => records,
      registerWebhooks: async () => [{ status: "success" }],
      removeWebhook: async (id) => ({ status: 200, message: id }),
    },
  });
  for (const [file, name, input, result] of [
    ["list-webhooks", "listSpreadconnectWebhooksWorkflow", {}, records],
    ["register-webhooks", "registerSpreadconnectWebhooksWorkflow", {}, [{ status: "success" }]],
    [
      "delete-webhook",
      "deleteSpreadconnectWebhookWorkflow",
      { id: "sub" },
      { status: 200, message: "sub" },
    ],
  ])
    assert.deepEqual(
      (await load(`workflows/spreadconnect/${file}.js`)[name](c).run({ input })).result,
      result,
    );
});
it("native article workflows execute skip paths and reverse deletion", async () => {
  const service = {
    getDefaultCurrencyCode: () => "eur",
    getShippingProfileId: () => undefined,
    getDefaultStockLocationId: () => "loc",
    getProductTypeSizeChart: async () => null,
    deleteArticle: async (id) => ({ status: "deleted", articleId: id }),
  };
  const c = scope({
    spreadconnect: service,
    product: {
      listProducts: async () => [{ id: "prod" }],
      retrieveProduct: async () => ({ external_id: "spreadconnect:article:42" }),
    },
  });
  const added = load(
    "workflows/spreadconnect/import-article-added-webhook.js",
  ).importArticleAddedWebhookWorkflow;
  assert.equal(
    (await added(c).run({ input: { payload: articlePayload() } })).result.status,
    "ignored",
  );
  c.register("product", { resolve: () => ({ listProducts: async () => [] }) });
  for (const [kind, name] of [
    ["updated", "importArticleUpdatedWebhookWorkflow"],
    ["removed", "importArticleRemovedWebhookWorkflow"],
  ]) {
    const workflow = load(`workflows/spreadconnect/import-article-${kind}-webhook.js`)[name];
    assert.equal(
      (await workflow(c).run({ input: { payload: articlePayload(`Article.${kind}`) } })).result
        .status,
      "ignored",
    );
  }
  c.register("product", {
    resolve: () => ({ retrieveProduct: async () => ({ external_id: "spreadconnect:article:42" }) }),
  });
  assert.deepEqual(
    (
      await load("workflows/spreadconnect/sync-product-delete.js")
        .syncProductDeleteToSpreadconnectWorkflow(c)
        .run({ input: { productId: "prod" } })
    ).result,
    { status: "deleted", articleId: 42, productId: "prod" },
  );
});
// Only the final Medusa fulfillment operation is replaced. The plugin workflow, steps,
// transforms, conditions, and Medusa lock steps run through the actual workflow engine.
const fulfillStep = createStep(
  "test-captured-spreadconnect-fulfillment",
  async (input, { container }) => {
    const state = container.resolve("testState");
    state.calls.push(["fulfill", input]);
    if (state.fail) throw new Error("fulfillment failed");
    state.fulfilled = true;
    return new StepResponse({ id: "fulfillment" });
  },
);
const fulfillment = createWorkflow("test-create-spreadconnect-fulfillment", function (input) {
  return new WorkflowResponse(fulfillStep(input));
});
const reconcile = load("workflows/spreadconnect-fulfillment/reconcile-order-payment.js", {
  "@medusajs/medusa/core-flows": {
    acquireLockStep,
    releaseLockStep,
    createOrderFulfillmentWorkflow: fulfillment,
  },
}).reconcileSpreadconnectOrderPaymentWorkflow;
function reconciliationScope({ paid = true, missing = false, fail = false } = {}) {
  const state = { calls: [], fulfilled: false, fail };
  const c = scope({
    testState: state,
    spreadconnect: { getFulfillmentProviderId: () => "provider" },
    locking: {
      acquire: async (key, options) => state.calls.push(["acquire", key, options.expire]),
      release: async (keys) => {
        state.calls.push(["release", keys]);
        return true;
      },
    },
    query: {
      graph: async ({ entity }) => {
        if (entity === "order")
          return {
            data: missing
              ? []
              : [
                  {
                    id: "order",
                    payment_collections: [{ id: "pc" }],
                    shipping_methods: [{ shipping_option_id: "option" }],
                    items: [
                      {
                        id: "item",
                        quantity: 2,
                        requires_shipping: true,
                        variant: { product: { shipping_profile: { id: "profile" } } },
                      },
                    ],
                    fulfillments: state.fulfilled
                      ? [
                          {
                            id: "fulfillment",
                            provider_id: "provider",
                            items: [{ line_item_id: "item", quantity: 2 }],
                          },
                        ]
                      : [],
                  },
                ],
          };
        if (entity === "payment_collection")
          return {
            data: [
              {
                id: "pc",
                status: paid ? "completed" : "authorized",
                amount: 39.99,
                captured_amount: paid ? 39.99 : 0,
              },
            ],
          };
        if (entity === "shipping_option")
          return {
            data: [{ id: "option", provider_id: "provider", shipping_profile_id: "profile" }],
          };
        throw new Error(`Unexpected query: ${entity}`);
      },
    },
  });
  return {
    state,
    c,
    run: () => reconcile(c).run({ input: { source: "order.placed", order_id: "order" } }),
  };
}
it("native reconciliation locks before fulfillment, releases after success, and prevents repeat fulfillment", async () => {
  const h = reconciliationScope();
  const first = await h.run();
  assert.equal(first.result.prepared.eligible, true);
  assert.deepEqual(h.state.calls, [
    ["acquire", "spreadconnect:order-fulfillment:order", 300],
    [
      "fulfill",
      { order_id: "order", shipping_option_id: "option", items: [{ id: "item", quantity: 2 }] },
    ],
    ["release", ["spreadconnect:order-fulfillment:order"]],
  ]);
  const second = await h.run();
  assert.equal(second.result.prepared.reason, "already_fulfilled");
  assert.equal(h.state.calls.filter((x) => x[0] === "fulfill").length, 1);
});
it("native reconciliation skips fulfillment for unpaid orders and unresolved targets", async () => {
  const unpaid = reconciliationScope({ paid: false });
  assert.equal((await unpaid.run()).result.prepared.reason, "payment_not_fully_captured");
  assert.deepEqual(
    unpaid.state.calls.map((x) => x[0]),
    ["acquire", "release"],
  );
  const missing = reconciliationScope({ missing: true });
  assert.equal((await missing.run()).result.target.reason, "order_not_found");
  assert.deepEqual(missing.state.calls, []);
});
it("native reconciliation compensates the acquired lock after fulfillment fails", async () => {
  const h = reconciliationScope({ fail: true });
  await assert.rejects(h.run(), (error) => error.message === "fulfillment failed");
  assert.deepEqual(
    h.state.calls.map((x) => x[0]),
    ["acquire", "fulfill", "release"],
  );
  assert.deepEqual(h.state.calls.at(-1)[1], ["spreadconnect:order-fulfillment:order"]);
});
it("module entry points register the expected service and fulfillment provider", () => {
  const mod = require("../.medusa/server/src/modules/spreadconnect/index.js");
  const provider =
    require("../.medusa/server/src/providers/spreadconnect-fulfillment/index.js").default;
  assert.equal(mod.SPREADCONNECT_MODULE, "spreadconnect");
  assert.equal(
    mod.default.service,
    require("../.medusa/server/src/modules/spreadconnect/service.js").default,
  );
  assert.equal(provider.module, "fulfillment");
  assert.equal(provider.services[0].identifier, "spreadconnect");
});
