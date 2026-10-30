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
  const mod = load(
    kind === "removed"
      ? "workflows/products/import-article-removed-webhook.js"
      : "workflows/products/sync-article.js",
    overrides,
  );
  const scope = container({ logger, product: productService, spreadconnect: service });
  return {
    calls,
    logger,
    overrides,
    run: async (payload) =>
      kind === "removed"
        ? (await mod.importArticleRemovedWebhookStep.invoke({ payload }, { container: scope }))
            .result
        : mod.syncArticle(payload, scope),
  };
}

for (const event of ["Article.added", "Article.updated"]) {
  it(`${event} creates a missing product using captured article data`, async () => {
    const h = harness("added");
    assert.equal((await h.run(articlePayload(event))).status, "created");
    assert.deepEqual(
      h.calls.map((x) => x[0]),
      ["list", "options", "createProductsWorkflow", "links", "presentation", "inventory"],
    );
    const product = h.calls.find((x) => x[0] === "createProductsWorkflow")[1].input.products[0];
    assert.equal(product.status, "draft");
    assert.deepEqual(product.options, [{ id: "opt", value_ids: ["val"] }]);
  });
  it(`${event} repairs an existing product and completes inventory synchronization`, async () => {
    const h = harness("updated", [{ id: "prod", variants: [], images: [] }]);
    assert.equal((await h.run(articlePayload(event))).status, "updated");
    assert.deepEqual(
      h.calls.map((x) => x[0]),
      ["list", "options", "ensure", "updateProductsWorkflow", "links", "presentation", "inventory"],
    );
  });
}
it("article upsert rejects duplicate external IDs and invalid payloads", async () => {
  await assert.rejects(
    harness("added", [{ id: "a" }, { id: "b" }]).run(articlePayload()),
    /Multiple products/,
  );
  await assert.rejects(harness("added").run({}), /Invalid/);
});
for (const kind of ["added", "updated", "removed"]) {
  it(`${kind} import propagates write failure without later inventory changes`, async () => {
    const h = harness(kind, kind === "added" ? [] : [{ id: "prod", variants: [], images: [] }], {
      fail: true,
    });
    await assert.rejects(h.run(articlePayload(`Article.${kind}`)), /write failed/);
    assert.equal(
      h.calls.some((x) => x[0] === "inventory"),
      false,
    );
  });
}
it("article removal deletes matches and tolerates repeat delivery", async () => {
  const p = { eventType: "Article.removed", data: { pointOfSaleId: 1, articleId: 42 } };
  assert.equal((await harness("removed", [{ id: "prod" }]).run(p)).status, "deleted");
  assert.equal((await harness("removed").run(p)).status, "ignored");
});
