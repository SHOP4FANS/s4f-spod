const assert = require("node:assert/strict");
const { describe, it } = require("node:test");

const {
  preparePaidSpreadconnectFulfillmentState,
} = require("../.medusa/server/src/workflows/spreadconnect-fulfillment/steps/prepare-paid-spreadconnect-fulfillment.js");
const subscriber = require("../.medusa/server/src/subscribers/spreadconnect-order-payment-reconciliation.js");

const providerId = "spreadconnect_spreadconnect";

const paymentCollection = (overrides = {}) => ({
  id: "paycol_1",
  status: "completed",
  amount: 100,
  captured_amount: 100,
  ...overrides,
});

const order = (overrides = {}) => ({
  id: "order_1",
  payment_collections: [{ id: "paycol_1" }],
  items: [
    {
      id: "item_1",
      quantity: 2,
      requires_shipping: true,
      variant: {
        product: {
          shipping_profile: { id: "sp_spreadconnect" },
        },
      },
    },
    {
      id: "item_digital",
      quantity: 1,
      requires_shipping: false,
      variant: {
        product: {
          shipping_profile: { id: "sp_spreadconnect" },
        },
      },
    },
    {
      id: "item_other",
      quantity: 1,
      requires_shipping: true,
      variant: {
        product: {
          shipping_profile: { id: "sp_other" },
        },
      },
    },
  ],
  shipping_methods: [
    {
      id: "sm_1",
      shipping_option_id: "so_standard",
      data: {
        integration: "spreadconnect",
        preferred_type: "STANDARD",
      },
    },
  ],
  fulfillments: [],
  ...overrides,
});

const shippingOptions = (configuredProviderId = providerId) => [
  {
    id: "so_standard",
    provider_id: configuredProviderId,
    shipping_profile_id: "sp_spreadconnect",
  },
];

const prepare = ({
  currentOrder = order(),
  currentPaymentCollection = paymentCollection(),
  options = shippingOptions(),
  configuredProviderId = providerId,
} = {}) =>
  preparePaidSpreadconnectFulfillmentState({
    order: currentOrder,
    paymentCollection: currentPaymentCollection,
    shippingOptions: options,
    configuredFulfillmentProviderId: configuredProviderId,
    target: {
      order_id: "order_1",
      payment_collection_id: "paycol_1",
    },
  });

