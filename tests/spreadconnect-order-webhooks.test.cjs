const assert = require("node:assert/strict");
const { describe, it } = require("node:test");

const {
  getMedusaOrderIdFromSpreadconnectExternalReference,
  getSpreadconnectWebhookExternalOrderReference,
  getSpreadconnectWebhookOrderId,
  isOrderCancelledWebhookPayload,
  isOrderNeedsActionWebhookPayload,
  isOrderProcessedWebhookPayload,
  isOrderWebhookPayload,
} = require("../.medusa/server/src/modules/spreadconnect/types/webhook.js");
const {
  resolveSpreadconnectOrderCancellationLockState,
  resolveSpreadconnectOrderCancellationTargetState,
} = require("../.medusa/server/src/workflows/spreadconnect/handle-order-cancelled-webhook.js");

const orderPayload = (overrides = {}) => {
  const { data: dataOverrides = {}, ...rest } = overrides;

  return {
    eventType: "Order.cancelled",
    ...rest,
    data: {
      id: 9001,
      externalOrderReference: "medusa:order_1",
      state: "CANCELLED",
      ...dataOverrides,
    },
  };
};

const order = (overrides = {}) => ({
  id: "order_1",
  status: "pending",
  fulfillments: [],
  ...overrides,
});

const fulfillment = (overrides = {}) => ({
  id: "ful_1",
  provider_id: "spreadconnect_spreadconnect",
  canceled_at: null,
  shipped_at: null,
  data: {
    integration: "spreadconnect",
    spreadconnect_order_id: "9001",
  },
  ...overrides,
});

describe("Spreadconnect order webhook payload guards", () => {
  it("accepts Order.cancelled payloads with numeric or string order IDs", () => {
    const numericPayload = orderPayload();
    const stringPayload = orderPayload({ data: { id: "9001" } });

    assert.equal(isOrderWebhookPayload(numericPayload), true);
    assert.equal(isOrderCancelledWebhookPayload(numericPayload), true);
    assert.equal(getSpreadconnectWebhookOrderId(numericPayload), "9001");

    assert.equal(isOrderWebhookPayload(stringPayload), true);
    assert.equal(isOrderCancelledWebhookPayload(stringPayload), true);
    assert.equal(getSpreadconnectWebhookOrderId(stringPayload), "9001");
  });

  it("accepts alternate Spreadconnect order ID field names", () => {
    const dataOrderIdPayload = orderPayload({
      data: {
        id: undefined,
        orderId: 9001,
      },
    });
    const rootOrderIdPayload = orderPayload({
      orderId: "9001",
      data: {
        id: undefined,
      },
    });
    const nestedOrderPayload = orderPayload({
      data: {
        id: undefined,
        order: {
          id: 9001,
          externalOrderReference: "medusa:order_1",
        },
        externalOrderReference: undefined,
      },
    });

    assert.equal(isOrderCancelledWebhookPayload(dataOrderIdPayload), true);
    assert.equal(getSpreadconnectWebhookOrderId(dataOrderIdPayload), "9001");
    assert.equal(isOrderCancelledWebhookPayload(rootOrderIdPayload), true);
    assert.equal(getSpreadconnectWebhookOrderId(rootOrderIdPayload), "9001");
    assert.equal(isOrderCancelledWebhookPayload(nestedOrderPayload), true);
    assert.equal(getSpreadconnectWebhookOrderId(nestedOrderPayload), "9001");
    assert.equal(
      getSpreadconnectWebhookExternalOrderReference(nestedOrderPayload),
      "medusa:order_1",
    );
  });

  it("rejects invalid order webhook payload shapes", () => {
    assert.equal(isOrderWebhookPayload({ eventType: "Order.cancelled" }), false);
    assert.equal(
      isOrderWebhookPayload(orderPayload({ data: { id: "" } })),
      false,
    );
    assert.equal(
      isOrderWebhookPayload(orderPayload({ data: { id: Number.NaN } })),
      false,
    );
    assert.equal(
      isOrderWebhookPayload(
        orderPayload({ data: { externalOrderReference: 123 } }),
      ),
      false,
    );
  });

  it("matches only the specific order event guards", () => {
    const cancelledPayload = orderPayload();
    const processedPayload = orderPayload({ eventType: "Order.processed" });
    const needsActionPayload = orderPayload({
      eventType: "Order.needs-action",
    });
    const shipmentPayload = orderPayload({ eventType: "Shipment.sent" });

    assert.equal(isOrderCancelledWebhookPayload(cancelledPayload), true);
    assert.equal(isOrderCancelledWebhookPayload(processedPayload), false);
    assert.equal(isOrderProcessedWebhookPayload(processedPayload), true);
    assert.equal(isOrderNeedsActionWebhookPayload(needsActionPayload), true);
    assert.equal(isOrderWebhookPayload(shipmentPayload), false);
  });

  it("extracts Medusa order IDs only from confirmed order references", () => {
    assert.equal(
      getMedusaOrderIdFromSpreadconnectExternalReference(orderPayload()),
      "order_1",
    );
    assert.equal(
      getMedusaOrderIdFromSpreadconnectExternalReference(
        orderPayload({
          data: {
            externalOrderReference: "medusa-quote:cart_1:STANDARD:uuid",
          },
        }),
      ),
      undefined,
    );
    assert.equal(
      getMedusaOrderIdFromSpreadconnectExternalReference(
        orderPayload({ data: { externalOrderReference: "external_1" } }),
      ),
      undefined,
    );
    assert.equal(
      getMedusaOrderIdFromSpreadconnectExternalReference(
        orderPayload({ data: { externalOrderReference: undefined } }),
      ),
      undefined,
    );
    assert.equal(
      getMedusaOrderIdFromSpreadconnectExternalReference(
        orderPayload({
          externalOrderReference: "medusa:order_2",
          data: { externalOrderReference: undefined },
        }),
      ),
      "order_2",
    );
  });
});

