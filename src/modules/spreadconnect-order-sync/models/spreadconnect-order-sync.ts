import { model } from "@medusajs/framework/utils";

export const SPREADCONNECT_ORDER_SYNC_STATES = [
  "draft",
  "shipping_quoted",
  "shipping_selected",
  "payment_completed",
  "confirmed",
  "needs_action",
  "cancelled",
] as const;

const SpreadconnectOrderSync = model
  .define(
    {
      name: "SpreadconnectOrderSync",
      tableName: "spreadconnect_order_sync",
    },
    {
      id: model.id({ prefix: "spreadconnectsync" }).primaryKey(),
      cart_id: model.text(),
      order_id: model.text().nullable(),
      spreadconnect_order_id: model.text().nullable(),
      spreadconnect_order_reference: model.text().nullable(),
      external_order_reference: model.text(),
      external_order_name: model.text().nullable(),
      state: model.enum([...SPREADCONNECT_ORDER_SYNC_STATES]).default("draft"),
      cart_fingerprint: model.text(),
      selected_shipping_type_id: model.text().nullable(),
      selected_shipping_type_snapshot: model.json().nullable(),
      shipping_quote_snapshot: model.json().nullable(),
      last_error: model.json().nullable(),
      confirmed_at: model.dateTime().nullable(),
      cancelled_at: model.dateTime().nullable(),
    },
  )
  .indexes([
    {
      name: "IDX_spreadconnect_order_sync_cart_id_unique",
      on: ["cart_id"],
      unique: true,
      where: "deleted_at IS NULL",
    },
    {
      name: "IDX_spreadconnect_order_sync_order_id_unique",
      on: ["order_id"],
      unique: true,
      where: "deleted_at IS NULL AND order_id IS NOT NULL",
    },
    {
      name: "IDX_spreadconnect_order_sync_spreadconnect_order_id",
      on: ["spreadconnect_order_id"],
      unique: true,
      where: "deleted_at IS NULL AND spreadconnect_order_id IS NOT NULL",
    },
    {
      name: "IDX_spreadconnect_order_sync_state",
      on: ["state"],
      where: "deleted_at IS NULL",
    },
    {
      name: "IDX_spreadconnect_order_sync_updated_at",
      on: ["updated_at"],
      where: "deleted_at IS NULL",
    },
  ]);

export default SpreadconnectOrderSync;
