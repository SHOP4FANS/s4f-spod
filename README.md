# Spreadconnect for Medusa 2

`s4f-spreadconnect` imports Spreadconnect products and provides native Medusa
shipping, checkout, and fulfillment integration. This version targets Medusa
`2.12.4`.

Spreadconnect Standard and Express are calculated Medusa Shipping Options.
Storefronts use only Medusa's standard Store API. When an order's Medusa
Payment Collection is fully captured, the plugin creates a normal Medusa
Fulfillment. The fulfillment provider then creates the production order at
Spreadconnect.

## Installation and configuration

Register both the plugin and its fulfillment provider in `medusa-config.ts`:

```ts
import { defineConfig } from "@medusajs/framework/utils";

export default defineConfig({
  plugins: [
    {
      resolve: "s4f-spreadconnect",
      options: {
        baseUrl: process.env.SPREADCONNECT_BASE_URL,
        token: process.env.SPREADCONNECT_TOKEN,
        medusaUrl: `${process.env.MEDUSA_BACKEND_URL}/spreadconnect/webhooks`,
        webhookSecret: process.env.SPREADCONNECT_WEBHOOK_SECRET,
        defaultCurrencyCode: "eur",
        defaultStockLocationId: process.env.SPREADCONNECT_DEFAULT_STOCK_LOCATION_ID,
        shippingProfileId: process.env.SPREADCONNECT_SHIPPING_PROFILE_ID,
        fulfillmentProviderId: "spreadconnect_spreadconnect",
      },
    },
  ],
  modules: [
    {
      resolve: "@medusajs/medusa/fulfillment",
      options: {
        providers: [
          {
            resolve: "s4f-spreadconnect/providers/spreadconnect-fulfillment",
            id: "spreadconnect",
            options: {
              baseUrl: process.env.SPREADCONNECT_BASE_URL,
              token: process.env.SPREADCONNECT_TOKEN,
            },
          },
        ],
      },
    },
  ],
});
```

Required environment variables:

```dotenv
SPREADCONNECT_BASE_URL=https://...
SPREADCONNECT_TOKEN=...
SPREADCONNECT_WEBHOOK_SECRET=...
SPREADCONNECT_DEFAULT_STOCK_LOCATION_ID=sloc_...
SPREADCONNECT_SHIPPING_PROFILE_ID=sp_...
MEDUSA_BACKEND_URL=http://localhost:9000
```

The token is configured separately for the plugin module and fulfillment
provider because Medusa modules are isolated. The fulfillment provider does not
inject the product/webhook module.

The default fulfillment provider ID is `spreadconnect_spreadconnect`: Medusa
composes it from the provider's static identifier (`spreadconnect`) and
configured ID (`spreadconnect`). If the provider is registered with a different
`id`, set the resulting full ID in the plugin option `fulfillmentProviderId`.

## Medusa fulfillment setup

Configure the following through Medusa Admin or the corresponding Admin APIs:

1. Create or choose the Stock Location used for Spreadconnect.
2. Enable `spreadconnect_spreadconnect` on that Stock Location.
3. Create a Fulfillment Set for the location.
4. Add a Service Zone covering the supported destination countries.
5. Create or choose the Shipping Profile used by Spreadconnect products.
6. Ensure imported Spreadconnect products use that Shipping Profile. Set
   `shippingProfileId` to make product imports assign it.
7. In the Service Zone, create two Shipping Options with price type
   `calculated`, the Spreadconnect provider, and the same Shipping Profile.

The provider exposes exactly these fulfillment options:

```ts
[
  {
    id: "spreadconnect-standard",
    name: "Spreadconnect Standard",
    integration: "spreadconnect",
    preferred_type: "STANDARD",
    is_return: false,
  },
  {
    id: "spreadconnect-express",
    name: "Spreadconnect Express",
    integration: "spreadconnect",
    preferred_type: "EXPRESS",
    is_return: false,
  },
];
```

Choose `spreadconnect-standard` for the Standard Shipping Option and
`spreadconnect-express` for Express. The provider rejects mismatched IDs and
`preferred_type` values.

## Storefront checkout

No plugin-specific Store API routes are used. List the options for a cart:

```ts
const { shipping_options } = await sdk.store.fulfillment.listCartOptions({
  cart_id: cart.id,
});
```

Medusa 2.12.4 does not include the cart email and currency in the provider
context of the explicit calculate route. Pass both through its normal `data`
field:

```ts
const rateData = {
  email: cart.email,
  currency_code: cart.currency_code,
};

const { shipping_option } = await sdk.store.fulfillment.calculate(shippingOptionId, {
  cart_id: cart.id,
  data: rateData,
});
```

Add the selected option as a normal Shipping Method, using the same calculation
data:

```ts
await sdk.store.cart.addShippingMethod(cart.id, {
  option_id: shippingOptionId,
  data: rateData,
});
```

Then complete the cart normally:

```ts
const result = await sdk.store.cart.complete(cart.id);
```

`email` and `currency_code` are validated and used for the Spreadconnect quote.
They are stored in normalized form in `shipping_method.data` so Medusa can
refresh calculated shipping prices after the method has been added to the cart.
Stored provider data is normalized to:

```ts
{
  integration: "spreadconnect",
  preferred_type: "STANDARD", // or "EXPRESS"
  email: "buyer@example.com",
  currency_code: "EUR",
}
```

`preferred_type` is determined server-side from the selected Shipping Option;
storefront attempts to override it are discarded.

## Shipping quote behavior

Each calculation creates one temporary Spreadconnect order with state `NEW` and
the selected `preferredType`. The returned shipping type, price, and currency
are validated. Spreadconnect amounts are passed to Medusa unchanged in major
units and marked tax-inclusive.

The quote order is canceled in a `finally` block. Transient cancellation errors
are retried up to three total attempts. If it still cannot be canceled, the
calculation fails and logs only the external order ID and technical error class.
It does not log the API token or customer/address payload.

Standard and Express are calculated independently. An unavailable Express rate
does not prevent Standard from succeeding.

## Payment reconciliation and production

The subscriber listens to both:

```text
order.placed
payment.captured
```

Both events are reconciliation signals only. They start the same workflow. The
workflow resolves the Medusa Order and Payment Collection, acquires an
order-scoped lock, and reloads all decision data inside that lock.

Production starts only when both of these stored Medusa conditions are true:

```ts
paymentCollection.status === "completed";
paymentCollection.captured_amount >= paymentCollection.amount;
```

The plugin does not call a Payment Provider, consume Stripe webhooks, inspect
Stripe-specific fields, mark Payments as paid, or bypass Medusa capture logic.

- With auto-capture, `order.placed` can create the Fulfillment immediately.
- With manual capture, `order.placed` exits without mutation while the
  collection is `authorized`; a later `payment.captured` retries reconciliation.
- Partial captures never start production.
- With multiple Payments, the whole Payment Collection must be completed and
  fully captured.
- If `payment.captured` arrives before the Order link exists, it exits without
  mutation. The later `order.placed` event reconciles the Order.

Within the lock, the workflow verifies the configured fulfillment provider ID,
ignores non-Spreadconnect orders, subtracts quantities in active Fulfillments,
and selects only shippable items belonging to the selected Shipping Option's
Shipping Profile. Existing non-canceled Spreadconnect Fulfillments prevent a
second external handoff.

Eligible orders are passed to Medusa's
`createOrderFulfillmentWorkflow`. Only the fulfillment provider's
`createFulfillment` creates a production Spreadconnect order. It sends state
`CONFIRMED`, a stable `medusa:<order_id>` reference, the chosen
`preferredType`, the actual Fulfillment Items, and Medusa customer prices.

The provider stores external state only in `fulfillment.data`, including:

```ts
{
  integration: "spreadconnect",
  medusa_order_id: "order_...",
  spreadconnect_order_id: "12345",
  spreadconnect_order_reference: "67890",
  external_order_reference: "medusa:order_...",
  preferred_type: "STANDARD",
  shipping_type: {
    id: "...",
    company: null,
    name: "...",
    description: null,
  },
  shipping_price: {
    amount: 4.95,
    currency: "EUR",
    tax_rate: 19,
    tax_amount: 0.79,
  },
}
```

Missing external order IDs, unconfirmed responses, or missing shipping types
cause fulfillment creation to fail.

## Fulfilled versus shipped

A successfully created Medusa Fulfillment means the order was handed to
Spreadconnect and production may start. The affected quantities are
`fulfilled`; they are not automatically `shipped`.

Shipment/tracking updates from `Shipment.sent` require a separate webhook
integration and are outside this refactor.

## Canceling and manual Admin fulfillment

Cancel a Spreadconnect Fulfillment through Medusa's standard fulfillment
cancellation flow. The provider uses only
`fulfillment.data.spreadconnect_order_id`.

Already canceled orders and definitive `404` responses are handled
idempotently. If Spreadconnect refuses cancellation because production or
shipping has started, the provider throws and Medusa does not mark the
Fulfillment canceled.

Creating a Fulfillment manually in Medusa Admin invokes the provider immediately
and therefore creates the confirmed Spreadconnect order independently of the
automatic payment-reconciliation workflow.

Return Fulfillments are not supported and fail with an explicit error.

## Product and webhook integration

The product webhook endpoint remains:

```text
POST /spreadconnect/webhooks
```

