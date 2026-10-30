const assert = require("node:assert/strict");
const { describe, it } = require("node:test");
const { asValue } = require("@medusajs/framework/awilix");
const { createMedusaContainer, Modules } = require("@medusajs/framework/utils");
const { isShipmentSentWebhookPayload } = require("../.medusa/server/src/types/webhook.js");
const {
  handleSpreadconnectShipmentSentWebhookWorkflow,
  areFulfillmentItemsSent,
  mergeShipmentData,
  shipmentTrackingLabels,
} = require("../.medusa/server/src/workflows/orders/handle-shipment-sent-webhook.js");
const {
  receiveSpreadconnectWebhookWorkflow,
} = require("../.medusa/server/src/workflows/webhooks/receive-webhook.js");
const {
  processSpreadconnectWebhookReceiptWorkflow,
} = require("../.medusa/server/src/workflows/webhooks/process-webhook-receipt.js");
const { SpreadconnectApiService } = require("../.medusa/server/src/services/spreadconnect-api.js");
const retryJob = require("../.medusa/server/src/jobs/spreadconnect-webhook-retries.js").default;
const { POST } = require("../.medusa/server/src/api/spreadconnect/webhooks/route.js");

const payload = (shipment = {}) => ({
  eventType: "Shipment.sent",
  data: {
    pointOfSaleId: 1,
    shipment: {
      id: 101,
      orderId: 9001,
      externalOrderReference: "medusa:order_1",
      externalOrderItemReferences: ["item_1"],
      sentDate: "2026-10-06T10:00:00Z",
      tracking: [{ code: "TRACK1", url: "https://carrier.example/track/1" }],
      ...shipment,
    },
  },
});
const logger = { info() {}, warn() {}, error() {}, debug() {} };

function harness() {
  const container = createMedusaContainer();
  const fulfillment = {
    id: "ful_1",
    shipping_option_id: "so_1",
    provider_id: "spreadconnect_spreadconnect",
    canceled_at: null,
    shipped_at: null,
    data: {
      integration: "spreadconnect",
      spreadconnect_order_id: "9001",
      shipping_type: { id: "standard" },
    },
    items: [{ id: "fi_1", line_item_id: "item_1", quantity: 2 }],
    labels: [],
  };
  const order = {
    id: "order_1",
    status: "pending",
    shipping_methods: [{ data: { integration: "spreadconnect", spreadconnect_order_id: "9001" } }],
    items: [{ id: "item_1", quantity: 2 }],
    fulfillments: [fulfillment],
  };
  const externalOrder = {
    id: 9001,
    externalOrderReference: "medusa:order_1",
    orderItems: [{ externalOrderItemReference: "item_1", quantity: 2, state: "SENT" }],
  };
  const receipts = new Map();
  const shipped = [];
  const emitted = [];
  const locks = new Map();
  const locking = {
    async acquire(key) {
      for (const value of Array.isArray(key) ? key : [key]) {
        if (locks.has(value)) throw new Error("Locked");
        locks.set(value, true);
      }
    },
    async release(key) {
      for (const value of Array.isArray(key) ? key : [key]) locks.delete(value);
    },
    async execute(key, task) {
      while (locks.has(key)) await new Promise((resolve) => setTimeout(resolve, 1));
      await this.acquire(key);
      try {
        return await task();
      } finally {
        await this.release(key);
      }
    },
  };
  const service = {
    async getOrder() {
      return structuredClone(externalOrder);
    },
    async getShipments() {
      return [payload().data.shipment];
    },
    verifyWebhookSignature(_raw, signature) {
      return signature === "valid";
    },
    async listWebhookReceipts(filters) {
      return [...receipts.values()]
        .filter(
          (receipt) =>
            (!filters.id || receipt.id === filters.id) &&
            (!filters.status || receipt.status === filters.status) &&
            (!filters.resource_key || receipt.resource_key === filters.resource_key) &&
            (!filters.created_at?.$gt || receipt.created_at > filters.created_at.$gt) &&
            (!filters.next_attempt_at?.$lte ||
              receipt.next_attempt_at <= filters.next_attempt_at.$lte),
        )
        .map((receipt) => structuredClone(receipt));
    },
    async createWebhookReceipts(input) {
      if (receipts.has(input.id)) throw new Error("Duplicate");
      const receipt = { status: "pending", attempts: 0, created_at: new Date(), ...input };
      receipts.set(receipt.id, receipt);
      return structuredClone(receipt);
    },
    async retrieveWebhookReceipt(id) {
      return structuredClone(receipts.get(id));
    },
    async updateWebhookReceipts(input) {
      Object.assign(receipts.get(input.id), input);
      return structuredClone(receipts.get(input.id));
    },
  };
  const fulfillmentService = {
    async retrieveFulfillment() {
      return structuredClone(fulfillment);
    },
    async updateFulfillment(_id, update) {
      const next = structuredClone(update);
      if (next.labels) {
        next.labels = next.labels.map((label, index) => ({
          ...(fulfillment.labels.find((existing) => existing.id === label.id) ?? {}),
          ...label,
          id: label.id ?? `label_${index + 1}`,
        }));
      }
      Object.assign(fulfillment, next);
      return structuredClone(fulfillment);
    },
  };
  container.register({
    logger: asValue(logger),
    spreadconnect: asValue(service),
    query: asValue({
      async graph({ entity, options }) {
        assert.equal(entity, "order");
        const data = structuredClone(order);
        return { data: options?.isList === false ? data : [data] };
      },
    }),
    [Modules.LOCKING]: asValue(locking),
    [Modules.FULFILLMENT]: asValue(fulfillmentService),
    [Modules.ORDER]: asValue({
      async registerShipment(data) {
        shipped.push(data);
      },
      async revertLastVersion() {
        shipped.pop();
      },
    }),
    [Modules.EVENT_BUS]: asValue({
      async emit(messages) {
        emitted.push(...messages);
      },
      async releaseGroupedEvents() {},
      async clearGroupedEvents() {},
    }),
  });
  return {
    container,
    service,
    fulfillmentService,
    fulfillment,
    order,
    externalOrder,
    receipts,
    shipped,
    emitted,
    locks,
  };
}

