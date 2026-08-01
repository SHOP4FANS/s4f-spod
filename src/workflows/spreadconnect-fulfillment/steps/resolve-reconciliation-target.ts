import type { Query } from "@medusajs/framework/types";
import { ContainerRegistrationKeys } from "@medusajs/framework/utils";
import { createStep, StepResponse } from "@medusajs/framework/workflows-sdk";

export type ReconcileSpreadconnectOrderInput =
  | {
      source: "order.placed";
      order_id: string;
    }
  | {
      source: "payment.captured";
      payment_id: string;
    };

export type ReconciliationTarget =
  | {
      resolved: true;
      order_id: string;
      payment_collection_id: string;
    }
  | {
      resolved: false;
      reason: "payment_not_found" | "payment_collection_not_found" | "order_not_found";
    };

type OrderResolutionRecord = {
  id: string;
  payment_collections?: Array<{ id?: string | null }> | null;
};

type PaymentResolutionRecord = {
  id: string;
  payment_collection_id?: string | null;
};

type OrderPaymentCollectionLinkRecord = {
  order_id?: string | null;
  payment_collection_id?: string | null;
  order?: { id?: string | null } | null;
};

export const resolveReconciliationTargetStep = createStep(
  "resolve-spreadconnect-reconciliation-target",
  async (
    input: ReconcileSpreadconnectOrderInput,
    { container },
  ): Promise<StepResponse<ReconciliationTarget>> => {
    const query = container.resolve(ContainerRegistrationKeys.QUERY) as unknown as Query;

    if (input.source === "order.placed") {
      const { data } = await query.graph({
        entity: "order",
        fields: ["id", "payment_collections.id"],
        filters: { id: input.order_id },
      });
      const order = data[0] as OrderResolutionRecord | undefined;

      if (!order) {
        return new StepResponse({
          resolved: false,
          reason: "order_not_found",
        });
      }

      const paymentCollectionId = order.payment_collections?.[0]?.id;

      if (!paymentCollectionId) {
        return new StepResponse({
          resolved: false,
          reason: "payment_collection_not_found",
        });
      }

      return new StepResponse({
        resolved: true,
        order_id: order.id,
        payment_collection_id: paymentCollectionId,
      });
    }

    const { data: payments } = await query.graph({
      entity: "payment",
      fields: ["id", "payment_collection_id"],
      filters: { id: input.payment_id },
    });
    const payment = payments[0] as PaymentResolutionRecord | undefined;

    if (!payment) {
      return new StepResponse({
        resolved: false,
        reason: "payment_not_found",
      });
    }

    if (!payment.payment_collection_id) {
      return new StepResponse({
        resolved: false,
        reason: "payment_collection_not_found",
      });
    }

    const { data: links } = await query.graph({
      entity: "order_payment_collection",
      fields: ["order_id", "payment_collection_id", "order.id"],
      filters: {
        payment_collection_id: payment.payment_collection_id,
      },
    });
    const link = links[0] as OrderPaymentCollectionLinkRecord | undefined;
    const orderId = link?.order_id ?? link?.order?.id;

    if (!orderId) {
      return new StepResponse({
        resolved: false,
        reason: "order_not_found",
      });
    }

    return new StepResponse({
      resolved: true,
      order_id: orderId,
      payment_collection_id: payment.payment_collection_id,
    });
  },
);
