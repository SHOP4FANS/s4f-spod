const assert = require("node:assert/strict");
const { it } = require("node:test");
const { fixture, makeLogger } = require("./helpers/plugin.cjs");
const m = require("../.medusa/server/src/providers/spreadconnect-fulfillment/mapper.js");
const Provider =
  require("../.medusa/server/src/providers/spreadconnect-fulfillment/service.js").default;
const address = {
  first_name: "Alex",
  last_name: "Example",
  address_1: "Example Street 1",
  city: "Berlin",
  country_code: "de",
  postal_code: "10115",
  phone: "123",
};
const context = () => ({
  id: "cart",
  shipping_address: { ...address },
  items: [
    {
      id: "item",
      sku: fixture("articles.get").data.variants[0].sku,
      quantity: 1,
      unit_price: 39.99,
    },
  ],
});
const quote = (c) =>
  m.mapCartContextToQuoteOrder({
    context: c,
    rateData: { email: "alex@example.invalid", currency_code: "EUR" },
    preferredType: "STANDARD",
    externalOrderReference: "quote",
  });
const order = () => ({
  id: "order",
  email: "alex@example.invalid",
  currency_code: "eur",
  shipping_address: { ...address },
  items: [{ id: "item", variant_sku: "SKU", unit_price: 39.99 }],
});
const confirm = (o, items = [{ line_item_id: "item", quantity: 1 }]) =>
  m.mapOrderAndFulfillmentItemsToConfirmedOrder({ order: o, items, preferredType: "EXPRESS" });