async function run(h, value = payload()) {
  return (
    await handleSpreadconnectShipmentSentWebhookWorkflow(h.container).run({
      input: { payload: value },
    })
  ).result;
}

async function receive(h, value = payload()) {
  return (await receiveSpreadconnectWebhookWorkflow(h.container).run({ input: { payload: value } }))
    .result.receipt_id;
}

async function processReceipt(h, id) {
  return (
    await processSpreadconnectWebhookReceiptWorkflow(h.container).run({ input: { receipt_id: id } })
  ).result;
}

describe("Spreadconnect shipment SDK contract", () => {
  it("accepts nested SDK shipment payloads and shipments without tracking", () => {
    assert.equal(isShipmentSentWebhookPayload(payload()), true);
    assert.equal(
      isShipmentSentWebhookPayload(payload({ tracking: undefined, sentDate: undefined })),
      true,
    );
  });
  it("rejects malformed shipment identifiers, references, dates, and tracking", () => {
    for (const fields of [
      { id: undefined },
      { orderId: NaN },
      { id: 0 },
      { id: "101" },
      { externalOrderItemReferences: [4] },
      { tracking: [{ code: 5 }] },
      { sentDate: "invalid" },
    ]) {
      assert.equal(isShipmentSentWebhookPayload(payload(fields)), false);
    }
    assert.equal(isShipmentSentWebhookPayload({ eventType: "Shipment.sent", data: {} }), false);
  });
  it("uses SDK order and shipment methods and normalizes failures", async () => {
    const calls = [];
    const client = new SpreadconnectApiService(
      { baseUrl: "https://api.example", token: "test" },
      logger,
      async () => ({
        orders: {
          async get(id) {
            calls.push(["get", id]);
            return { status: 200, data: { id: 9001 } };
          },
          async get_shipments(id) {
            calls.push(["shipments", id]);
            return { status: 200, data: [payload().data.shipment] };
          },
        },
      }),
    );
    assert.equal((await client.getOrder("9001")).id, 9001);
    assert.equal((await client.getShipments("9001"))[0].id, 101);
    assert.deepEqual(calls, [
      ["get", "9001"],
      ["shipments", "9001"],
    ]);
    const failing = new SpreadconnectApiService(
      { baseUrl: "https://api.example", token: "test" },
      logger,
      async () => ({
        orders: {
          async get() {
            return { status: 503 };
          },
        },
      }),
    );
    await assert.rejects(failing.getOrder("9001"), { retryable: true });
  });
});

