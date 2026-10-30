import { Migration } from "@medusajs/framework/mikro-orm/migrations";

export class Migration20261006132158 extends Migration {
  override async up(): Promise<void> {
    this.addSql(
      `create table if not exists "spreadconnect_webhook_receipt" ("id" text not null, "event_type" text not null, "payload" jsonb not null, "status" text check ("status" in ('pending', 'completed', 'ignored')) not null default 'pending', "attempts" integer not null default 0, "next_attempt_at" timestamptz not null, "last_error" text null, "created_at" timestamptz not null default now(), "updated_at" timestamptz not null default now(), "deleted_at" timestamptz null, constraint "spreadconnect_webhook_receipt_pkey" primary key ("id"));`,
    );
    this.addSql(
      `CREATE INDEX IF NOT EXISTS "IDX_spreadconnect_webhook_receipt_deleted_at" ON "spreadconnect_webhook_receipt" ("deleted_at") WHERE deleted_at IS NULL;`,
    );
    this.addSql(
      `CREATE INDEX IF NOT EXISTS "IDX_spreadconnect_webhook_receipt_status_next_attempt_at" ON "spreadconnect_webhook_receipt" ("status", "next_attempt_at") WHERE deleted_at IS NULL;`,
    );
  }

  override async down(): Promise<void> {
    this.addSql(`drop table if exists "spreadconnect_webhook_receipt" cascade;`);
  }
}
