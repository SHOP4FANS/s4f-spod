import { Migration } from "@medusajs/framework/mikro-orm/migrations";

export class Migration20260621120000 extends Migration {
  async up(): Promise<void> {
    this.addSql(`
CREATE TABLE IF NOT EXISTS "spreadconnect_order_sync" (
  "id" text NOT NULL,
  "cart_id" text NOT NULL,
  "order_id" text NULL,
  "spreadconnect_order_id" text NULL,
  "spreadconnect_order_reference" text NULL,
  "external_order_reference" text NOT NULL,
  "external_order_name" text NULL,
  "state" text NOT NULL DEFAULT 'draft',
  "cart_fingerprint" text NOT NULL,
  "selected_shipping_type_id" text NULL,
  "selected_shipping_type_snapshot" jsonb NULL,
  "shipping_quote_snapshot" jsonb NULL,
  "last_error" jsonb NULL,
  "confirmed_at" timestamptz NULL,
  "cancelled_at" timestamptz NULL,
  "created_at" timestamptz NOT NULL DEFAULT now(),
  "updated_at" timestamptz NOT NULL DEFAULT now(),
  "deleted_at" timestamptz NULL,
  CONSTRAINT "spreadconnect_order_sync_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "CHK_spreadconnect_order_sync_state" CHECK (
    "state" IN (
      'draft',
      'shipping_quoted',
      'shipping_selected',
      'payment_completed',
      'confirmed',
      'needs_action',
      'cancelled'
    )
  )
);

CREATE UNIQUE INDEX IF NOT EXISTS "IDX_spreadconnect_order_sync_cart_id_unique"
  ON "spreadconnect_order_sync" ("cart_id")
  WHERE "deleted_at" IS NULL;

CREATE UNIQUE INDEX IF NOT EXISTS "IDX_spreadconnect_order_sync_order_id_unique"
  ON "spreadconnect_order_sync" ("order_id")
  WHERE "deleted_at" IS NULL AND "order_id" IS NOT NULL;

CREATE UNIQUE INDEX IF NOT EXISTS "IDX_spreadconnect_order_sync_spreadconnect_order_id"
  ON "spreadconnect_order_sync" ("spreadconnect_order_id")
  WHERE "deleted_at" IS NULL AND "spreadconnect_order_id" IS NOT NULL;

CREATE INDEX IF NOT EXISTS "IDX_spreadconnect_order_sync_state"
  ON "spreadconnect_order_sync" ("state")
  WHERE "deleted_at" IS NULL;

CREATE INDEX IF NOT EXISTS "IDX_spreadconnect_order_sync_updated_at"
  ON "spreadconnect_order_sync" ("updated_at")
  WHERE "deleted_at" IS NULL;
`);
  }

  async down(): Promise<void> {
    this.addSql(`
DROP TABLE IF EXISTS "spreadconnect_order_sync" CASCADE;
`);
  }
}
