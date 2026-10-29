const assert = require("node:assert/strict");
const path = require("node:path");
const { test } = require("node:test");
const { randomUUID } = require("node:crypto");
const { MedusaApp, MedusaModule } = require("@medusajs/framework/modules-sdk");
const {
  createMedusaContainer,
  Modules,
  ContainerRegistrationKeys,
} = require("@medusajs/framework/utils");
const { asValue } = require("@medusajs/framework/awilix");
const {
  receiveSpreadconnectOrderWebhookWorkflow,
} = require("../.medusa/server/src/workflows/spreadconnect/receive-order-webhook.js");

const databaseUrl = process.env.SPREADCONNECT_TEST_DATABASE_URL;

async function stopApp(app) {
  const connection = app.sharedContainer?.resolve(ContainerRegistrationKeys.PG_CONNECTION, {
    allowUnregistered: true,
  });
  await app.onApplicationShutdown();
  await connection?.destroy();
}

test(
  "receipt migration, concurrent delivery, persistence, and retry queries in PostgreSQL",
  { skip: !databaseUrl },
  async () => {
    const url = new URL(databaseUrl);
    assert.ok(
      ["127.0.0.1", "localhost", "[::1]"].includes(url.hostname),
      "Use an isolated local test database.",
    );
    assert.match(url.pathname, /test/i, "The database name must contain test.");
    const modulePath = path.resolve(".medusa/server/src/modules/spreadconnect");
    const appOptions = () => ({
      modulesConfig: {
        spreadconnect: {
          resolve: modulePath,
          options: {
            baseUrl: "https://api.invalid",
            token: "test",
          },
        },
      },
      sharedResourcesConfig: { database: { clientUrl: databaseUrl } },
      injectedDependencies: { logger: console },
    });
    let app = await MedusaApp({ ...appOptions(), migrationOnly: true });
    await app.runMigrations();
    await stopApp(app);
    MedusaModule.clearInstances();
    app = await MedusaApp(appOptions());
    let receiptId;
    try {
      const service = app.modules.spreadconnect;
      const container = createMedusaContainer();
      container.register({
        spreadconnect: asValue(service),
        logger: asValue(console),
        [Modules.EVENT_BUS]: asValue({ async releaseGroupedEvents() {} }),
      });
      const payload = {
        eventType: "Shipment.sent",
        data: {
          shipment: {
            id: 401,
            orderId: 9001,
            externalOrderReference: `medusa:order_test_${randomUUID()}`,
          },
        },
      };
      const deliveries = await Promise.all(
        [1, 2].map(() =>
          receiveSpreadconnectOrderWebhookWorkflow(container).run({ input: { payload } }),
        ),
      );
      receiptId = deliveries[0].result.receipt_id;
      assert.equal(deliveries[1].result.receipt_id, receiptId);
      const receipt = await service.retrieveWebhookReceipt(receiptId);
      assert.equal(receipt.status, "pending");
      assert.equal(receipt.payload.data.shipment.id, 401);
      assert.equal(
        (
          await service.listWebhookReceipts({
            id: receiptId,
            status: "pending",
            next_attempt_at: { $lte: new Date() },
          })
        ).length,
        1,
      );
      await service.updateWebhookReceipts({
        id: receiptId,
        status: "pending",
        attempts: 1,
        next_attempt_at: new Date(Date.now() + 3600000),
      });
      assert.equal(
        (
          await service.listWebhookReceipts({
            id: receiptId,
            next_attempt_at: { $lte: new Date() },
          })
        ).length,
        0,
      );
      await stopApp(app);
      MedusaModule.clearInstances();
      app = await MedusaApp(appOptions());
      const restartedService = app.modules.spreadconnect;
      assert.equal((await restartedService.retrieveWebhookReceipt(receiptId)).attempts, 1);
      await restartedService.updateWebhookReceipts({ id: receiptId, status: "completed" });
      assert.equal((await restartedService.retrieveWebhookReceipt(receiptId)).status, "completed");
    } finally {
      if (receiptId) await app.modules.spreadconnect.deleteWebhookReceipts(receiptId);
      await stopApp(app);
      MedusaModule.clearInstances();
    }
  },
);
