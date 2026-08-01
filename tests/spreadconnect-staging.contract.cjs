const assert = require("node:assert/strict");
const { randomUUID } = require("node:crypto");
const { test } = require("node:test");

const { SpreadconnectClient } = require("../.medusa/server/src/lib/spreadconnect-client.js");

const enabled = process.env.SPREADCONNECT_RUN_STAGING_CONTRACT === "true";

test(
  "Spreadconnect staging shipping and confirmed-order contract",
  { skip: !enabled },
  async () => {
    const baseUrl = process.env.SPREADCONNECT_STAGING_BASE_URL?.trim() ?? "";
    const token = process.env.SPREADCONNECT_STAGING_TOKEN?.trim() ?? "";
    const fixtureSource = process.env.SPREADCONNECT_STAGING_ORDER_FIXTURE?.trim() ?? "";

    assert.match(
      baseUrl,
      /(staging|sandbox|test)/i,
      "Refusing to run the contract test against a non-staging URL.",
    );
    assert.ok(token, "SPREADCONNECT_STAGING_TOKEN is required.");
    assert.ok(fixtureSource, "SPREADCONNECT_STAGING_ORDER_FIXTURE is required.");

    const fixture = JSON.parse(fixtureSource);
    const logger = {
      panic() {},
      shouldLog() {
        return false;
      },
      setLogLevel() {},
      unsetLogLevel() {},
      activity() {
        return "";
      },
      progress() {},
      error() {},
      failure() {},
      success() {
        return {};
      },
      silly() {},
      debug() {},
      verbose() {},
      http() {},
      info() {},
      warn() {},
      log() {},
    };
    const client = new SpreadconnectClient(
      {
        baseUrl,
        token,
      },
      logger,
    );
    const currency = fixture.shipping?.customerPrice?.currency?.toUpperCase();

    assert.match(currency, /^[A-Z]{3}$/);

    for (const preferredType of ["STANDARD", "EXPRESS"]) {
      let orderId;

      try {
        const quote = await client.createOrder({
          ...fixture,
          externalOrderReference: `medusa-contract-quote:${preferredType}:${randomUUID()}`,
          state: "NEW",
          shipping: {
            ...fixture.shipping,
            preferredType,
          },
        });

        orderId = quote.id ? String(quote.id) : "";
        assert.ok(orderId, `${preferredType} quote returned no ID.`);
        assert.ok(quote.shipping?.type?.id, `${preferredType} quote returned no shipping type.`);
        assert.equal(quote.shipping?.price?.currency?.toUpperCase(), currency);
        assert.equal(typeof quote.shipping?.price?.amount, "number");
      } finally {
        if (orderId) {
          await client.cancelOrderWithRetry(orderId, 3);
        }
      }
    }

    const confirmed = await client.createOrder({
      ...fixture,
      externalOrderReference: `medusa-contract-confirmed:${randomUUID()}`,
      state: "CONFIRMED",
      shipping: {
        ...fixture.shipping,
        preferredType: "STANDARD",
      },
    });

    assert.ok(confirmed.id, "Confirmed order returned no stable ID.");
    assert.equal(confirmed.state, "CONFIRMED");
    assert.ok(confirmed.shipping?.type?.id, "Confirmed order returned no shipping type.");
    assert.equal(confirmed.shipping?.price?.currency?.toUpperCase(), currency);
  },
);