it("numeric conversion supports Medusa raw values and rejects non-finite data", () => {
  for (const value of [0, "0", { value: "0" }, { value: { value: 0 } }])
    assert.equal(m.toFiniteNumber(value, "price"), 0);
  for (const value of [NaN, Infinity, -Infinity, null, undefined, "", " ", "no", [], {}, true])
    assert.throws(() => m.toFiniteNumber(value, "price"), /finite number/);
  assert.equal(m.toFiniteNumber("39.99", "price"), 39.99);
});
it("rate data respects explicit, nested cart, and top-level precedence", () => {
  assert.deepEqual(
    m.validateRateData(
      { email: " explicit@example.invalid ", currency_code: " eur " },
      {
        email: "top@example.invalid",
        currency_code: "usd",
        cart: { email: "cart@example.invalid", currency_code: "gbp" },
      },
    ),
    { email: "explicit@example.invalid", currency_code: "EUR" },
  );
  assert.deepEqual(
    m.validateRateData(null, { cart: { email: "cart@example.invalid", currency_code: "gbp" } }),
    { email: "cart@example.invalid", currency_code: "GBP" },
  );
  assert.throws(() => m.validateRateData({}, []), /email/);
  for (const type of ["STANDARD", "EXPRESS"]) assert.equal(m.validatePreferredType(type), type);
  for (const type of ["standard", "PREMIUM", "", undefined])
    assert.throws(() => m.validatePreferredType(type), /STANDARD or EXPRESS/);
});
it("quote mapping retains decimal prices, address fields, SKU precedence, and NEW state", () => {
  const c = context();
  Object.assign(c.shipping_address, {
    last_name: "",
    company: " Company ",
    address_2: " Unit 2 ",
    province: " BE ",
  });
  c.items[0].quantity = { value: "2" };
  c.items[0].unit_price = { value: "39.99" };
  c.items[0].variant_sku = "ignored";
  const result = quote(c);
  assert.equal(result.shipping.address.lastName, "Company");
  assert.equal(result.shipping.address.company, "Company");
  assert.equal(result.shipping.address.streetAnnex, "Unit 2");
  assert.equal(result.shipping.address.state, "BE");
  assert.equal(result.shipping.address.country, "DE");
  assert.equal(result.phone, "123");
  assert.equal(result.state, "NEW");
  assert.equal(result.origin, "medusa");
  assert.deepEqual(result.shipping.customerPrice, { amount: 0, currency: "EUR" });
  assert.deepEqual(result.orderItems[0], {
    sku: c.items[0].sku,
    quantity: 2,
    externalOrderItemReference: "item",
    customerPrice: { amount: 39.99, currency: "EUR" },
  });
  delete c.items[0].sku;
  assert.equal(quote(c).orderItems[0].sku, "ignored");
  delete c.items[0].variant_sku;
  c.items[0].variant = { sku: "nested" };
  assert.equal(quote(c).orderItems[0].sku, "nested");
});
it("quote mapping rejects missing address fields, invalid quantities, empty items, and invalid prices", () => {
  const c = context();
  c.shipping_address = null;
  assert.throws(() => quote(c), /shipping address/);
  for (const key of ["last_name", "address_1", "city", "country_code", "postal_code", "phone"]) {
    const c = context();
    c.shipping_address[key] = "";
    assert.throws(() => quote(c), /address|phone/);
  }
  for (const quantity of [0, -1, 0.5, Infinity, "bad"]) {
    const c = context();
    c.items[0].quantity = quantity;
    assert.throws(() => quote(c), /quantity/);
  }
  for (const items of [[], undefined, {}])
    assert.throws(() => quote({ ...context(), items }), /shippable item/);
  const invalid = context();
  invalid.items[0].unit_price = "bad";
  assert.throws(() => quote(invalid), /unit price/);
});
it("confirmed payload validates identity and linkage and uses fulfillment quantities", () => {
  for (const [key, value, pattern] of [
    ["id", "", /order ID/],
    ["email", "bad", /email/],
    ["currency_code", "EU", /currency/],
  ])
    assert.throws(() => confirm({ ...order(), [key]: value }), pattern);
  assert.throws(() => confirm(order(), [{ quantity: 1 }]), /not linked/);
  assert.throws(() => confirm(order(), [{ line_item_id: "unknown", quantity: 1 }]), /not linked/);
  const result = confirm(order(), [{ line_item_id: "item", sku: "override", quantity: 2 }]);
  assert.equal(result.externalOrderReference, "medusa:order");
  assert.equal(result.state, "CONFIRMED");
  assert.equal(result.orderItems[0].quantity, 2);
  assert.equal(result.orderItems[0].sku, "override");
  assert.deepEqual(result.shipping.customerPrice, { amount: 0, currency: "EUR" });
});
it("shipping response mapping retains captured decimal prices and tax values", () => {
  const response = fixture("orders.create").data;
  const result = m.mapQuoteOrderResponse(response, "eur");
  assert.equal(result.orderId, "900000001");
  assert.equal(result.shippingPrice.amount, response.shipping.price.amount);
  assert.equal(result.shippingPrice.tax_rate, response.shipping.price.taxRate);
  assert.equal(result.shippingPrice.tax_amount, response.shipping.price.taxAmount);
  assert.equal(result.shippingType.id, response.shipping.type.id);
  assert.deepEqual(m.normalizeShippingType({ id: " id " }), {
    id: "id",
    company: null,
    name: null,
    description: null,
  });
  assert.deepEqual(
    m.normalizeShippingPrice(
      { amount: 0, currency: "eur", taxRate: NaN, taxAmount: Infinity },
      "EUR",
    ),
    { amount: 0, currency: "EUR", tax_rate: null, tax_amount: null },
  );
  assert.throws(() => m.mapConfirmedOrderResponse(response, "EUR"), /did not confirm/);
  response.state = "CONFIRMED";
  response.orderReference = undefined;
  response.externalOrderReference = " ";
  const confirmed = m.mapConfirmedOrderResponse(response, "EUR");
  assert.equal(confirmed.orderReference, null);
  assert.equal(confirmed.externalOrderReference, null);
  for (const shipping of [
    undefined,
    {},
    { type: { id: "type" }, price: { amount: 1, currency: "USD" } },
  ])
    assert.throws(() => m.mapQuoteOrderResponse({ id: 1, shipping }, "EUR"));
});
it("provider uses captured order responses for quotes, generates distinct references, and cancels each quote", async () => {
  const provider = new Provider(
    { logger: makeLogger() },
    { baseUrl: "https://example.invalid", token: "fixture" },
  );
  const refs = [],
    canceled = [];
  provider.client_ = {
    createOrder: async (payload) => {
      refs.push(payload.externalOrderReference);
      return fixture("orders.create").data;
    },
    cancelOrderWithRetry: async (...args) => canceled.push(args),
  };
  const option = (await provider.getFulfillmentOptions())[0];
  for (let i = 0; i < 2; i++) {
    const result = await provider.calculatePrice(
      option,
      { email: "alex@example.invalid", currency_code: "eur" },
      context(),
    );
    assert.equal(result.calculated_amount, fixture("orders.create").data.shipping.price.amount);
  }
  assert.notEqual(refs[0], refs[1]);
  assert.deepEqual(canceled, [
    ["900000001", 3],
    ["900000001", 3],
  ]);
});
it("provider does not cancel nonexistent quotes and rejects invalid input before external calls", async () => {
  const provider = new Provider(
    { logger: makeLogger() },
    { baseUrl: "https://example.invalid", token: "fixture" },
  );
  provider.client_ = {
    createOrder: async () => {
      throw new Error("offline");
    },
  };
  const option = (await provider.getFulfillmentOptions())[0];
  await assert.rejects(
    provider.calculatePrice(
      option,
      { email: "alex@example.invalid", currency_code: "eur" },
      context(),
    ),
    /offline/,
  );
  for (const data of [null, [], "invalid"])
    assert.equal(await provider.canCalculate({ data }), false);
  for (const changed of [
    { integration: "other" },
    { is_return: true },
    { id: "unknown" },
    { preferred_type: "EXPRESS" },
  ])
    assert.equal(await provider.validateOption({ ...option, ...changed }), false);
  for (const [data, items, o] of [
    [{}, [], order()],
    [{ integration: "spreadconnect" }, null, order()],
    [{ integration: "spreadconnect" }, [], undefined],
  ])
    await assert.rejects(provider.createFulfillment(data, items, o, {}), /Invalid Spreadconnect/);
});
