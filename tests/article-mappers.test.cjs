const assert = require("node:assert/strict");
const { it } = require("node:test");
const { fixture, articlePayload } = require("./helpers/plugin.cjs");
const m = require("../.medusa/server/src/modules/spreadconnect/mappers/article-added-to-medusa-product.js");
const {
  getSpreadconnectArticleIdFromProduct: articleId,
} = require("../.medusa/server/src/modules/spreadconnect/mappers/medusa-product-to-spreadconnect-article.js");
const guards = require("../.medusa/server/src/modules/spreadconnect/types/webhook.js");
for (const article of [fixture("articles.get").data, ...fixture("articles.list").data.items]) {
  it(`maps captured article ${article.id} without changing prices, stock, or options`, () => {
    const payload = articlePayload("Article.added", article);
    const chart = fixture("productTypes.get_size_chart").data;
    const result = m.mapArticleWebhookToCreateProductInput({
      payload,
      currencyCode: "eur",
      shippingProfileId: "sp_1",
      sizeChartsByProductTypeId: { 20: chart },
    });
    assert.equal(result.title, article.title);
    assert.equal(result.description, article.description);
    assert.equal(result.status, "draft");
    assert.equal(result.external_id, `spreadconnect:article:${article.id}`);
    assert.equal(result.shipping_profile_id, "sp_1");
    assert.deepEqual(
      result.metadata.spreadconnect.size_chart,
      article.variants[0]?.productTypeId === 20 ? chart : null,
    );
    assert.equal(result.variants.length, article.variants.length);
    for (const [index, variant] of article.variants.entries()) {
      const mapped = result.variants[index];
      assert.equal(mapped.sku, variant.sku);
      assert.deepEqual(mapped.prices, [{ currency_code: "eur", amount: variant.d2cPrice }]);
      assert.equal(mapped.metadata.spreadconnect.stock, variant.stock);
      assert.equal(mapped.manage_inventory, true);
      assert.equal(mapped.allow_backorder, false);
      assert.deepEqual(mapped.options, {
        "Product Type": variant.productTypeName,
        Color:
          variant.appearanceName || variant.appearanceColorValue || `Color ${variant.appearanceId}`,
        Size: variant.sizeName,
      });
    }
    assert.deepEqual(
      result.images,
      [...new Set(article.images.map((x) => x.imageUrl))].map((url) => ({ url })),
    );
  });
}
it("updates match normalized SKUs and image URLs and preserve existing handles", () => {
  const payload = articlePayload("Article.updated");
  const a = payload.data.article;
  const result = m.mapArticleWebhookToUpdateProductInput({
    payload,
    currencyCode: "eur",
    existingProduct: {
      id: "prod",
      handle: "custom",
      variants: [{ id: "var", sku: ` ${a.variants[0].sku.toLowerCase()} ` }],
      images: [{ id: "img", url: a.images[0].imageUrl }],
    },
  });
  assert.equal(result.id, "prod");
  assert.equal(Object.hasOwn(result, "handle"), false);
  assert.equal(result.variants[0].id, "var");
  assert.equal(result.variants[0].thumbnail, a.images[0].imageUrl);
  assert.equal(result.images[0].id, "img");
  const fresh = m.mapArticleWebhookToUpdateProductInput({
    payload,
    currencyCode: "usd",
    existingProduct: { id: "prod" },
  });
  assert.equal(fresh.handle, "title-900000001-900000001");
  assert.equal(fresh.variants[0].id, undefined);
});
it("mapping handles missing names, SKUs, prices, stock, and empty variant lists", () => {
  const payload = articlePayload("Article.added", {
    id: 42,
    title: " Ä Special! ",
    variants: [{ id: 7 }, {}],
  });
  const result = m.mapArticleWebhookToCreateProductInput({ payload, currencyCode: "eur" });
  assert.equal(result.handle, "a-special-42");
  assert.equal(result.variants[0].sku, "SC-42-7");
  assert.equal(result.variants[1].sku, "SC-42-1");
  assert.equal(result.variants[0].title, "SC-42-7");
  assert.deepEqual(result.variants[0].options, {
    "Product Type": "Product Type Unknown",
    Color: "Color Unknown",
    Size: "Size Unknown",
  });
  assert.deepEqual(result.variants[0].prices, []);
  assert.equal(result.variants[0].manage_inventory, false);
  assert.equal(result.variants[0].allow_backorder, true);
  assert.equal(result.metadata.spreadconnect.size_chart, null);
  assert.deepEqual(
    m
      .mapArticleWebhookToProductOptions(articlePayload("Article.added", { id: 42, variants: [] }))
      .map((x) => x.values),
    [["Unknown Product Type"], ["Unknown Color"], ["Unknown Size"]],
  );
  const details = m.mapArticleWebhookToUpdateProductDetailsInput(
    articlePayload("Article.added", { id: 42, variants: [] }),
  );
  assert.equal(details.title, "Spreadconnect Article 42");
  assert.equal(details.description, "");
});
it("mapping deduplicates images, resolves image IDs, and keeps the first color metadata", () => {
  const payload = articlePayload();
  const a = payload.data.article;
  a.images.push({ ...a.images[0] }, { id: 2, imageUrl: " " });
  a.variants[0].imageIds.push(a.images[0].id, 999);
  a.variants.push({ ...a.variants[0], appearanceColorValue: "fff", sku: "other" });
  assert.deepEqual(
    m.mapArticleWebhookToVariantImageUrlsBySku(payload)[a.variants[0].sku.toLowerCase()],
    [a.images[0].imageUrl],
  );
  assert.deepEqual(m.mapArticleWebhookToColorOptionValueMetadata(payload).Taupe, {
    spreadconnect: { appearance_id: 1247, hex_code: "#B1A5A0" },
  });
  assert.deepEqual(m.getSpreadconnectProductTypeIdsFromPayload(payload), ["20"]);
  for (const [raw, expected] of [
    ["fff", "#fff"],
    ["abcdef", "#abcdef"],
    ["red", "red"],
    ["", null],
  ]) {
    a.variants = [{ appearanceName: "Color", appearanceColorValue: raw }];
    assert.equal(
      m.mapArticleWebhookToColorOptionValueMetadata(payload).Color.spreadconnect.hex_code,
      expected,
    );
  }
});
it("article ID lookup prefers metadata and falls back to external ID", () => {
  for (const [product, expected] of [
    [
      { metadata: { spreadconnect: { article_id: "42" } }, external_id: "spreadconnect:article:7" },
      42,
    ],
    [{ external_id: "spreadconnect:article:7" }, 7],
    [
      {
        metadata: { spreadconnect: { article_id: "invalid" } },
        external_id: "spreadconnect:article:8",
      },
      8,
    ],
    [{ external_id: "other:7" }, undefined],
    [{ metadata: null }, undefined],
    [{ external_id: "spreadconnect:article:NaN" }, undefined],
  ])
    assert.equal(articleId(product), expected);
});
it("webhook guards accept fixture articles for the correct event only", () => {
  for (const event of ["Article.added", "Article.updated"]) {
    const payload = articlePayload(event);
    assert.equal(guards.isSpreadconnectWebhookEnvelope(payload), true);
    assert.equal(guards.isArticleWebhookPayload(payload), true);
    assert.equal(guards.isArticleAddedWebhookPayload(payload), event === "Article.added");
    assert.equal(guards.isArticleUpdatedWebhookPayload(payload), event === "Article.updated");
  }
  for (const event of [
    "Article.added",
    "Article.updated",
    "Article.removed",
    "Shipment.sent",
    "unknown",
  ]) {
    assert.equal(guards.isArticleWebhookEventType(event), event.startsWith("Article."));
    assert.equal(
      guards.isArticleUpsertWebhookEventType(event),
      ["Article.added", "Article.updated"].includes(event),
    );
  }
});
it("webhook guards reject invalid envelopes and malformed article collections", () => {
  for (const value of [null, [], 1, "event", {}, { eventType: 1 }])
    assert.equal(guards.isSpreadconnectWebhookEnvelope(value), false);
  const invalid = [null, {}, { eventType: "Other" }, { eventType: "Article.added", data: {} }];
  for (const change of [
    (p) => {
      p.data.pointOfSaleId = null;
    },
    (p) => {
      p.data.article.id = "42";
    },
    (p) => {
      p.data.article.variants = {};
    },
    (p) => {
      p.data.article.variants = [null];
    },
    (p) => {
      p.data.article.images = {};
    },
    (p) => {
      p.data.article.images = [null];
    },
  ]) {
    const p = articlePayload();
    change(p);
    invalid.push(p);
  }
  for (const value of invalid) assert.equal(guards.isArticleWebhookPayload(value), false);
});
it("removed webhook supports nested article IDs and numeric string articleId", () => {
  for (const data of [{ article: { id: 42 } }, { articleId: "42" }]) {
    const p = { eventType: "Article.removed", data: { pointOfSaleId: 1, ...data } };
    assert.equal(guards.isArticleRemovedWebhookPayload(p), true);
    assert.equal(guards.getArticleRemovedWebhookArticleId(p), 42);
  }
  for (const p of [
    null,
    {},
    { eventType: "Article.removed", data: { pointOfSaleId: 1, articleId: "bad" } },
    { eventType: "Article.removed", data: { articleId: 1 } },
  ])
    assert.equal(guards.isArticleRemovedWebhookPayload(p), false);
});
it("webhook guard rejects an array containing a primitive image", () => {
  const p = articlePayload();
  p.data.article.images = ["invalid"];
  assert.equal(guards.isArticleWebhookPayload(p), false);
});
