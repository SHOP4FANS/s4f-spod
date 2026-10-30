import { Migration } from "@medusajs/framework/mikro-orm/migrations";

export class Migration20261029220059 extends Migration {
  override async up(): Promise<void> {
    this.addSql(
      'alter table "spreadconnect_webhook_receipt" add column if not exists "resource_key" text null;',
    );
    this.addSql(
      `update "spreadconnect_webhook_receipt" set "resource_key" = 'article:' || coalesce(payload #>> '{data,article,id}', payload #>> '{data,articleId}') where event_type like 'Article.%' and resource_key is null;`,
    );
  }

  override async down(): Promise<void> {
    this.addSql(
      'alter table "spreadconnect_webhook_receipt" drop column if exists "resource_key";',
    );
  }
}
