const assert = require("node:assert/strict");
const { describe, it } = require("node:test");

const {
  ensureProductGlobalOptionValueLinks,
  resolveGlobalProductOptions,
  syncProductGlobalOptionValueLinks,
  toCreateProductOptionLinks,
  toProductOptionIds,
} = require("../.medusa/server/src/workflows/spreadconnect/resolve-global-product-options.js");
const {
  mapArticleWebhookToProductOptions,
} = require("../.medusa/server/src/modules/spreadconnect/mappers/article-added-to-medusa-product.js");
const {
  syncSpreadconnectProductPresentation,
} = require("../.medusa/server/src/workflows/spreadconnect/sync-article-presentation.js");

const optionValues = (optionId, values) =>
  values.map((value) => ({
    id: `${optionId}_${value.toLowerCase().replace(/\W+/g, "_")}`,
    value,
  }));

const option = ({
  id,
  title,
  values,
  is_exclusive = false,
  metadata = {},
}) => ({
  id,
  title,
  is_exclusive,
  values: optionValues(id, values),
  metadata,
});

const logger = () => {
  const warnings = [];

  return {
    warnings,
    warn(message) {
      warnings.push(message);
    },
    info() {},
    debug() {},
    error() {},
  };
};

class FakeProductModuleService {
  constructor({ options = [], product = null } = {}) {
    this.options = options;
    this.product = product;
    this.calls = {
      listProductOptions: [],
      createProductOptions: [],
      updateProductOptions: [],
      retrieveProductOption: [],
      listProducts: [],
      updateProductOptionValuesOnProduct: [],
      updateProductOptionValues: [],
      updateProductVariants: [],
      addImageToVariant: [],
      removeImageFromVariant: [],
    };
  }

  async listProductOptions(filters = {}, config = {}) {
    this.calls.listProductOptions.push({ filters, config });

    return this.options.filter((existingOption) => {
      if (
        filters.title !== undefined &&
        existingOption.title !== filters.title
      ) {
        return false;
      }

      if (
        filters.is_exclusive !== undefined &&
        existingOption.is_exclusive !== filters.is_exclusive
      ) {
        return false;
      }

      return true;
    });
  }

  async createProductOptions(data) {
    this.calls.createProductOptions.push(data);

    const input = Array.isArray(data) ? data : [data];
    const created = input.map((newOption, index) => {
      const id = `opt_created_${this.options.length + index + 1}`;

      return option({
        id,
        title: newOption.title,
        values: newOption.values,
        is_exclusive: newOption.is_exclusive,
        metadata: newOption.metadata,
      });
    });

    this.options.push(...created);

    return Array.isArray(data) ? created : created[0];
  }

  async updateProductOptions(id, data) {
    this.calls.updateProductOptions.push({ id, data });

    const existingOption = this.options.find((existing) => existing.id === id);

    if (!existingOption) {
      throw new Error(`Missing option ${id}`);
    }

    if (data.values) {
      const existingValueByName = new Map(
        existingOption.values.map((value) => [value.value, value]),
      );

      existingOption.values = data.values.map((value) => {
        return (
          existingValueByName.get(value) ?? {
            id: `${id}_${value.toLowerCase().replace(/\W+/g, "_")}`,
            value,
          }
        );
      });
    }

    return existingOption;
  }

  async retrieveProductOption(id, config = {}) {
    this.calls.retrieveProductOption.push({ id, config });

    const existingOption = this.options.find((option) => option.id === id);

    if (!existingOption) {
      throw new Error(`Missing option ${id}`);
    }

    return existingOption;
  }

  async listProducts(filters = {}, config = {}) {
    this.calls.listProducts.push({ filters, config });

    if (!this.product || this.product.id !== filters.id) {
      return [];
    }

    return [this.product];
  }

  async updateProductOptionValuesOnProduct(updates) {
    this.calls.updateProductOptionValuesOnProduct.push(updates);
  }

