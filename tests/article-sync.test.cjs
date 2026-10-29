const assert = require("node:assert/strict");
const { it } = require("node:test");
const { fixture, articlePayload, makeLogger, container, load } = require("./helpers/plugin.cjs");
const {
  resolveArticleWebhookVariantStocks: stocks,
} = require("../.medusa/server/src/workflows/spreadconnect/resolve-article-variant-stocks.js");
const {
  resolveArticleSizeCharts: charts,
} = require("../.medusa/server/src/workflows/spreadconnect/resolve-article-size-charts.js");
const {
  syncSpreadconnectProductPresentation: presentation,
} = require("../.medusa/server/src/workflows/spreadconnect/sync-article-presentation.js");
const options = require("../.medusa/server/src/workflows/spreadconnect/resolve-global-product-options.js");
it("stock resolution preserves finite stock, converts numeric strings, fetches missing stock, and does not mutate input", async () => {
  const p = articlePayload();
  p.data.article.variants = [
    { id: 1, stock: 0 },
    { id: 2, stock: "12" },
    { id: 3, sku: " SKU " },
    { stock: Infinity },
  ];
  const before = structuredClone(p);
  const calls = [];
  const logger = makeLogger();
  const result = await stocks({
    payload: p,
    logger,
    spreadconnectService: {
      getStockBySku: async (sku) => {
        calls.push(sku);
        return sku === "SKU" ? fixture("stocks.get").data : undefined;
      },
    },
  });
  assert.deepEqual(
    result.data.article.variants.map((x) => x.stock),
    [0, 12, 27, Infinity],
  );
  assert.deepEqual(calls, ["SKU", "SC-900000001-3"]);
  assert.deepEqual(p, before);
  assert.equal(logger.calls.filter((x) => x[0] === "warn").length, 1);
});
it("size chart resolution fetches each product type once and records missing charts", async () => {
  const p = articlePayload();
  p.data.article.variants.push({ productTypeId: 20 }, { productTypeId: 99 }, {});
  const calls = [],
    logger = makeLogger(),
    chart = fixture("productTypes.get_size_chart").data;
  assert.deepEqual(
    await charts({
      payload: p,
      logger,
      spreadconnectService: {
        getProductTypeSizeChart: async (id) => {
          calls.push(id);
          return id === "20" ? chart : null;
        },
      },
    }),
    { 20: chart, 99: null },
  );
  assert.deepEqual(calls, ["20", "99"]);
  assert.equal(logger.calls.length, 1);
});
function inventoryHarness(variants, locations = [{ id: "loc" }]) {
  const calls = [],
    logger = makeLogger();
  const record = (name) => async (input) => {
    calls.push([name, input]);
    return { id: "inventory_new" };
  };
  const services = {
    logger,
    query: {
      graph: async (input) => {
        assert.equal(input.entity, "product_variant");
        assert.deepEqual(input.filters, { product_id: "prod" });
        return { data: variants };
      },
    },
    stock_location: {
      listStockLocations: async (filters) => {
        assert.deepEqual(filters, { id: ["loc"] });
        return locations;
      },
    },
    inventory: {
      createInventoryItems: record("item"),
      createInventoryLevels: record("create"),
      updateInventoryLevels: record("update"),
    },
  };
  const fn = load("workflows/spreadconnect/sync-article-inventory.js", {
    "@medusajs/medusa/core-flows": { createLinksWorkflow: () => ({ run: record("link") }) },
  }).syncSpreadconnectVariantInventory;
  return {
    calls,
    logger,
    run: (payload) =>
      fn({ payload, productId: "prod", defaultStockLocationId: "loc" }, container(services)),
  };
}
it("inventory creates and links an item before creating its location level", async () => {
  const p = articlePayload(),
    variant = p.data.article.variants[0];
  const h = inventoryHarness([{ id: "var", sku: variant.sku, title: "Hoodie" }]);
  await h.run(p);
  assert.deepEqual(h.calls, [
    ["item", { sku: variant.sku, title: "Hoodie", description: "Hoodie", requires_shipping: true }],
    [
      "link",
      {
        input: [
          {
            product: { variant_id: "var" },
            inventory: { inventory_item_id: "inventory_new" },
            data: { required_quantity: 1 },
          },
        ],
      },
    ],
    ["create", { inventory_item_id: "inventory_new", location_id: "loc", stocked_quantity: 27 }],
  ]);
});
for (const existing of [true, false])
  it(`inventory ${existing ? "updates an existing" : "creates a missing"} location level and preserves zero stock`, async () => {
    const p = articlePayload();
    p.data.article.variants[0].stock = 0;
    const h = inventoryHarness([
      {
        id: "var",
        sku: ` ${p.data.article.variants[0].sku.toLowerCase()} `,
        inventory_items: [
          {
            inventory: {
              id: "inv",
              location_levels: [{ location_id: existing ? "loc" : "other" }],
            },
          },
        ],
      },
    ]);
    await h.run(p);
    assert.deepEqual(h.calls, [
      [
        existing ? "update" : "create",
        { inventory_item_id: "inv", location_id: "loc", stocked_quantity: 0 },
      ],
    ]);
  });
