import type {
  CalculatedShippingOptionPrice,
  CalculateShippingOptionPriceDTO,
  CreateFulfillmentResult,
  CreateShippingOptionDTO,
  FulfillmentOption,
  ValidateFulfillmentDataContext,
} from "@medusajs/framework/types";
import { AbstractFulfillmentProviderService } from "@medusajs/framework/utils";

import { SPREADCONNECT_ORDER_SYNC_MODULE } from "../../modules/spreadconnect-order-sync/index.js";
import SpreadconnectOrderSyncModuleService from "../../modules/spreadconnect-order-sync/service.js";
import type { SpreadconnectOrderSyncDTO } from "../../modules/spreadconnect-order-sync/types.js";

type InjectedDependencies = {
  [SPREADCONNECT_ORDER_SYNC_MODULE]?: SpreadconnectOrderSyncModuleService;
};

const SELECTED_STATES = new Set([
  "shipping_selected",
  "payment_completed",
  "confirmed",
]);

const toNumber = (value: unknown): number => {
  if (typeof value === "number" && Number.isFinite(value)) {
    return value;
  }

  if (typeof value === "string") {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : 0;
  }

  return 0;
};

class SpreadconnectFulfillmentProviderService extends AbstractFulfillmentProviderService {
  static identifier = "spreadconnect";

  protected syncService_: SpreadconnectOrderSyncModuleService | null = null;

  constructor(deps: InjectedDependencies) {
    super();

    try {
      this.syncService_ = deps[SPREADCONNECT_ORDER_SYNC_MODULE] ?? null;
    } catch {
      this.syncService_ = null;
    }
  }

  async getFulfillmentOptions(): Promise<FulfillmentOption[]> {
    return [
      {
        id: "spreadconnect-calculated",
        name: "Spreadconnect Calculated Shipping",
      },
    ];
  }

  async validateFulfillmentData(
    optionData: Record<string, unknown>,
    data: Record<string, unknown>,
    context: ValidateFulfillmentDataContext,
  ): Promise<Record<string, unknown>> {
    return {
      ...data,
      provider: "spreadconnect",
    };
  }

  async validateOption(data: Record<string, unknown>): Promise<boolean> {
    return true;
  }

  async canCalculate(data: CreateShippingOptionDTO): Promise<boolean> {
    return true;
  }

  private async resolveSync(
    data: CalculateShippingOptionPriceDTO["data"],
  ): Promise<SpreadconnectOrderSyncDTO | null> {
    const syncId =
      typeof data?.spreadconnect_order_sync_id === "string"
        ? data.spreadconnect_order_sync_id
        : null;
    const spreadconnectOrderId =
      typeof data?.spreadconnect_order_id === "string" ? data.spreadconnect_order_id : null;

    if (!this.syncService_) {
      return null;
    }

    if (syncId) {
      const rows = await (this.syncService_ as any).listSpreadconnectOrderSyncs(
        { id: syncId },
        { take: 1 },
      );

      if (rows[0]) {
        return rows[0] as SpreadconnectOrderSyncDTO;
      }
    }

    if (spreadconnectOrderId) {
      return this.syncService_.findBySpreadconnectOrderId(spreadconnectOrderId);
    }

    return null;
  }

  async calculatePrice(
    optionData: CalculateShippingOptionPriceDTO["optionData"],
    data: CalculateShippingOptionPriceDTO["data"],
    context: CalculateShippingOptionPriceDTO["context"],
  ): Promise<CalculatedShippingOptionPrice> {
    const shippingTypeId =
      typeof data?.spreadconnect_shipping_type_id === "string"
        ? data.spreadconnect_shipping_type_id
        : null;

    if (!shippingTypeId) {
      throw new Error("Spreadconnect shipping type id is required for price calculation.");
    }

    const sync = await this.resolveSync(data);

    if (!sync) {
      const snapshot = data?.shipping_type_snapshot;

      if (
        snapshot &&
        typeof snapshot === "object" &&
        "id" in snapshot &&
        "amount" in snapshot &&
        snapshot.id === shippingTypeId
      ) {
        return {
          calculated_amount: toNumber(snapshot.amount),
          is_calculated_price_tax_inclusive: false,
        };
      }

      throw new Error("Spreadconnect order sync was not found for price calculation.");
    }

    if (!SELECTED_STATES.has(sync.state)) {
      throw new Error(
        `Spreadconnect order sync ${sync.id} is not ready for price calculation.`,
      );
    }

    if (sync.selected_shipping_type_id !== shippingTypeId) {
      throw new Error("Spreadconnect selected shipping type does not match method data.");
    }

    const selected = sync.selected_shipping_type_snapshot;

    if (!selected || selected.id !== shippingTypeId) {
      throw new Error("Spreadconnect selected shipping type snapshot is missing.");
    }

    return {
      calculated_amount: toNumber(selected.amount),
      is_calculated_price_tax_inclusive: false,
    };
  }

  async createFulfillment(): Promise<CreateFulfillmentResult> {
    return {
      data: {},
      labels: [],
    };
  }

  async cancelFulfillment(): Promise<Record<string, unknown>> {
    return {};
  }

  async createReturnFulfillment(): Promise<CreateFulfillmentResult> {
    return {
      data: {},
      labels: [],
    };
  }
}

export default SpreadconnectFulfillmentProviderService;