  async updateProductOptionValues(id, data) {
    this.calls.updateProductOptionValues.push({ id, data });
  }

  async updateProductVariants(id, data) {
    this.calls.updateProductVariants.push({ id, data });
  }

  async addImageToVariant(data) {
    this.calls.addImageToVariant.push(data);
  }

  async removeImageFromVariant(data) {
    this.calls.removeImageFromVariant.push(data);
  }
}

const articlePayload = () => ({
  eventType: "Article.added",
  data: {
    pointOfSaleId: 100,
    article: {
      id: 200,
      title: "Test Article",
      description: "Test description",
      images: [],
      variants: [
        {
          id: 1,
          sku: "SKU-RED-M",
          productTypeId: 10,
          productTypeName: "T-Shirt",
          appearanceId: 20,
          appearanceName: "Red",
          appearanceColorValue: "ff0000",
          sizeId: 30,
          sizeName: "M",
          d2cPrice: 19.9,
        },
        {
          id: 2,
          sku: "SKU-BLUE-L",
          productTypeId: 10,
          productTypeName: "T-Shirt",
          appearanceId: 21,
          appearanceName: "Blue",
          appearanceColorValue: "0000ff",
          sizeId: 31,
          sizeName: "L",
          d2cPrice: 21.9,
        },
      ],
    },
  },
});

