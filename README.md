<p align="center">
  <a href="https://www.medusajs.com">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="https://user-images.githubusercontent.com/59018053/229103275-b5e482bb-4601-46e6-8142-244f531cebdb.svg">
    <source media="(prefers-color-scheme: light)" srcset="https://user-images.githubusercontent.com/59018053/229103726-e5b529a3-9b3f-4970-8a1f-c6af37f087bf.svg">
    <img alt="Medusa logo" src="https://user-images.githubusercontent.com/59018053/229103726-e5b529a3-9b3f-4970-8a1f-c6af37f087bf.svg">
    </picture>
  </a>
</p>
<h1 align="center">
  Medusa Plugin Starter
</h1>

<h4 align="center">
  <a href="https://docs.medusajs.com">Documentation</a> |
  <a href="https://www.medusajs.com">Website</a>
</h4>

<p align="center">
  Building blocks for digital commerce
</p>
<p align="center">
  <a href="https://github.com/medusajs/medusa/blob/master/CONTRIBUTING.md">
    <img src="https://img.shields.io/badge/PRs-welcome-brightgreen.svg?style=flat" alt="PRs welcome!" />
  </a>
    <a href="https://www.producthunt.com/posts/medusa"><img src="https://img.shields.io/badge/Product%20Hunt-%231%20Product%20of%20the%20Day-%23DA552E" alt="Product Hunt"></a>
  <a href="https://discord.gg/xpCwq3Kfn8">
    <img src="https://img.shields.io/badge/chat-on%20discord-7289DA.svg" alt="Discord Chat" />
  </a>
  <a href="https://twitter.com/intent/follow?screen_name=medusajs">
    <img src="https://img.shields.io/twitter/follow/medusajs.svg?label=Follow%20@medusajs" alt="Follow @medusajs" />
  </a>
</p>

## Compatibility

This starter is compatible with versions >= 2.4.0 of `@medusajs/medusa`. 

## Getting Started

Visit the [Quickstart Guide](https://docs.medusajs.com/learn/installation) to set up a server.

Visit the [Plugins documentation](https://docs.medusajs.com/learn/fundamentals/plugins) to learn more about plugins and how to create them.

Visit the [Docs](https://docs.medusajs.com/learn/installation#get-started) to learn more about our system requirements.

## What is Medusa

Medusa is a set of commerce modules and tools that allow you to build rich, reliable, and performant commerce applications without reinventing core commerce logic. The modules can be customized and used to build advanced ecommerce stores, marketplaces, or any product that needs foundational commerce primitives. All modules are open-source and freely available on npm.

Learn more about [Medusa’s architecture](https://docs.medusajs.com/learn/introduction/architecture) and [commerce modules](https://docs.medusajs.com/learn/fundamentals/modules/commerce-modules) in the Docs.

## Community & Contributions

The community and core team are available in [GitHub Discussions](https://github.com/medusajs/medusa/discussions), where you can ask for support, discuss roadmap, and share ideas.

Join our [Discord server](https://discord.com/invite/medusajs) to meet other community members.

## Other channels

- [GitHub Issues](https://github.com/medusajs/medusa/issues)
- [Twitter](https://twitter.com/medusajs)
- [LinkedIn](https://www.linkedin.com/company/medusajs)
- [Medusa Blog](https://medusajs.com/blog/)

## Spreadconnect Webhook Import

This plugin exposes a webhook endpoint for Spreadconnect product events:

- `POST /spreadconnect/webhooks`

Webhook behavior:

- Valid signature + supported/unsupported event: `202` with payload `["accepted"]`
- Invalid signature: `401`
- Invalid payload for `Article.added`: `422`

The endpoint validates `X-SPRD-SIGNATURE` as a Base64-encoded SHA256 HMAC
of the raw request body using your configured `webhookSecret`.

### Product Import (`Article.added`)

For `Article.added`, the plugin maps the incoming article into a Medusa v2
product and upserts by `external_id`:

- `external_id`: `spreadconnect:article:{article.id}`
- `status`: `draft`
- `handle`: deterministic slug based on article title and ID
- variant price source: `d2cPrice`
- prices are stored as decimals (`21.56 -> 21.56`)
- `variant.stock`, when present, enables managed inventory and syncs stock to the configured stock location
- `b2bPrice` and Spreadconnect IDs are stored in metadata

Tax handling:

- the import passes `d2cPrice` through as-is
- this plugin assumes `d2cPrice` is a gross price
- whether Medusa treats that price as tax-inclusive is configured on your Medusa currency/region setup, not in the import mapper
- if your Medusa pricing is tax-exclusive while `d2cPrice` is gross, checkout totals will be wrong

### Plugin Options

The Spreadconnect module options include:

- `baseUrl: string`
- `token: string`
- `medusaUrl: string`
- `webhookSecret: string`
- `defaultCurrencyCode?: string` (fallback: `eur`)
- `defaultStockLocationId: string`

Example:

```ts
{
  resolve: "s4f-spreadconnect",
  options: {
    baseUrl: process.env.SPREADCONNECT_BASE_URL,
    token: process.env.SPREADCONNECT_TOKEN,
    medusaUrl: `${process.env.MEDUSA_BACKEND_URL}/spreadconnect/webhooks`,
    webhookSecret: process.env.SPREADCONNECT_WEBHOOK_SECRET,
    defaultCurrencyCode: "eur",
    defaultStockLocationId: process.env.SPREADCONNECT_DEFAULT_STOCK_LOCATION_ID,
  },
}
```
