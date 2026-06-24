import type { SPREADCONNECT_ORDER_SYNC_STATES } from "./models/spreadconnect-order-sync.js";

export type SpreadconnectOrderSyncState = (typeof SPREADCONNECT_ORDER_SYNC_STATES)[number];

export type SpreadconnectOrderSyncDTO = {
  id: string;
  cart_id: string;
  order_id: string | null;
  spreadconnect_order_id: string | null;
  spreadconnect_order_reference: string | null;
  external_order_reference: string;
  external_order_name: string | null;
  state: SpreadconnectOrderSyncState;
  cart_fingerprint: string;
  selected_shipping_type_id: string | null;
  selected_shipping_type_snapshot: Record<string, unknown> | null;
  shipping_quote_snapshot: Record<string, unknown>[] | null;
  last_error: Record<string, unknown> | null;
  confirmed_at: Date | string | null;
  cancelled_at: Date | string | null;
  created_at: Date | string;
  updated_at: Date | string;
  deleted_at: Date | string | null;
};

export type CreateSpreadconnectOrderSyncInput = {
  cart_id: string;
  external_order_reference: string;
  external_order_name?: string | null;
  cart_fingerprint: string;
};

export type UpdateSpreadconnectOrderSyncInput = Partial<
  Pick<
    SpreadconnectOrderSyncDTO,
    | "order_id"
    | "spreadconnect_order_id"
    | "spreadconnect_order_reference"
    | "external_order_reference"
    | "external_order_name"
    | "state"
    | "cart_fingerprint"
    | "selected_shipping_type_id"
    | "selected_shipping_type_snapshot"
    | "shipping_quote_snapshot"
    | "last_error"
    | "confirmed_at"
    | "cancelled_at"
  >
>;