describe("Spreadconnect order cancellation target resolution", () => {
  it("resolves confirmed order cancellations to a stable order lock target", () => {
    const result = resolveSpreadconnectOrderCancellationLockState({
      payload: orderPayload(),
    });

    assert.deepEqual(result, {
      action: "lock",
      order_id: "order_1",
      spreadconnect_order_id: "9001",
      external_order_reference: "medusa:order_1",
    });
  });

  it("does not lock quote or invalid cancellation payloads", () => {
    const quoteResult = resolveSpreadconnectOrderCancellationLockState({
      payload: orderPayload({
        data: {
          externalOrderReference: "medusa-quote:cart_1:STANDARD:uuid",
        },
      }),
    });
    const invalidResult = resolveSpreadconnectOrderCancellationLockState({
      payload: { eventType: "Order.cancelled" },
    });

    assert.deepEqual(quoteResult, {
      action: "ignored",
      reason: "missing_medusa_reference",
      spreadconnect_order_id: "9001",
      external_order_reference: "medusa-quote:cart_1:STANDARD:uuid",
    });
    assert.deepEqual(invalidResult, {
      action: "ignored",
      reason: "invalid_payload",
    });
  });

  it("ignores quote order cancellations without a Medusa order reference", () => {
    const result = resolveSpreadconnectOrderCancellationTargetState({
      payload: orderPayload({
        data: {
          externalOrderReference: "medusa-quote:cart_1:STANDARD:uuid",
        },
      }),
    });

    assert.deepEqual(result, {
      action: "ignored",
      reason: "missing_medusa_reference",
      spreadconnect_order_id: "9001",
      external_order_reference: "medusa-quote:cart_1:STANDARD:uuid",
    });
  });

  it("ignores cancellations for missing Medusa orders", () => {
    const result = resolveSpreadconnectOrderCancellationTargetState({
      payload: orderPayload(),
    });

    assert.deepEqual(result, {
      action: "ignored",
      reason: "order_not_found",
      spreadconnect_order_id: "9001",
      external_order_reference: "medusa:order_1",
    });
  });

  it("ignores already canceled Medusa orders", () => {
    const result = resolveSpreadconnectOrderCancellationTargetState({
      payload: orderPayload(),
      order: order({ status: "canceled" }),
    });

    assert.deepEqual(result, {
      action: "already_canceled",
      order_id: "order_1",
      spreadconnect_order_id: "9001",
      external_order_reference: "medusa:order_1",
    });
  });

  it("cancels the matching active Spreadconnect fulfillment before the order", () => {
    const result = resolveSpreadconnectOrderCancellationTargetState({
      payload: orderPayload(),
      order: order({
        fulfillments: [
          fulfillment({ id: "ful_other", data: { spreadconnect_order_id: "9002" } }),
          fulfillment({ id: "ful_1" }),
        ],
      }),
    });

    assert.deepEqual(result, {
      action: "cancel",
      order_id: "order_1",
      spreadconnect_order_id: "9001",
      external_order_reference: "medusa:order_1",
      fulfillment_id: "ful_1",
    });
  });

  it("cancels the order without a fulfillment when the match is missing or canceled", () => {
    const canceledMatch = resolveSpreadconnectOrderCancellationTargetState({
      payload: orderPayload(),
      order: order({
        fulfillments: [
          fulfillment({
            id: "ful_1",
            canceled_at: new Date().toISOString(),
          }),
        ],
      }),
    });
    const missingMatch = resolveSpreadconnectOrderCancellationTargetState({
      payload: orderPayload(),
      order: order({
        fulfillments: [fulfillment({ data: { spreadconnect_order_id: "9002" } })],
      }),
    });

    assert.deepEqual(canceledMatch, {
      action: "cancel",
      order_id: "order_1",
      spreadconnect_order_id: "9001",
      external_order_reference: "medusa:order_1",
      fulfillment_id: undefined,
    });
    assert.deepEqual(missingMatch, {
      action: "cancel",
      order_id: "order_1",
      spreadconnect_order_id: "9001",
      external_order_reference: "medusa:order_1",
      fulfillment_id: undefined,
    });
  });

  it("does not select non-Spreadconnect fulfillment data", () => {
    const result = resolveSpreadconnectOrderCancellationTargetState({
      payload: orderPayload(),
      order: order({
        fulfillments: [
          fulfillment({
            data: {
              integration: "manual",
            },
          }),
        ],
      }),
    });

    assert.deepEqual(result, {
      action: "cancel",
      order_id: "order_1",
      spreadconnect_order_id: "9001",
      external_order_reference: "medusa:order_1",
      fulfillment_id: undefined,
    });
  });
});