describe("Spreadconnect shipment workflows", () => {
  it("updates tracking, registers full quantities, and emits shipment.created", async () => {
    const h = harness();
    const result = await run(h);
    assert.equal(result.status, "completed");
    assert.ok(h.fulfillment.shipped_at);
    assert.equal(h.fulfillment.data.shipping_type.id, "standard");
    assert.equal(h.fulfillment.data.spreadconnect_status, "shipped");
    assert.equal(h.fulfillment.data.spreadconnect_shipments["101"].sent_at, "2026-10-06T10:00:00Z");
    assert.deepEqual(h.shipped[0].items, [{ id: "item_1", quantity: 2 }]);
    assert.equal(h.fulfillment.labels.length, 1);
    assert.equal(h.fulfillment.labels[0].tracking_number, "TRACK1");
    assert.equal(h.fulfillment.labels[0].label_url, "");
    assert.equal(h.emitted.filter((event) => event.name === "shipment.created").length, 1);
    assert.equal(h.locks.size, 0);
  });
  it("handles duplicate and concurrent events without a second shipment", async () => {
    const h = harness();
    await Promise.all([run(h), run(h)]);
    await run(h);
    assert.equal(h.shipped.length, 1);
    assert.equal(h.fulfillment.labels.length, 1);
    assert.equal(h.locks.size, 0);
  });
  it("stores partial shipments until all fulfillment items have SENT state", async () => {
    const h = harness();
    h.fulfillment.items.push({ id: "fi_2", line_item_id: "item_2", quantity: 1 });
    h.order.items.push({ id: "item_2", quantity: 1 });
    h.externalOrder.orderItems.push({
      externalOrderItemReference: "item_2",
      quantity: 1,
      state: "IN_PRODUCTION",
    });
    assert.equal((await run(h)).reason, "partial_shipment");
    assert.equal(h.shipped.length, 0);
    assert.equal(h.fulfillment.shipped_at, null);
    assert.equal(h.fulfillment.labels.length, 1);
    h.externalOrder.orderItems[1].state = "SENT";
    await run(
      h,
      payload({ id: 102, externalOrderItemReferences: ["item_2"], tracking: [{ code: "TRACK2" }] }),
    );
    assert.equal(h.shipped.length, 1);
    assert.equal(h.fulfillment.labels.length, 2);
    assert.deepEqual(Object.keys(h.fulfillment.data.spreadconnect_shipments), ["101", "102"]);
  });
  it("does not infer split quantities from an item reference", () => {
    const h = harness();
    h.externalOrder.orderItems[0].state = "IN_PRODUCTION";
    assert.equal(areFulfillmentItemsSent(h.fulfillment, h.externalOrder), false);
    assert.equal(areFulfillmentItemsSent(h.fulfillment, { orderItems: [] }), false);
    assert.equal(areFulfillmentItemsSent({ items: [] }, h.externalOrder), false);
  });
  it("handles inventory kits through the Medusa shipment workflow", async () => {
    const h = harness();
    h.fulfillment.items[0].inventory_item_id = "inv_1";
    h.fulfillment.items[0].quantity = 6;
    h.order.items[0].variant = {
      manage_inventory: true,
      inventory_items: [{ inventory: { id: "inv_1" }, required_quantity: 3 }],
    };
    await run(h);
    assert.equal(Number(h.shipped[0].items[0].quantity), 2);
  });
  it("ships orders without tracking and applies later tracking without a new shipment", async () => {
    const h = harness();
    h.service.getShipments = async () => [];
    await run(h, payload({ tracking: undefined }));
    assert.equal(h.fulfillment.labels.length, 0);
    await run(h);
    assert.equal(h.fulfillment.labels.length, 1);
    assert.equal(h.shipped.length, 1);
  });
  it("ignores canceled orders, canceled fulfillments, and external ID mismatches", async () => {
    for (const mutate of [
      (h) => {
        h.order.status = "canceled";
      },
      (h) => {
        h.fulfillment.canceled_at = new Date();
      },
      (h) => {
        h.fulfillment.data.spreadconnect_order_id = "other";
        h.order.shipping_methods[0].data.spreadconnect_order_id = "other";
      },
      (h) => {
        h.externalOrder.externalOrderReference = "medusa:order_other";
      },
    ]) {
      const h = harness();
      mutate(h);
      assert.equal((await run(h)).status, "ignored");
      assert.equal(h.shipped.length, 0);
      assert.equal(h.fulfillment.shipped_at, null);
    }
  });
  it("rejects shipment references that do not belong to the external order", async () => {
    const h = harness();
    const result = await run(h, payload({ externalOrderItemReferences: ["item_other"] }));
    assert.equal(result.reason, "shipment_item_mismatch");
    assert.equal(h.shipped.length, 0);
    assert.equal(h.fulfillment.labels.length, 0);
  });
  it("resolves a missing external reference through the SDK order read", async () => {
    const h = harness();
    assert.equal(
      (await run(h, payload({ externalOrderReference: undefined }))).status,
      "completed",
    );
  });
});

