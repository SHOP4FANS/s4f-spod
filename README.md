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

## Daily stock sync

The plugin registers `spreadconnect-stock-sync` with the schedule `0 3 * * *`.
It runs each day at 03:00 in the scheduler process timezone. Use `TZ=UTC`
on the Medusa server and worker for a fixed UTC schedule.
The Medusa process that runs scheduled jobs must remain active.
The job does not run immediately at startup.

The job uses the existing plugin credentials and `defaultStockLocationId`.
No database migration or external cron service is required.
This follows the [Medusa scheduled job pattern](https://docs.medusajs.com/learn/fundamentals/scheduled-jobs).

The sync reads the bulk stock endpoint through the SDK method
`stocks.list({ limit: 100, offset })`. It advances by the page size returned
by Spreadconnect. A short or empty page ends the scan.
This avoids a separate API request for each variant.

For each stock page, the sync queries matching Medusa variants in batches of 100.
It selects only products with an external ID that starts with
`spreadconnect:article:`. This is the ID format used by this plugin's imports.
Legacy products need this identifier and Medusa 2 inventory links before this
job can update them.

Each batch uses Medusa's `updateInventoryLevelsWorkflow` to write changed
`stocked_quantity` values at the configured location. Explicit zero values
mark variants as out of stock. The job preserves reservations and levels at
other locations. Medusa calculates available stock from stocked quantities
and reservations.

The job skips missing, negative, fractional, or invalid stock values.
It also skips unmanaged variants, missing inventory levels, and inventory
links that differ from the importer's one-item, one-unit setup.
It logs the number of skipped variants. Use the product import to restore
missing inventory links or levels.
The job does not change `manage_inventory` or `allow_backorder`.

An API or database error stops the run. Completed batches remain committed.
The next daily run reads current stock again. Unchanged values cause no writes.
The completion log reports page, update, unchanged, and skipped counts.
Stock can be up to one day old between runs.

To test immediately, add this script to the consuming Medusa application as
`src/scripts/sync-spreadconnect-stock.ts`:

```ts
import type { ExecArgs } from "@medusajs/framework/types";
import spreadconnectStockSyncJob from "s4f-spreadconnect/jobs/spreadconnect-stock-sync";

export default async function syncStock({ container }: ExecArgs) {
  await spreadconnectStockSyncJob(container);
}
```

Install the updated plugin in that application. Run the script there:

```bash
npx medusa exec ./src/scripts/sync-spreadconnect-stock.ts
```

Check the completion log and the inventory levels in Medusa Admin.
Start the application with `npm run dev` to test scheduled execution.
In production, run the Medusa worker or shared process with the updated plugin.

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