describe("Spreadconnect global product option import", () => {
  it("maps Spreadconnect variants to the managed product options", () => {
    assert.deepEqual(mapArticleWebhookToProductOptions(articlePayload()), [
      {
        title: "Product Type",
        values: ["T-Shirt"],
      },
      {
        title: "Color",
        values: ["Red", "Blue"],
      },
      {
        title: "Size",
        values: ["M", "L"],
      },
    ]);
  });

  it("reuses existing global options and ignores exclusive options with the same title", async () => {
    const service = new FakeProductModuleService({
      options: [
        option({
          id: "opt_exclusive_size",
          title: "Size",
          values: ["S"],
          is_exclusive: true,
        }),
        option({
          id: "opt_global_size",
          title: "Size",
          values: ["S"],
          is_exclusive: false,
        }),
      ],
    });

    const resolved = await resolveGlobalProductOptions({
      options: [{ title: "Size", values: ["S"] }],
      productModuleService: service,
      logger: logger(),
    });

    assert.equal(resolved[0].id, "opt_global_size");
    assert.deepEqual(resolved[0].value_ids, ["opt_global_size_s"]);
    assert.equal(service.calls.createProductOptions.length, 0);
    assert.deepEqual(service.calls.listProductOptions[0].filters, {
      title: "Size",
      is_exclusive: false,
    });
  });

  it("creates missing global options as non-exclusive", async () => {
    const service = new FakeProductModuleService();

    const resolved = await resolveGlobalProductOptions({
      options: [{ title: "Color", values: ["Red", "Blue"] }],
      productModuleService: service,
      logger: logger(),
    });

    assert.equal(resolved[0].title, "Color");
    assert.equal(service.calls.createProductOptions.length, 1);
    assert.deepEqual(service.calls.createProductOptions[0], {
      title: "Color",
      values: ["Red", "Blue"],
      ranks: undefined,
      is_exclusive: false,
      metadata: {
        spreadconnect: {
          managed_by: "spreadconnect-import",
        },
      },
    });
  });

  it("extends existing global options with missing values and warns on duplicates", async () => {
    const testLogger = logger();
    const service = new FakeProductModuleService({
      options: [
        option({
          id: "opt_color_1",
          title: "Color",
          values: ["Red"],
        }),
        option({
          id: "opt_color_2",
          title: "Color",
          values: ["Green"],
        }),
      ],
    });

    const resolved = await resolveGlobalProductOptions({
      options: [{ title: "Color", values: ["Red", "Blue"] }],
      productModuleService: service,
      logger: testLogger,
    });

    assert.equal(resolved[0].id, "opt_color_1");
    assert.deepEqual(service.calls.updateProductOptions, [
      {
        id: "opt_color_1",
        data: {
          values: ["Red", "Blue"],
        },
      },
    ]);
    assert.deepEqual(resolved[0].value_ids, [
      "opt_color_1_red",
      "opt_color_1_blue",
    ]);
    assert.equal(testLogger.warnings.length, 1);
  });

  it("uses create option links and update option IDs from resolved global options", () => {
    const resolved = [
      {
        title: "Color",
        id: "opt_color",
        values: ["Red"],
        value_ids: ["val_red"],
      },
      {
        title: "Size",
        id: "opt_size",
        values: ["M"],
        value_ids: ["val_m"],
      },
    ];

    assert.deepEqual(toCreateProductOptionLinks(resolved), [
      {
        id: "opt_color",
        value_ids: ["val_red"],
      },
      {
        id: "opt_size",
        value_ids: ["val_m"],
      },
    ]);
    assert.deepEqual(toProductOptionIds(resolved), ["opt_color", "opt_size"]);
  });

  it("syncs per-product global option value links to the current payload subset", async () => {
    const service = new FakeProductModuleService({
      product: {
        id: "prod_1",
        options: [
          {
            id: "opt_color",
            title: "Color",
            values: [
              { id: "val_red", value: "Red" },
              { id: "val_blue", value: "Blue" },
              { id: "val_green", value: "Green" },
            ],
          },
        ],
      },
    });

    await syncProductGlobalOptionValueLinks({
      productId: "prod_1",
      options: [
        {
          title: "Color",
          id: "opt_color",
          values: ["Blue", "Black"],
          value_ids: ["val_blue", "val_black"],
        },
      ],
      productModuleService: service,
    });

    assert.deepEqual(service.calls.updateProductOptionValuesOnProduct, [
      [
        {
          product_id: "prod_1",
          product_option_id: "opt_color",
          add: ["val_black"],
          remove: ["val_red", "val_green"],
        },
      ],
    ]);
  });

  it("adds missing desired value links before product update validation", async () => {
    const service = new FakeProductModuleService({
      product: {
        id: "prod_1",
        options: [
          {
            id: "opt_color",
            title: "Color",
            values: [{ id: "val_red", value: "Red" }],
          },
        ],
      },
    });

    await ensureProductGlobalOptionValueLinks({
      productId: "prod_1",
      options: [
        {
          title: "Color",
          id: "opt_color",
          values: ["Red", "Weiß/Blau"],
          value_ids: ["val_red", "val_white_blue"],
        },
      ],
      productModuleService: service,
    });

    assert.deepEqual(service.calls.updateProductOptionValuesOnProduct, [
      [
        {
          product_id: "prod_1",
          product_option_id: "opt_color",
          add: ["val_white_blue"],
        },
      ],
    ]);
  });

  it("fills missing shared color metadata without overwriting existing values", async () => {
    const testLogger = logger();
    const service = new FakeProductModuleService({
      product: {
        id: "prod_1",
        images: [],
        variants: [],
        options: [
          {
            id: "opt_color",
            title: "Color",
            values: [
              {
                id: "val_red",
                value: "Red",
                metadata: {
                  spreadconnect: {
                    appearance_id: 999,
                    hex_code: "#111111",
                  },
                },
              },
              {
                id: "val_blue",
                value: "Blue",
                metadata: {
                  spreadconnect: {
                    appearance_id: 21,
                  },
                },
              },
            ],
          },
        ],
      },
    });

    await syncSpreadconnectProductPresentation(
      {
        payload: articlePayload(),
        productId: "prod_1",
      },
      service,
      testLogger,
    );

    assert.deepEqual(service.calls.updateProductOptionValues, [
      {
        id: "val_blue",
        data: {
          metadata: {
            spreadconnect: {
              appearance_id: 21,
              hex_code: "#0000ff",
            },
          },
        },
      },
    ]);
    assert.equal(testLogger.warnings.length, 2);
  });
});