describe("Spreadconnect durable webhook receipts", () => {
  it("deduplicates concurrent deliveries and ignores JSON property order", async () => {
    const h = harness();
    const value = payload();
    const reordered = { data: value.data, eventType: value.eventType };
    const ids = await Promise.all([receive(h, value), receive(h, reordered)]);
    assert.equal(ids[0], ids[1]);
    assert.equal(h.receipts.size, 1);
    await Promise.all(ids.map((id) => processReceipt(h, id)));
    assert.equal(h.shipped.length, 1);
    assert.equal(h.receipts.get(ids[0]).status, "completed");
  });
  it("retains a shipment that arrives before Order.processed creates the fulfillment", async () => {
    const h = harness();
    const id = await receive(h);
    h.order.fulfillments = [];
    assert.equal((await processReceipt(h, id)).reason, "fulfillment_not_found");
    assert.equal(h.receipts.get(id).status, "pending");
    h.order.fulfillments = [h.fulfillment];
    h.receipts.get(id).next_attempt_at = new Date(0);
    await processReceipt(h, id);
    assert.equal(h.receipts.get(id).status, "completed");
    assert.equal(h.shipped.length, 1);
  });
  it("retries transport failures and releases both locks", async () => {
    const h = harness();
    const id = await receive(h);
    const getOrder = h.service.getOrder;
    h.service.getOrder = async () => {
      throw new Error("External failure");
    };
    await processReceipt(h, id);
    assert.equal(h.receipts.get(id).status, "pending");
    assert.match(h.receipts.get(id).last_error, /Error$/);
    assert.ok(h.receipts.get(id).next_attempt_at > new Date());
    assert.equal(h.locks.size, 0);
    h.service.getOrder = getOrder;
    h.receipts.get(id).next_attempt_at = new Date(0);
    await processReceipt(h, id);
    assert.equal(h.receipts.get(id).status, "completed");
  });
  it("retries a failed local update without an external cancellation", async () => {
    const h = harness();
    const id = await receive(h);
    const update = h.fulfillmentService.updateFulfillment;
    let failed = false;
    h.fulfillmentService.updateFulfillment = async (...args) => {
      if (!failed) {
        failed = true;
        throw new Error("Database unavailable");
      }
      return update(...args);
    };
    await processReceipt(h, id);
    assert.equal(h.receipts.get(id).status, "pending");
    h.receipts.get(id).next_attempt_at = new Date(0);
    await processReceipt(h, id);
    assert.equal(h.shipped.length, 1);
  });
  it("acknowledges only after storage and rejects invalid signatures without storage", async () => {
    const h = harness();
    const responses = [];
    const response = {
      status(code) {
        responses.push(code);
        return this;
      },
      json(body) {
        if (responses.at(-1) === 202) assert.equal(h.receipts.size, 1);
        responses.push(body);
        return this;
      },
    };
    await POST(
      {
        scope: h.container,
        body: payload(),
        rawBody: Buffer.from("{}"),
        get() {
          return "invalid";
        },
      },
      response,
    );
    assert.equal(h.receipts.size, 0);
    assert.equal(responses[0], 401);
    await POST(
      {
        scope: h.container,
        body: payload(),
        rawBody: Buffer.from("{}"),
        get() {
          return "valid";
        },
      },
      response,
    );
    assert.deepEqual(responses.slice(-2), [202, ["accepted"]]);
    await new Promise((resolve) => setTimeout(resolve, 30));
  });
  it("does not acknowledge when receipt storage fails", async () => {
    const h = harness();
    h.service.createWebhookReceipts = async () => {
      throw new Error("Storage unavailable");
    };
    let responded = false;
    await assert.rejects(
      POST(
        {
          scope: h.container,
          body: payload(),
          rawBody: Buffer.from("{}"),
          get() {
            return "valid";
          },
        },
        {
          status() {
            responded = true;
            return this;
          },
          json() {},
        },
      ),
    );
    assert.equal(responded, false);
  });
  it("the scheduled worker recovers a partial shipment without another delivery", async () => {
    const h = harness();
    const id = await receive(h);
    h.externalOrder.orderItems[0].state = "IN_PRODUCTION";
    await processReceipt(h, id);
    h.externalOrder.orderItems[0].state = "SENT";
    h.receipts.get(id).next_attempt_at = new Date(0);
    await retryJob(h.container);
    assert.equal(h.receipts.get(id).status, "completed");
    assert.equal(h.shipped.length, 1);
  });
  it("reconciles Order.processed and Order.needs-action through durable receipts", async () => {
    const h = harness();
    for (const eventType of ["Order.processed", "Order.needs-action"]) {
      const id = await receive(h, {
        eventType,
        data: { order: { id: 9001, externalOrderReference: "medusa:order_1" } },
      });
      await processReceipt(h, id);
      assert.equal(h.receipts.get(id).status, "completed");
    }
    assert.equal(h.locks.size, 0);
  });
  it("ignores a cancellation whose external order ID does not match stored data", async () => {
    const h = harness();
    const id = await receive(h, {
      eventType: "Order.cancelled",
      data: { order: { id: 9002, externalOrderReference: "medusa:order_1" } },
    });
    await processReceipt(h, id);
    assert.equal(h.receipts.get(id).status, "ignored");
    assert.equal(h.order.status, "pending");
    assert.equal(h.locks.size, 0);
  });
  it("keeps richer tracking data when a retry has fewer fields", () => {
    let data = mergeShipmentData({}, [payload().data.shipment]);
    data = mergeShipmentData(data, [payload({ tracking: [{ code: "TRACK1" }] }).data.shipment]);
    assert.equal(shipmentTrackingLabels(data)[0].tracking_url, "https://carrier.example/track/1");
  });
});

