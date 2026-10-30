import type { IOrderModuleService } from "@medusajs/framework/types";
import { Modules } from "@medusajs/framework/utils";
import { createStep, StepResponse } from "@medusajs/framework/workflows-sdk";
import { isSpreadconnectError } from "../../../lib/errors";
import {
  mapConfirmedOrderResponse,
  mapOrderAndFulfillmentItemsToConfirmedOrder,
  type NormalizedSpreadconnectPrice,
  type NormalizedSpreadconnectShippingType,
  type SpreadconnectPreferredType,
} from "../../../mappers/fulfillment";
import { SPREADCONNECT_MODULE } from "../../../modules/spreadconnect/index";
import SpreadconnectService from "../../../modules/spreadconnect/service";
import type { PreparedSpreadconnectOrderSubmission } from "./prepare-paid-spreadconnect-fulfillment";

export type SpreadconnectOrderSubmissionResult =
  | { status: "skipped" }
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

export async function submitPaidOrder(
  prepared: PreparedSpreadconnectOrderSubmission,
  service: Pick<SpreadconnectService, "createOrder">,
  orderService: Pick<
    IOrderModuleService,
    "listOrderShippingMethods" | "updateOrderShippingMethods"
  >,
): Promise<SpreadconnectOrderSubmissionResult> {
  if (!prepared.eligible) return { status: "skipped" };
  const payload = mapOrderAndFulfillmentItemsToConfirmedOrder({
    order: prepared.order,
    items: prepared.fulfillment_items,
    preferredType: prepared.preferred_type,
  });
  const [method] = await orderService.listOrderShippingMethods(
    { id: prepared.shipping_method_id },
    { select: ["id", "data"] },
  );
  if (!method) throw new Error("Spreadconnect shipping method not found.");
  const current = method.data ?? {};
  if (
    current.spreadconnect_order_id ||
    ["submitting", "submission_unknown"].includes(String(current.spreadconnect_status))
  ) {
    return { status: "skipped" };
  }
  const save = async (data: Record<string, unknown>) => {
    await orderService.updateOrderShippingMethods([
      { id: method.id, data: { ...current, ...data } },
    ]);
  };
  // Persist before the external call. An uncertain submission must never be sent twice.
  await save({
    spreadconnect_status: "submitting",
    external_order_reference: payload.externalOrderReference,
  });
  let remoteId: string | undefined;
  try {
    const order = await service.createOrder(payload);
    remoteId = order?.id === undefined ? undefined : String(order.id);
    const mapped = mapConfirmedOrderResponse(order, payload.shipping.customerPrice.currency ?? "");
    const submission: SpreadconnectOrderSubmissionResult = {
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
    await save({
      integration: "spreadconnect",
      spreadconnect_status: "submitted",
      spreadconnect_order_id: submission.spreadconnect_order_id,
      spreadconnect_order_reference: submission.spreadconnect_order_reference,
      external_order_reference: submission.external_order_reference,
      shipping_type: submission.shipping_type,
      shipping_price: submission.shipping_price,
    });
    return submission;
  } catch (error) {
    const rejected =
      !remoteId &&
      isSpreadconnectError(error) &&
      error.status !== undefined &&
      [400, 401, 403, 404, 422].includes(error.status);
    await save({
      spreadconnect_status: rejected ? "submission_rejected" : "submission_unknown",
      external_order_reference: payload.externalOrderReference,
      ...(remoteId ? { spreadconnect_order_id: remoteId } : {}),
    });
    throw error;
  }
}

export const submitPaidSpreadconnectOrderStep = createStep(
  "submit-paid-spreadconnect-order",
  async (prepared: PreparedSpreadconnectOrderSubmission, { container }) =>
    new StepResponse(
      await submitPaidOrder(
        prepared,
        container.resolve<SpreadconnectService>(SPREADCONNECT_MODULE),
        container.resolve<IOrderModuleService>(Modules.ORDER),
      ),
    ),
);