describe("Spreadconnect payment reconciliation", () => {
  it("prepares one Spreadconnect submission for an auto-captured order", () => {
    const result = prepare();

    assert.equal(result.eligible, true);
    assert.equal(result.order_id, "order_1");
    assert.equal(result.payment_collection_id, "paycol_1");
    assert.equal(result.shipping_method_id, "sm_1");
    assert.equal(result.shipping_option_id, "so_standard");
    assert.equal(result.preferred_type, "STANDARD");
    assert.deepEqual(result.items, [{ id: "item_1", quantity: 2 }]);
    assert.deepEqual(result.fulfillment_items, [{ line_item_id: "item_1", quantity: 2 }]);
    assert.equal(result.order.id, "order_1");
    assert.equal(result.order.shipping_methods[0].data.integration, "spreadconnect");
  });

  it("does not submit an already submitted Spreadconnect order again", () => {
    const result = prepare({
      currentOrder: order({
        shipping_methods: [
          {
            id: "sm_1",
            shipping_option_id: "so_standard",
            data: {
              integration: "spreadconnect",
              preferred_type: "STANDARD",
              spreadconnect_order_id: "9001",
            },
          },
        ],
      }),
    });

    assert.equal(result.reason, "already_submitted");
  });

  it("calculates open quantity from Medusa order item detail fields", () => {
    const result = prepare({
      currentOrder: order({
        items: [
          {
            id: "item_1",
            raw_quantity: { value: "2", precision: 20 },
            requires_shipping: true,
            detail: {
              raw_fulfilled_quantity: { value: "1", precision: 20 },
            },
            variant: {
              product: {
                shipping_profile: { id: "sp_spreadconnect" },
              },
            },
          },
        ],
      }),
    });

    assert.equal(result.eligible, true);
    assert.deepEqual(result.items, [{ id: "item_1", quantity: 1 }]);
  });

  it("does nothing for authorized or partial captures", () => {
    for (const currentPaymentCollection of [
      paymentCollection({
        status: "authorized",
        captured_amount: 0,
      }),
      paymentCollection({
        status: "partially_captured",
        captured_amount: 50,
      }),
      paymentCollection({
        status: "completed",
        captured_amount: 99,
      }),
    ]) {
      assert.equal(prepare({ currentPaymentCollection }).reason, "payment_not_fully_captured");
    }
  });

  it("requires the payment collection to still be linked to the order", () => {
    assert.equal(
      prepare({
        currentOrder: order({ payment_collections: [] }),
      }).reason,
      "payment_collection_not_found",
    );
  });

  it("does nothing when the order or payment collection cannot be loaded", () => {
    assert.equal(prepare({ currentOrder: null }).reason, "order_not_found");
    assert.equal(
      prepare({ currentPaymentCollection: null }).reason,
      "payment_collection_not_found",
    );
  });

  it("ignores orders using a different fulfillment provider", () => {
    assert.equal(
      prepare({
        options: shippingOptions("manual_manual"),
      }).reason,
      "not_spreadconnect",
    );
  });

  it("honors a custom configured provider ID", () => {
    const customId = "spreadconnect_custom";

    assert.equal(
      prepare({
        options: shippingOptions(customId),
        configuredProviderId: customId,
      }).eligible,
      true,
    );
  });

  it("accepts the legacy fp-prefixed configured provider ID", () => {
    assert.equal(
      prepare({
        options: shippingOptions("spreadconnect_spreadconnect"),
        configuredProviderId: "fp_spreadconnect_spreadconnect",
      }).eligible,
      true,
    );
  });

  it("prevents a second active Spreadconnect fulfillment", () => {
    const result = prepare({
      currentOrder: order({
        fulfillments: [
          {
            id: "ful_1",
            provider_id: providerId,
            canceled_at: null,
            data: {
              integration: "spreadconnect",
              spreadconnect_order_id: "9001",
            },
            items: [{ line_item_id: "item_1", quantity: 1 }],
          },
        ],
      }),
    });

    assert.equal(result.reason, "already_fulfilled");
  });

  it("recognizes existing fulfillments with a legacy fp-prefixed configured provider ID", () => {
    const result = prepare({
      configuredProviderId: "fp_spreadconnect_spreadconnect",
      currentOrder: order({
        fulfillments: [
          {
            id: "ful_1",
            provider_id: providerId,
            canceled_at: null,
            data: {},
            items: [{ line_item_id: "item_1", quantity: 1 }],
          },
        ],
      }),
    });

    assert.equal(result.reason, "already_fulfilled");
  });

  it("allows a canceled Spreadconnect fulfillment to be reconciled again", () => {
    const result = prepare({
      currentOrder: order({
        fulfillments: [
          {
            id: "ful_1",
            provider_id: providerId,
            canceled_at: new Date().toISOString(),
            data: {
              integration: "spreadconnect",
              spreadconnect_order_id: "9001",
            },
            items: [{ line_item_id: "item_1", quantity: 2 }],
          },
        ],
      }),
    });

    assert.equal(result.eligible, true);
    assert.deepEqual(result.items, [{ id: "item_1", quantity: 2 }]);
  });

  it("subtracts quantities fulfilled through another provider", () => {
    const result = prepare({
      currentOrder: order({
        fulfillments: [
          {
            id: "ful_other",
            provider_id: "other_other",
            canceled_at: null,
            data: {},
            items: [{ line_item_id: "item_1", quantity: 1 }],
          },
        ],
      }),
    });

    assert.equal(result.eligible, true);
    assert.deepEqual(result.items, [{ id: "item_1", quantity: 1 }]);
  });

  it("returns already_fulfilled when no open quantity remains", () => {
    const result = prepare({
      currentOrder: order({
        fulfillments: [
          {
            id: "ful_other",
            provider_id: "other_other",
            canceled_at: null,
            data: {},
            items: [{ line_item_id: "item_1", quantity: 2 }],
          },
        ],
      }),
    });

    assert.equal(result.reason, "already_fulfilled");
  });

  it("ignores digital and differently profiled items", () => {
    const result = prepare();

    assert.deepEqual(result.items, [{ id: "item_1", quantity: 2 }]);
  });

  it("returns no_shippable_items without matching profile items", () => {
    const result = prepare({
      currentOrder: order({
        items: [
          {
            id: "digital",
            quantity: 1,
            requires_shipping: false,
            variant: {
              product: {
                shipping_profile: { id: "sp_spreadconnect" },
              },
            },
          },
        ],
      }),
    });

    assert.equal(result.reason, "no_shippable_items");
  });

  it("subscribes both reconciliation signals to one handler", () => {
    assert.deepEqual(subscriber.config.event, ["order.placed", "payment.captured"]);
  });
});
