const assert = require("node:assert/strict");
const { it } = require("node:test");
const {
  articlePayload,
  fixture,
  makeLogger,
  container,
  load,
  workflowSdk,
} = require("./helpers/plugin.cjs");
function harness(kind, products = [], { fail = false, result = [{ id: "prod" }] } = {}) {
  const calls = [],
    logger = makeLogger();
  const record =
    (name) =>
    async (...args) => {
      calls.push([name, ...args]);
    };
  const service = {
    getDefaultCurrencyCode: () => "eur",
    getDefaultStockLocationId: () => "loc",
    getShippingProfileId: () => "profile",
    getProductTypeSizeChart: async () => fixture("productTypes.get_size_chart").data,
    getStockBySku: async () => 27,
  };
  const productService = {
    listProducts: async (...args) => {
      calls.push(["list", ...args]);
      return products;
    },
    updateProducts: record("details"),
  };
  const overrides = {
    "@medusajs/framework/workflows-sdk": workflowSdk,
    "@medusajs/medusa/core-flows": Object.fromEntries(
      ["createProductsWorkflow", "updateProductsWorkflow", "deleteProductsWorkflow"].map((name) => [
        name,
        () => ({
          run: async (input) => {
            calls.push([name, input]);
            if (fail) throw new Error("write failed");
            return { result };
          },
        }),
      ]),
    ),
    "./resolve-global-product-options.js": {
      resolveGlobalProductOptions: async (input) => {
        calls.push(["options", input.options]);
        return [{ id: "opt", value_ids: ["val"] }];
      },
      toCreateProductOptionLinks: (opts) => opts.map(({ id, value_ids }) => ({ id, value_ids })),
      toProductOptionIds: (opts) => opts.map((x) => x.id),
      ensureProductGlobalOptionValueLinks: record("ensure"),
      syncProductGlobalOptionValueLinks: record("links"),
    },
    "./sync-article-presentation.js": {
      syncSpreadconnectProductPresentation: record("presentation"),
    },
    "./sync-article-inventory.js": { syncSpreadconnectVariantInventory: record("inventory") },
  };
  const mod = load(`workflows/spreadconnect/import-article-${kind}-webhook.js`, overrides);
  const step = mod[`importArticle${kind[0].toUpperCase() + kind.slice(1)}WebhookStep`];
  const scope = container({ logger, product: productService, spreadconnect: service });
  return {
    calls,
    logger,
    overrides,
    run: async (payload) => (await step.invoke({ payload }, { container: scope })).result,
  };
}
for (const kind of ["added", "updated", "removed"]) {
  it(`${kind} import rejects invalid data and ignores unrelated events`, async () => {
    const h = harness(kind);
    await assert.rejects(h.run(null), /Invalid Spreadconnect/);
    await assert.rejects(h.run({ eventType: `Article.${kind}`, data: {} }), /Invalid Article/);
    assert.deepEqual(await h.run({ eventType: "Shipment.sent" }), {
      status: "ignored",
      eventType: "Shipment.sent",
    });
    assert.deepEqual(h.calls, []);
  });
}
it("added import creates mapped products with global option links, then syncs presentation and inventory", async () => {
  const h = harness("added");
  const result = await h.run(articlePayload());
  assert.deepEqual(result, {
    status: "created",
    productId: "prod",
    externalId: "spreadconnect:article:900000001",
  });
  const input = h.calls.find((x) => x[0] === "createProductsWorkflow")[1].input.products[0];
  assert.deepEqual(input.options, [{ id: "opt", value_ids: ["val"] }]);
  assert.equal(input.shipping_profile_id, "profile");
  assert.equal(input.variants[0].prices[0].amount, 39.99);
  assert.deepEqual(
    h.calls.map((x) => x[0]),
    ["list", "options", "createProductsWorkflow", "presentation", "inventory"],
  );
  assert.equal(h.calls.at(-1)[1].defaultStockLocationId, "loc");
});
it("added import ignores an existing product without writes", async () => {
  const h = harness("added", [{ id: "existing" }]);
  assert.equal((await h.run(articlePayload())).status, "ignored");
  assert.deepEqual(
    h.calls.map((x) => x[0]),
    ["list"],
  );
});
it("updated import ignores missing products", async () => {
  const h = harness("updated");
  assert.equal((await h.run(articlePayload("Article.updated"))).status, "ignored");
  assert.deepEqual(
    h.calls.map((x) => x[0]),
    ["list"],
  );
});
it("updated import updates the first match, prepares value links before update, and syncs after update", async () => {
  const h = harness("updated", [
    { id: "prod", handle: "keep", variants: [], images: [] },
    { id: "duplicate" },
  ]);
  assert.equal((await h.run(articlePayload("Article.updated"))).status, "updated");
  assert.deepEqual(
    h.calls.map((x) => x[0]),
    [
      "list",
      "options",
      "ensure",
      "updateProductsWorkflow",
      "links",
      "details",
      "presentation",
      "inventory",
    ],
  );
  const input = h.calls.find((x) => x[0] === "updateProductsWorkflow")[1].input.products[0];
  assert.deepEqual(input.option_ids, ["opt"]);
  assert.equal(input.id, "prod");
  assert.equal(Object.hasOwn(input, "handle"), false);
  assert.equal(h.logger.calls.filter((x) => x[0] === "warn").length, 1);
});
it("removed import deletes all matching products and ignores repeat removal", async () => {
  const payload = { eventType: "Article.removed", data: { pointOfSaleId: 1, articleId: "42" } };
  const h = harness("removed", [{ id: "one" }, { id: "two" }]);
  assert.deepEqual(await h.run(payload), {
    status: "deleted",
    externalId: "spreadconnect:article:42",
    productIds: ["one", "two"],
  });
  assert.deepEqual(h.calls[1], ["deleteProductsWorkflow", { input: { ids: ["one", "two"] } }]);
  assert.equal(h.logger.calls[0][0], "warn");
  assert.equal((await harness("removed").run(payload)).status, "ignored");
});
function deletion(product, result = { status: "deleted", articleId: 42 }) {
  const calls = [];
  const step = load("workflows/spreadconnect/sync-product-delete.js", {
    "@medusajs/framework/workflows-sdk": workflowSdk,
  }).syncProductDeleteToSpreadconnectStep;
  const scope = container({
    logger: makeLogger(),
    product: {
      retrieveProduct: async (...args) => {
        calls.push(args);
        if (product instanceof Error) throw product;
        return product;
      },
    },
    spreadconnect: {
      deleteArticle: async (id) => {
        calls.push(id);
        if (result instanceof Error) throw result;
        return result;
      },
    },
  });
  return {
    calls,
    run: async () => (await step.invoke({ productId: "prod" }, { container: scope })).result,
  };
}
it("product deletion reads soft-deleted products and deletes the linked article", async () => {
  const h = deletion({ external_id: "spreadconnect:article:42" });
  assert.deepEqual(await h.run(), { status: "deleted", articleId: 42, productId: "prod" });
  assert.deepEqual(h.calls, [["prod", { withDeleted: true }], 42]);
});
it("product deletion skips missing or unrelated products and propagates external failures", async () => {
  assert.equal((await deletion(new Error("missing")).run()).reason, "product_not_found");
  assert.equal((await deletion({}).run()).reason, "missing_spreadconnect_article_id");
  await assert.rejects(
    deletion({ external_id: "spreadconnect:article:42" }, new Error("offline")).run(),
    /offline/,
  );
  assert.equal(
    (
      await deletion(
        { external_id: "spreadconnect:article:42" },
        { status: "not_found", articleId: 42, responseStatus: 404 },
      ).run()
    ).status,
    "not_found",
  );
});
for (const [file, exportName, method, input, response] of [
  ["list-webhooks", "listWebhooksStep", "listWebhooks", {}, fixture("subscriptions.list").data],
  [
    "register-webhooks",
    "registerWebhooksStep",
    "registerWebhooks",
    {},
    [{ event: "Article.added", status: "success" }],
  ],
  [
    "delete-webhook",
    "removeWebhookStep",
    "removeWebhook",
    { id: "sub" },
    { status: 200, message: "removed" },
  ],
])
  it(`${file} step returns service results and propagates errors`, async () => {
    const step = load(`workflows/spreadconnect/${file}.js`, {
      "@medusajs/framework/workflows-sdk": workflowSdk,
    })[exportName];
    const scope = container({
      spreadconnect: {
        [method]: async (...args) => {
          assert.deepEqual(args, method === "removeWebhook" ? ["sub"] : []);
          return response;
        },
      },
    });
    assert.deepEqual((await step.invoke(input, { container: scope })).result, response);
    await assert.rejects(
      step.invoke(input, {
        container: container({
          spreadconnect: {
            [method]: async () => {
              throw new Error("offline");
            },
          },
        }),
      }),
      /offline/,
    );
    if (method === "removeWebhook")
      await assert.rejects(
        step.invoke(input, {
          container: container({
            spreadconnect: { removeWebhook: async () => ({ status: 500, message: "failed" }) },
          }),
        }),
        /failed/,
      );
  });
for (const kind of ["added", "updated", "removed"])
  it(`${kind} import propagates write failures and stops later synchronization`, async () => {
    const h = harness(kind, kind === "added" ? [] : [{ id: "prod", variants: [], images: [] }], {
      fail: true,
    });
    await assert.rejects(h.run(articlePayload(`Article.${kind}`)), /write failed/);
    assert.equal(
      h.calls.some((x) => ["presentation", "inventory", "details", "links"].includes(x[0])),
      false,
    );
  });
it("updated import uses the existing product ID when the update returns no product", async () => {
  const h = harness("updated", [{ id: "existing", variants: [], images: [] }], { result: [] });
  assert.equal((await h.run(articlePayload("Article.updated"))).productId, "existing");
  assert.equal(h.calls.find((x) => x[0] === "inventory")[1].productId, "existing");
});
it("added import skips dependent synchronization when creation returns no product ID", async () => {
  const h = harness("added", [], { result: [] });
  const result = await h.run(articlePayload());
  assert.equal(result.productId, undefined);
  assert.equal(
    h.calls.some((x) => ["presentation", "inventory"].includes(x[0])),
    false,
  );
});
