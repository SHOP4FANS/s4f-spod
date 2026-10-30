import type { Logger } from "@medusajs/framework/types";
import { ContainerRegistrationKeys } from "@medusajs/framework/utils";
import { createStep, StepResponse } from "@medusajs/framework/workflows-sdk";
import { SPREADCONNECT_MODULE } from "../../../modules/spreadconnect/index";
import SpreadconnectService from "../../../modules/spreadconnect/service";
import {
  PreparedFulfillment,
  preparePaidSpreadconnectFulfillmentState,
  ReconciliationOrder,
  ReconciliationPaymentCollection,
  ReconciliationShippingOption,
} from "../../../policies/paid-order";
import type { ReconciliationTarget } from "./resolve-reconciliation-target";

export const preparePaidSpreadconnectFulfillmentStep = createStep(
  "prepare-paid-spreadconnect-fulfillment",
  async (
    input: { target: ReconciliationTarget; acquiredLock?: unknown },
    { container },
  ): Promise<StepResponse<PreparedFulfillment>> => {
    const { target } = input;
    if (!target.resolved) {
      return new StepResponse({
        eligible: false,
        reason: target.reason,
      });
    }

    const query = container.resolve(ContainerRegistrationKeys.QUERY);
    const logger = container.resolve(ContainerRegistrationKeys.LOGGER) as Logger;
    const spreadconnectService = container.resolve(SPREADCONNECT_MODULE) as SpreadconnectService;
    const configuredFulfillmentProviderId = spreadconnectService.getFulfillmentProviderId();
    const { data: orders } = await query.graph({
      entity: "order",
      fields: [
        "id",
        "display_id",
        "email",
        "currency_code",
        "shipping_address.*",
        "payment_collections.id",
        "items.id",
        "items.title",
        "items.variant_title",
        "items.variant_sku",
        "items.unit_price",
        "items.quantity",
        "items.raw_quantity",
        "items.fulfilled_quantity",
        "items.raw_fulfilled_quantity",
        "items.detail.quantity",
        "items.detail.raw_quantity",
        "items.detail.fulfilled_quantity",
        "items.detail.raw_fulfilled_quantity",
        "items.requires_shipping",
        "items.variant.sku",
        "items.variant.product.shipping_profile.id",
        "shipping_methods.id",
        "shipping_methods.shipping_option_id",
        "shipping_methods.amount",
        "shipping_methods.data",
        "fulfillments.id",
        "fulfillments.provider_id",
        "fulfillments.canceled_at",
        "fulfillments.data",
        "fulfillments.items.line_item_id",
        "fulfillments.items.quantity",
      ],
      filters: { id: target.order_id },
    });
    const order = orders[0] as ReconciliationOrder | undefined;
    const { data: paymentCollections } = await query.graph({
      entity: "payment_collection",
      fields: [
        "id",
        "status",
        "amount",
        "captured_amount",
        "payments.id",
        "payments.captured_amount",
      ],
      filters: { id: target.payment_collection_id },
    });
    const paymentCollection = paymentCollections[0] as ReconciliationPaymentCollection | undefined;
    const shippingOptionIds = (order?.shipping_methods ?? [])
      .map((method) => method.shipping_option_id)
      .filter((id): id is string => Boolean(id));
    const { data: shippingOptions } = shippingOptionIds.length
      ? await query.graph({
          entity: "shipping_option",
          fields: ["id", "provider_id", "shipping_profile_id"],
          filters: { id: shippingOptionIds },
        })
      : { data: [] };
    const prepared = preparePaidSpreadconnectFulfillmentState({
      order,
      paymentCollection,
      shippingOptions: shippingOptions as ReconciliationShippingOption[],
      configuredFulfillmentProviderId,
      target,
    });

    logger.info(
      JSON.stringify({
        event: "spreadconnect_order_payment_reconciliation",
        order_id: target.order_id,
        payment_collection_id: target.payment_collection_id,
        eligible: prepared.eligible,
        reason: prepared.eligible ? "eligible" : prepared.reason,
      }),
    );

    return new StepResponse(prepared);
  },
);
export * from "../../../policies/paid-order";
