import { MedusaService } from "@medusajs/framework/utils";

import { SpreadconnectOrderSync } from "./models/index.js";
import type {
  CreateSpreadconnectOrderSyncInput,
  SpreadconnectOrderSyncDTO,
  SpreadconnectOrderSyncState,
  UpdateSpreadconnectOrderSyncInput,
} from "./types.js";

type StaleDraftsInput = {
  olderThan: Date;
  limit?: number;
};

class SpreadconnectOrderSyncModuleService extends MedusaService({
  SpreadconnectOrderSync,
}) {
  private async listOne(
    filters: Record<string, unknown>,
  ): Promise<SpreadconnectOrderSyncDTO | null> {
    const rows = await (this as any).listSpreadconnectOrderSyncs(filters, {
      take: 1,
      order: {
        updated_at: "DESC",
      },
    });

    return (rows[0] as SpreadconnectOrderSyncDTO | undefined) ?? null;
  }

  private async updateById(
    id: string,
    expectedState: SpreadconnectOrderSyncState,
    data: UpdateSpreadconnectOrderSyncInput,
  ): Promise<SpreadconnectOrderSyncDTO> {
    const prunedData = Object.fromEntries(
      Object.entries(data).filter(([, value]) => value !== undefined),
    );

    const updated = (await (this as any).updateSpreadconnectOrderSyncs({
      selector: {
        id,
        state: expectedState,
      },
      data: prunedData,
    })) as SpreadconnectOrderSyncDTO[];

    if (!updated[0]) {
      throw new Error(
        `Spreadconnect order sync ${id} is no longer in expected state ${expectedState}.`,
      );
    }

    return updated[0];
  }

  async findByCartId(cartId: string): Promise<SpreadconnectOrderSyncDTO | null> {
    return this.listOne({ cart_id: cartId });
  }

  async findByOrderId(orderId: string): Promise<SpreadconnectOrderSyncDTO | null> {
    return this.listOne({ order_id: orderId });
  }

  async findBySpreadconnectOrderId(
    spreadconnectOrderId: string,
  ): Promise<SpreadconnectOrderSyncDTO | null> {
    return this.listOne({ spreadconnect_order_id: spreadconnectOrderId });
  }

  async createForCart(
    input: CreateSpreadconnectOrderSyncInput,
  ): Promise<SpreadconnectOrderSyncDTO> {
    return (this as any).createSpreadconnectOrderSyncs({
      cart_id: input.cart_id,
      external_order_reference: input.external_order_reference,
      external_order_name: input.external_order_name ?? null,
      cart_fingerprint: input.cart_fingerprint,
      state: "draft",
    });
  }

  async updateAfterSpreadconnectOrderCreated(input: {
    id: string;
    expected_state: SpreadconnectOrderSyncState;
    spreadconnect_order_id: string;
    spreadconnect_order_reference?: string | number | null;
  }): Promise<SpreadconnectOrderSyncDTO> {
    return this.updateById(input.id, input.expected_state, {
      spreadconnect_order_id: input.spreadconnect_order_id,
      spreadconnect_order_reference:
        input.spreadconnect_order_reference === undefined ||
        input.spreadconnect_order_reference === null
          ? null
          : String(input.spreadconnect_order_reference),
      state: "draft",
      last_error: null,
    });
  }

  async updateAfterQuoteFetched(input: {
    id: string;
    expected_state: SpreadconnectOrderSyncState;
    cart_fingerprint: string;
    shipping_quote_snapshot: Record<string, unknown>[];
  }): Promise<SpreadconnectOrderSyncDTO> {
    return this.updateById(input.id, input.expected_state, {
      cart_fingerprint: input.cart_fingerprint,
      shipping_quote_snapshot: input.shipping_quote_snapshot,
      state: "shipping_quoted",
      last_error: null,
    });
  }

  async updateAfterShippingTypeSelected(input: {
    id: string;
    expected_state: SpreadconnectOrderSyncState;
    selected_shipping_type_id: string;
    selected_shipping_type_snapshot: Record<string, unknown>;
  }): Promise<SpreadconnectOrderSyncDTO> {
    return this.updateById(input.id, input.expected_state, {
      selected_shipping_type_id: input.selected_shipping_type_id,
      selected_shipping_type_snapshot: input.selected_shipping_type_snapshot,
      state: "shipping_selected",
      last_error: null,
    });
  }

  async updateAfterMedusaOrderPlaced(input: {
    id: string;
    expected_state: SpreadconnectOrderSyncState;
    order_id: string;
    external_order_reference: string;
    external_order_name?: string | null;
  }): Promise<SpreadconnectOrderSyncDTO> {
    return this.updateById(input.id, input.expected_state, {
      order_id: input.order_id,
      external_order_reference: input.external_order_reference,
      external_order_name: input.external_order_name ?? null,
    });
  }

  async markPaymentCompleted(input: {
    id: string;
    expected_state: SpreadconnectOrderSyncState;
    order_id?: string | null;
  }): Promise<SpreadconnectOrderSyncDTO> {
    return this.updateById(input.id, input.expected_state, {
      order_id: input.order_id ?? undefined,
      state: "payment_completed",
      last_error: null,
    });
  }

  async markConfirmed(input: {
    id: string;
    expected_state: SpreadconnectOrderSyncState;
    order_id?: string | null;
    spreadconnect_order_reference?: string | number | null;
  }): Promise<SpreadconnectOrderSyncDTO> {
    return this.updateById(input.id, input.expected_state, {
      order_id: input.order_id ?? undefined,
      state: "confirmed",
      confirmed_at: new Date(),
      spreadconnect_order_reference:
        input.spreadconnect_order_reference === undefined ||
        input.spreadconnect_order_reference === null
          ? undefined
          : String(input.spreadconnect_order_reference),
      last_error: null,
    });
  }

  async markNeedsAction(input: {
    id: string;
    expected_state: SpreadconnectOrderSyncState;
    last_error: Record<string, unknown>;
    order_id?: string | null;
  }): Promise<SpreadconnectOrderSyncDTO> {
    return this.updateById(input.id, input.expected_state, {
      order_id: input.order_id ?? undefined,
      state: "needs_action",
      last_error: input.last_error,
    });
  }

  async markCancelled(input: {
    id: string;
    expected_state: SpreadconnectOrderSyncState;
    last_error?: Record<string, unknown> | null;
  }): Promise<SpreadconnectOrderSyncDTO> {
    return this.updateById(input.id, input.expected_state, {
      state: "cancelled",
      cancelled_at: new Date(),
      last_error: input.last_error ?? null,
    });
  }

  async clearSelectedShippingType(input: {
    id: string;
    expected_state: SpreadconnectOrderSyncState;
    cart_fingerprint?: string;
  }): Promise<SpreadconnectOrderSyncDTO> {
    return this.updateById(input.id, input.expected_state, {
      cart_fingerprint: input.cart_fingerprint,
      selected_shipping_type_id: null,
      selected_shipping_type_snapshot: null,
      state: "draft",
    });
  }

  async persistLastError(input: {
    id: string;
    expected_state: SpreadconnectOrderSyncState;
    last_error: Record<string, unknown>;
  }): Promise<SpreadconnectOrderSyncDTO> {
    return this.updateById(input.id, input.expected_state, {
      last_error: input.last_error,
    });
  }

  async listStaleDrafts(input: StaleDraftsInput): Promise<SpreadconnectOrderSyncDTO[]> {
    return (this as any).listSpreadconnectOrderSyncs(
      {
        state: ["draft", "shipping_quoted", "shipping_selected", "needs_action"],
        order_id: null,
        spreadconnect_order_id: {
          $ne: null,
        },
        updated_at: {
          $lt: input.olderThan,
        },
      },
      {
        take: input.limit ?? 100,
        order: {
          updated_at: "ASC",
        },
      },
    );
  }
}

export default SpreadconnectOrderSyncModuleService;
