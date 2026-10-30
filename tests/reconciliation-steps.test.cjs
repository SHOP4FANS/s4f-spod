const assert = require("node:assert/strict");
const { it } = require("node:test");
const { load, workflowSdk, container, makeLogger } = require("./helpers/plugin.cjs");
const overrides = { "@medusajs/framework/workflows-sdk": workflowSdk };
const resolve = load(
  "workflows/fulfillment/steps/resolve-reconciliation-target.js",
  overrides,
).resolveReconciliationTargetStep;
for (const [source, records, expected] of [
  ["order.placed", { order: [] }, { resolved: false, reason: "order_not_found" }],
  [
    "order.placed",
    { order: [{ id: "order" }] },
    { resolved: false, reason: "payment_collection_not_found" },
  ],
  [
    "order.placed",
    { order: [{ id: "order", payment_collections: [{ id: "pc" }] }] },
    { resolved: true, order_id: "order", payment_collection_id: "pc" },
  ],
  ["payment.captured", { payment: [] }, { resolved: false, reason: "payment_not_found" }],
  [
    "payment.captured",
    { payment: [{ id: "payment" }] },
    { resolved: false, reason: "payment_collection_not_found" },
  ],
  [
    "payment.captured",
    { payment: [{ payment_collection_id: "pc" }], order_payment_collection: [] },
    { resolved: false, reason: "order_not_found" },
  ],
  [
    "payment.captured",
    {
      payment: [{ payment_collection_id: "pc" }],
      order_payment_collection: [{ order_id: "order" }],
    },
    { resolved: true, order_id: "order", payment_collection_id: "pc" },
  ],
  [
    "payment.captured",
    {
      payment: [{ payment_collection_id: "pc" }],
      order_payment_collection: [{ order: { id: "order" } }],
    },
    { resolved: true, order_id: "order", payment_collection_id: "pc" },
  ],
])
  it(`reconciliation target ${source}: ${expected.reason || JSON.stringify(records.order_payment_collection || "linked order")}`, async () => {
    const calls = [];
    const scope = container({
      query: {
        graph: async (input) => {
          calls.push(input);
          assert.ok(Object.hasOwn(records, input.entity));
          return { data: records[input.entity] };
        },
      },
    });
    const input =
      source === "order.placed" ? { source, order_id: "order" } : { source, payment_id: "payment" };
    assert.deepEqual((await resolve.invoke(input, { container: scope })).result, expected);
    assert.deepEqual(calls[0].filters, { id: source === "order.placed" ? "order" : "payment" });
    if (calls[1]) assert.deepEqual(calls[1].filters, { payment_collection_id: "pc" });
  });
const prepareModule = load(
  "workflows/fulfillment/steps/prepare-paid-spreadconnect-fulfillment.js",
  overrides,
);
it("preparation skips queries for unresolved targets", async () => {
  assert.deepEqual(
    (
      await prepareModule.preparePaidSpreadconnectFulfillmentStep.invoke(
        { target: { resolved: false, reason: "payment_not_found" } },
        { container: container({}) },
      )
    ).result,
    { eligible: false, reason: "payment_not_found" },
  );
});
it("preparation loads current order/payment/options and logs eligibility", async () => {
  const logger = makeLogger(),
    calls = [];
  const records = {
    order: [
      {
        id: "order",
        payment_collections: [{ id: "pc" }],
        shipping_methods: [
          {
            id: "sm",
            shipping_option_id: "option",
            data: { integration: "spreadconnect", preferred_type: "STANDARD" },
          },
        ],
        items: [
          {
            id: "item",
            quantity: 2,
            requires_shipping: true,
            variant: { product: { shipping_profile: { id: "profile" } } },
          },
        ],
      },
    ],
    payment_collection: [{ id: "pc", status: "completed", amount: 39.99, captured_amount: 39.99 }],
    shipping_option: [
      { id: "option", provider_id: "spreadconnect_spreadconnect", shipping_profile_id: "profile" },
    ],
  };
  const scope = container({
    logger,
    spreadconnect: { getFulfillmentProviderId: () => "spreadconnect_spreadconnect" },
    query: {
      graph: async (input) => {
        calls.push(input);
        return { data: records[input.entity] };
      },
    },
  });
  const target = { resolved: true, order_id: "order", payment_collection_id: "pc" };
  const result = (
    await prepareModule.preparePaidSpreadconnectFulfillmentStep.invoke(
      { target },
      { container: scope },
    )
  ).result;
  const { order, fulfillment_items, ...eligibility } = result;
  assert.equal(order.id, "order");
  assert.deepEqual(fulfillment_items, [{ line_item_id: "item", quantity: 2 }]);
  assert.deepEqual(eligibility, {
    eligible: true,
    order_id: "order",
    payment_collection_id: "pc",
    shipping_option_id: "option",
    shipping_method_id: "sm",
    preferred_type: "STANDARD",
    items: [{ id: "item", quantity: 2 }],
  });
  assert.deepEqual(
    calls.map((x) => x.filters),
    [{ id: "order" }, { id: "pc" }, { id: ["option"] }],
  );
  assert.equal(JSON.parse(logger.calls[0][1]).eligible, true);
  records.order = [];
  calls.length = 0;
  assert.equal(
    (
      await prepareModule.preparePaidSpreadconnectFulfillmentStep.invoke(
        { target },
        {
          container: scope,
        },
      )
    ).result.reason,
    "order_not_found",
  );
  assert.equal(calls.length, 2);
});
it("preparation handles absent items, invalid quantities, detail quantities, and fulfillment metadata", () => {
  const base = {
    order: {
      id: "order",
      payment_collections: [{ id: "pc" }],
      shipping_methods: [
        {
          id: "sm",
          shipping_option_id: "option",
          data: { integration: "spreadconnect", preferred_type: "STANDARD" },
        },
      ],
    },
    paymentCollection: { id: "pc", status: "completed", amount: 1, captured_amount: 1 },
    shippingOptions: [{ id: "option", provider_id: "provider", shipping_profile_id: "profile" }],
    configuredFulfillmentProviderId: "provider",
    target: { order_id: "order", payment_collection_id: "pc" },
  };
  const run = prepareModule.preparePaidSpreadconnectFulfillmentState;
  assert.equal(run(base).reason, "no_shippable_items");
  const item = {
    id: "item",
    quantity: "invalid",
    requires_shipping: true,
    variant: { product: { shipping_profile: { id: "profile" } } },
  };
  base.order.items = [item];
  assert.equal(run(base).reason, "already_fulfilled");
  item.detail = { quantity: "3" };
  assert.deepEqual(run(base).items, [{ id: "item", quantity: 3 }]);
  for (const data of [{ integration: "spreadconnect" }, { spreadconnect_order_id: "42" }]) {
    base.order.fulfillments = [{ id: "ful", data, items: [{ line_item_id: "item", quantity: 1 }] }];
    assert.equal(run(base).reason, "already_fulfilled");
  }
});
