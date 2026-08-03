import { createStep, StepResponse } from "@medusajs/framework/workflows-sdk";

import { SPREADCONNECT_MODULE } from "../../../modules/spreadconnect/index.js";
import SpreadconnectService from "../../../modules/spreadconnect/service.js";
import {
  mapConfirmedOrderResponse,
  mapOrderAndFulfillmentItemsToConfirmedOrder,
  type NormalizedSpreadconnectPrice,
  type NormalizedSpreadconnectShippingType,
  type SpreadconnectPreferredType,
} from "../../../providers/spreadconnect-fulfillment/mapper.js";
import type { PreparedSpreadconnectOrderSubmission } from "./prepare-paid-spreadconnect-fulfillment.js";

export type SpreadconnectOrderSubmissionResult =
  | {
      status: "skipped";
    }
  | {
      status: "submitted";
      order_id: string;
      shipping_method_id: string;
      shipping_option_id: string;
      preferred_type: SpreadconnectPreferredType;
      spreadconnect_order_id: string;
      spreadconnect_order_reference: string | null;
      external_order_reference: string;
      shipping_type?: NormalizedSpreadconnectShippingType;
      shipping_price?: NormalizedSpreadconnectPrice;
    };

export const submitPaidSpreadconnectOrderStep = createStep(
  "submit-paid-spreadconnect-order",
  async (
    prepared: PreparedSpreadconnectOrderSubmission,
    { container },
  ): Promise<
    StepResponse<
      SpreadconnectOrderSubmissionResult,
      { spreadconnect_order_id: string } | void
    >
  > => {
    if (!prepared.eligible) {
      return new StepResponse({ status: "skipped" });
    }

    const spreadconnectService = container.resolve(
      SPREADCONNECT_MODULE,
    ) as SpreadconnectService;
    const payload = mapOrderAndFulfillmentItemsToConfirmedOrder({
      order: prepared.order,
      items: prepared.fulfillment_items,
      preferredType: prepared.preferred_type,
    });
    const spreadconnectOrder = await spreadconnectService.createOrder(payload);
    const mapped = mapConfirmedOrderResponse(
      spreadconnectOrder,
      payload.shipping.customerPrice.currency ?? "",
    );
    const result: SpreadconnectOrderSubmissionResult = {
      status: "submitted",
      order_id: prepared.order_id,
      shipping_method_id: prepared.shipping_method_id,
      shipping_option_id: prepared.shipping_option_id,
      preferred_type: prepared.preferred_type,
      spreadconnect_order_id: mapped.orderId,
      spreadconnect_order_reference: mapped.orderReference,
      external_order_reference: mapped.externalOrderReference ?? payload.externalOrderReference,
      shipping_type: mapped.shippingType,
      shipping_price: mapped.shippingPrice,
    };

    return new StepResponse(result, {
      spreadconnect_order_id: mapped.orderId,
    });
  },
  async (compensationInput, { container }) => {
    if (!compensationInput) {
      return;
    }

    const spreadconnectService = container.resolve(
      SPREADCONNECT_MODULE,
    ) as SpreadconnectService;

    await spreadconnectService.cancelOrder(compensationInput.spreadconnect_order_id);
  },
);