It verifies `X-SPRD-SIGNATURE` as a Base64 SHA-256 HMAC of the raw request body
using `webhookSecret`. `Article.added`, `Article.updated`, and
`Article.removed` synchronize products and inventory. Imported `d2cPrice`
values are stored as provided; tax-inclusive interpretation remains a Medusa
currency/region configuration concern.

## Breaking changes and database cleanup

This release removes the custom checkout routes:

```text
GET  /store/spreadconnect/carts/:cart_id/shipping-types
POST /store/spreadconnect/carts/:cart_id/shipping-type
```

It also removes the custom checkout workflows, draft-order cleanup job,
checkout module, order-sync module, and order-placed confirmation subscriber.
Update storefronts to the standard SDK calls above.

No destructive migration is shipped for existing development databases. The
old table is unused and may be removed manually:

```sql
DROP TABLE IF EXISTS spreadconnect_order_sync;
```

## Live stock checks

The plugin uses the Spreadconnect SDK method `stocks.get(sku)` to check current stock.
It does not use the daily inventory snapshot for these checks.

The plugin checks stock when a customer:

- Creates a cart with items.
- Adds items to a cart.
- Updates a cart item.
- Creates a payment session through the Store API.
- Completes a cart.

The check adds quantities across cart lines that share a Spreadconnect SKU.
An item update uses the new quantity in place of the old quantity.
The plugin identifies Spreadconnect variants from stored product data, variant metadata, or the configured shipping profile.
Customer-supplied cart metadata cannot disable the check.

If stock is insufficient, checkout stops before Medusa creates the order or authorizes its payment.
If Spreadconnect cannot confirm stock, checkout also stops.
The same rule blocks cart changes and payment-session creation.
A retry for an already completed cart does not require another stock check.

### Frontend errors

The standard Store API returns HTTP `400` with one of these codes:

- `spreadconnect_insufficient_stock`: Show the stock message. Ask the customer to reduce the quantity or remove the item.
- `spreadconnect_stock_check_failed`: Explain that stock could not be confirmed. Allow the customer to retry.

Example response:

```json
{
  "type": "invalid_data",
  "code": "spreadconnect_insufficient_stock",
  "message": "Spreadconnect has insufficient stock for variant variant_123 (SKU SC-123). Requested: 3. Available: 2."
}
```

Use `code` to select the frontend behavior. Do not parse the message.
The message identifies the first variant that failed the check.
The frontend must not continue checkout after either error.

### Payment and stock limits

A stock lookup does not reserve stock. Another customer can purchase stock after a successful check.
These checks prevent new order creation and payment authorization by the Medusa cart completion workflow when validation fails.
They cannot prevent an external provider from charging an existing payment session independently.
A payment that occurred before checkout validation is outside this guarantee.
Medusa retains its existing payment compensation behavior.

For a strict no-charge policy, the host payment integration must defer payment authorization until Medusa completes stock validation.
Custom payment routes must call `validatePaymentCollectionStockWorkflow` before they create a payment session.
Custom order routes that bypass Medusa cart completion must also apply live stock validation.

### Manual verification

1. Install the updated plugin in the host Medusa application.
2. Start the host application with its development command, usually `npm run dev`.
3. Add a Spreadconnect variant through `POST /store/carts/:id/line-items`.
4. Request more units than Spreadconnect has available.
5. Confirm that the API returns `spreadconnect_insufficient_stock` and leaves the cart unchanged.
6. Test `POST /store/payment-collections/:id/payment-sessions` with insufficient stock.
7. Confirm that the payment provider receives no session-creation request.
8. Complete a prepared cart through `POST /store/carts/:id/complete` after supplier stock becomes insufficient.
9. Confirm that Medusa creates no order and makes no new payment authorization request.
10. Repeat the checks with an unavailable stock service.
11. Confirm that the API returns `spreadconnect_stock_check_failed`.

## Validation

```bash
npm test
npm run build
```

The Spreadconnect staging contract test is intentionally opt-in and requires
non-production staging credentials. The URL must contain `staging`, `sandbox`,
or `test`; the test refuses other hosts.

```bash
SPREADCONNECT_RUN_STAGING_CONTRACT=true \
SPREADCONNECT_STAGING_BASE_URL=https://staging.example \
SPREADCONNECT_STAGING_TOKEN=... \
SPREADCONNECT_STAGING_ORDER_FIXTURE='{"orderItems":[...],"shipping":{...},"phone":"...","email":"..."}' \
npm run test:staging
```

The fixture is a valid Spreadconnect `CreateOrder` payload. The test overrides
its state, external reference, and preferred type. It creates and cancels one
Standard and one Express `NEW` quote, then creates one `CONFIRMED` staging
order. Do not run it against a production account.