it("inventory rejects missing locations and skips unknown stock and unmatched variants", async () => {
  await assert.rejects(inventoryHarness([], []).run(articlePayload()), /was not found/);
  const p = articlePayload();
  p.data.article.variants.push({ id: 2, stock: NaN });
  const h = inventoryHarness([]);
  await h.run(p);
  assert.deepEqual(h.calls, []);
  assert.equal(h.logger.calls.length, 1);
});
it("presentation replaces stale image links, updates thumbnails, and preserves unrelated metadata", async () => {
  const p = articlePayload(),
    calls = [];
  const url = p.data.article.images[0].imageUrl;
  const product = {
    id: "prod",
    images: [{ id: "new", url }],
    variants: [
      { id: "var", sku: p.data.article.variants[0].sku, thumbnail: "old", images: [{ id: "old" }] },
    ],
    options: [
      {
        title: "Color",
        values: [
          { id: "color", value: "Taupe", metadata: { custom: "keep" } },
          { id: "other", value: "Other" },
        ],
      },
    ],
  };
  const service = { listProducts: async () => [product] };
  for (const name of [
    "removeImageFromVariant",
    "addImageToVariant",
    "updateProductVariants",
    "updateProductOptionValues",
  ])
    service[name] = async (...args) => calls.push([name, ...args]);
  await presentation({ payload: p, productId: "prod" }, service, makeLogger());
  assert.deepEqual(calls, [
    ["removeImageFromVariant", [{ image_id: "old", variant_id: "var" }]],
    ["addImageToVariant", [{ image_id: "new", variant_id: "var" }]],
    ["updateProductVariants", "var", { thumbnail: url }],
    [
      "updateProductOptionValues",
      "color",
      { metadata: { custom: "keep", spreadconnect: { appearance_id: 1247, hex_code: "#B1A5A0" } } },
    ],
  ]);
});
it("presentation performs no writes for unchanged data or a missing product", async () => {
  const p = articlePayload(),
    url = p.data.article.images[0].imageUrl;
  const logger = makeLogger();
  const service = {
    listProducts: async () => [
      {
        images: [{ id: "img", url }],
        variants: [
          {
            id: "var",
            sku: p.data.article.variants[0].sku,
            images: [{ id: "img" }],
            thumbnail: url,
          },
        ],
      },
    ],
  };
  await presentation({ payload: p, productId: "prod" }, service, logger);
  await presentation(
    { payload: p, productId: "missing" },
    { listProducts: async () => [] },
    logger,
  );
  assert.equal(logger.calls.length, 1);
});
it("presentation clears obsolete thumbnails and links", async () => {
  const calls = [];
  await presentation(
    { payload: articlePayload(), productId: "prod" },
    {
      listProducts: async () => [
        { variants: [{ id: "old", sku: "removed", thumbnail: "url", images: [{ id: "img" }] }] },
      ],
      removeImageFromVariant: async (x) => calls.push(x),
      updateProductVariants: async (...x) => calls.push(x),
    },
    makeLogger(),
  );
  assert.deepEqual(calls, [[{ image_id: "img", variant_id: "old" }], ["old", { thumbnail: null }]]);
});
it("global options trim and deduplicate values and fail when persisted values remain missing", async () => {
  const received = [];
  const service = {
    listProductOptions: async () => [],
    createProductOptions: async (x) => {
      received.push(x);
      return { id: "opt" };
    },
    retrieveProductOption: async () => ({ id: "opt", title: "Size", values: [] }),
  };
  await assert.rejects(
    options.resolveGlobalProductOptions({
      options: [{ title: "Size", values: [" M ", "M", " "], metadata: { custom: true } }],
      productModuleService: service,
      logger: makeLogger(),
    }),
    /Unable to resolve.*M/,
  );
  assert.deepEqual(received[0].values, ["M"]);
  assert.equal(received[0].metadata.custom, true);
});
for (const fn of [
  options.ensureProductGlobalOptionValueLinks,
  options.syncProductGlobalOptionValueLinks,
])
  it(`${fn.name} skips missing products, missing options, and unchanged values`, async () => {
    for (const products of [
      [],
      [{ options: [] }],
      [{ options: [{ id: "opt", values: [{ id: "val" }] }] }],
    ])
      await fn({
        productId: "prod",
        options: [{ id: "opt", value_ids: ["val"] }],
        productModuleService: { listProducts: async () => products },
      });
  });