describe("article receipt recovery", () => {
  it("holds the product lock through completion and skips a superseded receipt", async () => {
    const h = harness();
    const id = await receive(h, {
      eventType: "Article.removed",
      data: { pointOfSaleId: 1, articleId: 42 },
    });
    const older = h.receipts.get(id);
    older.created_at = new Date("2026-01-01");
    h.receipts.set("newer", {
      id: "newer",
      resource_key: older.resource_key,
      status: "completed",
      created_at: new Date("2026-01-02"),
    });
    const update = h.service.updateWebhookReceipts;
    h.service.updateWebhookReceipts = async (input) => {
      assert.equal(h.locks.has("spreadconnect:product-sync"), true);
      return update(input);
    };
    assert.deepEqual(await processReceipt(h, id), { status: "ignored", reason: "superseded" });
    assert.equal(h.locks.size, 0);
  });

  it("retries a failed article lookup and completes without another delivery", async () => {
    const h = harness();
    let calls = 0;
    h.container.register({
      [Modules.PRODUCT]: asValue({
        async listProducts() {
          if (++calls === 1) throw new Error("Database unavailable");
          return [];
        },
      }),
    });
    const id = await receive(h, {
      eventType: "Article.removed",
      data: { pointOfSaleId: 1, articleId: 42 },
    });
    assert.equal((await processReceipt(h, id)).status, "pending");
    h.receipts.get(id).next_attempt_at = new Date(0);
    assert.equal((await processReceipt(h, id)).status, "completed");
    assert.equal(h.receipts.get(id).attempts, 2);
    assert.equal(h.locks.size, 0);
  });
});
