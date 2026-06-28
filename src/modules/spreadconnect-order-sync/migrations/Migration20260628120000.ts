import { Migration } from "@medusajs/framework/mikro-orm/migrations";

export class Migration20260628120000 extends Migration {
  async up(): Promise<void> {
    this.addSql(`
DROP INDEX IF EXISTS "IDX_spreadconnect_order_sync_spreadconnect_order_id";

CREATE UNIQUE INDEX "IDX_spreadconnect_order_sync_spreadconnect_order_id"
  ON "spreadconnect_order_sync" ("spreadconnect_order_id")
  WHERE "deleted_at" IS NULL AND "spreadconnect_order_id" IS NOT NULL;
`);
  }

  async down(): Promise<void> {
    this.addSql(`
DROP INDEX IF EXISTS "IDX_spreadconnect_order_sync_spreadconnect_order_id";

CREATE INDEX "IDX_spreadconnect_order_sync_spreadconnect_order_id"
  ON "spreadconnect_order_sync" ("spreadconnect_order_id")
  WHERE "deleted_at" IS NULL AND "spreadconnect_order_id" IS NOT NULL;
`);
  }
}
