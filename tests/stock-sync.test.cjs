const assert = require("node:assert/strict");
const { it } = require("node:test");
const Module = require("node:module");
const { SpreadconnectApiService } = require("../.medusa/server/src/services/spreadconnect-api.js");

// Replace only the core workflow boundary. Test the real selection and pagination code.
const originalLoad = Module._load;
Module._load = function (id, ...args) {
  if (id === "@medusajs/medusa/core-flows") {
    return {
      updateInventoryLevelsWorkflow: (container) => ({
        run: ({ input }) => container.apply(input.updates),
      }),
    };
  }
  return originalLoad.call(this, id, ...args);
};
const {
  prepareStockUpdates,
  syncSpreadconnectStock,
} = require("../.medusa/server/src/workflows/inventory/sync-stock.js");
Module._load = originalLoad;

const variant = (sku, stock = 10, overrides = {}) => ({
  id: `variant_${sku}`,
  sku,
  manage_inventory: true,
  inventory_items: [
    {
      inventory_item_id: `item_${sku}`,
      required_quantity: 1,
      inventory: {
        location_levels: [
          { location_id: "spreadconnect", stocked_quantity: stock },
          { location_id: "warehouse", stocked_quantity: 999 },
        ],
      },
    },
  ],
  ...overrides,
});

it("updates changed quantities, including zero, only at the configured location", () => {
  const result = prepareStockUpdates(
    [variant("empty"), variant("same", "4"), variant("restock", 0)],
    { empty: 0, same: 4, restock: 7 },
    "spreadconnect",
  );
  assert.deepEqual(result, {
    updates: [
      { inventory_item_id: "item_empty", location_id: "spreadconnect", stocked_quantity: 0 },
      { inventory_item_id: "item_restock", location_id: "spreadconnect", stocked_quantity: 7 },
    ],
    unchanged: 1,
    skipped: 0,
  });
});

it("preserves stock for missing or invalid values and unsupported inventory links", () => {
  for (const value of [undefined, null, "5", -1, NaN, Infinity, 1.5]) {
    const result = prepareStockUpdates([variant("sku")], { sku: value }, "spreadconnect");
    assert.equal(result.updates.length, 0);
    assert.equal(result.skipped, 1);
  }
  const variants = [
    variant("missing"),
    variant("unmanaged", 10, { manage_inventory: false }),
    variant("unlinked", 10, { inventory_items: [] }),
    variant("bundle", 10, {
      inventory_items: [{ ...variant("bundle").inventory_items[0], required_quantity: 2 }],
    }),
  ];
  assert.equal(
    prepareStockUpdates(variants, { unmanaged: 2, unlinked: 2, bundle: 2 }, "spreadconnect")
      .skipped,
    4,
  );
  assert.equal(prepareStockUpdates([variant("sku")], { sku: 5 }, "missing-location").skipped, 1);
});

function fixture() {
  const calls = [];
  const writes = [];
  const levels = { a: 10, b: 5, c: 0 };
  const pages = [
    { items: { a: 0, b: 5 }, limit: 2, offset: 0, count: 3 },
    { items: { c: 8 }, limit: 2, offset: 2, count: 3 },
  ];
  const services = {
    spreadconnect: {
      getDefaultStockLocationId: () => "spreadconnect",
      listStocks: async (params) => {
        calls.push(params);
        return pages[params.offset / 2];
      },
    },
    query: {
      graph: async (input) => {
        assert.deepEqual(input.filters.product, {
          external_id: { $like: "spreadconnect:article:%" },
        });
        assert.equal(input.pagination.take, 100);
        return { data: input.filters.sku.map((sku) => variant(sku, levels[sku])) };
      },
    },
    logger: { warn() {} },
  };
  const container = {
    resolve: (key) => services[key],
    apply: async (updates) => {
      writes.push(updates);
      for (const update of updates)
        levels[update.inventory_item_id.slice(5)] = update.stocked_quantity;
    },
  };
  return { calls, writes, pages, services, container };
}

it("uses the server page size, batches changes, and makes repeat runs idempotent", async () => {
  const f = fixture();
  assert.deepEqual(await syncSpreadconnectStock(f.container), {
    pages: 2,
    updated: 2,
    unchanged: 1,
    skipped: 0,
  });
  assert.deepEqual(f.calls, [
    { limit: 100, offset: 0 },
    { limit: 100, offset: 2 },
  ]);
  assert.equal(f.writes.length, 2);
  assert.deepEqual(await syncSpreadconnectStock(f.container), {
    pages: 2,
    updated: 0,
    unchanged: 3,
    skipped: 0,
  });
  assert.equal(f.writes.length, 2);
});

it("stops on a failed page and preserves completed batches", async () => {
  const f = fixture();
  f.services.spreadconnect.listStocks = async ({ offset }) => {
    if (offset) throw new Error("API unavailable");
    return f.pages[0];
  };
  await assert.rejects(syncSpreadconnectStock(f.container), /API unavailable/);
  assert.equal(f.writes.length, 1);
  assert.equal(f.writes[0][0].stocked_quantity, 0);
});

it("paginates Medusa results and stops after an empty stock page", async () => {
  const f = fixture();
  f.pages[1] = { items: {}, limit: 2, offset: 2, count: 2 };
  const skips = [];
  f.services.query.graph = async ({ pagination }) => {
    skips.push(pagination.skip);
    return {
      data:
        pagination.skip === 0
          ? Array.from({ length: 100 }, () => variant("b", 5))
          : [variant("a", 10)],
    };
  };
  const result = await syncSpreadconnectStock(f.container);
  assert.deepEqual(skips, [0, 100]);
  assert.equal(result.updated, 1);
  assert.equal(result.unchanged, 100);
});

it("calls the SDK list method and rejects API errors or malformed pages", async () => {
  let response = { status: 200, data: { items: { a: 0 }, count: 1, limit: 100, offset: 0 } };
  const client = new SpreadconnectApiService(
    { baseUrl: "https://example.test", token: "test" },
    {},
    async () => ({
      stocks: {
        list: async (params) => {
          assert.deepEqual(params, { limit: 100, offset: 0 });
          return response;
        },
      },
    }),
  );
  assert.equal((await client.listStocks({ limit: 100, offset: 0 })).items.a, 0);
  for (const invalid of [
    { status: 429 },
    { status: 200, data: { items: {}, limit: 0 } },
    { status: 200, data: { items: [], limit: 100 } },
    { status: 200, data: { items: {}, limit: 100, offset: 200 } },
  ]) {
    response = invalid;
    await assert.rejects(client.listStocks({ limit: 100, offset: 0 }));
  }
});

it("daily job keeps the original cron schedule and calls the stock workflow", async () => {
  const { load, container, makeLogger } = require("./helpers/plugin.cjs");
  const logger = makeLogger();
  const scope = container({ logger });
  let calls = 0;
  const job = load("jobs/spreadconnect-stock-sync.js", {
    "../workflows/inventory/sync-stock": {
      syncSpreadconnectStock: async (received) => {
        assert.equal(received, scope);
        calls++;
        return { updated: 2 };
      },
    },
  });
  assert.equal(job.config.schedule, "0 3 * * *");
  await job.default(scope);
  assert.equal(calls, 1);
  assert.match(logger.calls.at(-1)[1], /completed/);
});
