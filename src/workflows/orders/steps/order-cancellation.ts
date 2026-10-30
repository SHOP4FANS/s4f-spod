import type { Logger } from "@medusajs/framework/types";
import { ContainerRegistrationKeys, Modules } from "@medusajs/framework/utils";
import { createStep, StepResponse } from "@medusajs/framework/workflows-sdk";
import { cancelOrderWorkflow } from "@medusajs/medusa/core-flows";
import { prepareCancelOrderFulfillmentItems } from "../../../mappers/order-cancellation";
import {
  HandleOrderCancelledWebhookInput,
  isActiveOrderChangeError,
  isOrderAlreadyCanceledError,
  resolveSpreadconnectOrderCancellationLockState,
  resolveSpreadconnectOrderCancellationTargetState,
  SpreadconnectOrderCancellationLockTarget,
  SpreadconnectOrderCancellationTarget,
  SpreadconnectWebhookOrderRecord,
} from "../../../policies/order-cancellation";
import { isOrderCancelledWebhookPayload } from "../../../types/webhook";

export const logCancellationTarget = (
  logger: Logger,
  target: SpreadconnectOrderCancellationTarget,
) => {
  logger.info(
    JSON.stringify({
      event: "spreadconnect_order_cancelled_webhook",
      spreadconnect_order_id: target.spreadconnect_order_id,
      external_order_reference: target.external_order_reference,
      medusa_order_id: "order_id" in target ? target.order_id : undefined,
      action: target.action,
      reason: target.action === "ignored" ? target.reason : undefined,
      fulfillment_id: target.action === "cancel" ? target.fulfillment_id : undefined,
    }),
  );
};

export const resolveSpreadconnectOrderCancellationLockTargetStep = createStep(
  "resolve-spreadconnect-order-cancellation-lock-target",
  async (
    input: HandleOrderCancelledWebhookInput,
  ): Promise<StepResponse<SpreadconnectOrderCancellationLockTarget>> =>
    new StepResponse(resolveSpreadconnectOrderCancellationLockState({ payload: input.payload })),
);

export const resolveSpreadconnectOrderCancellationTargetStep = createStep(
  "resolve-spreadconnect-order-cancellation-target",
  async (
    input: HandleOrderCancelledWebhookInput & {
      lockTarget: SpreadconnectOrderCancellationLockTarget;
      acquiredLock?: unknown;
    },
    { container },
  ): Promise<StepResponse<SpreadconnectOrderCancellationTarget>> => {
    const logger = container.resolve(ContainerRegistrationKeys.LOGGER) as Logger;

    if (input.lockTarget.action === "ignored") {
      const target: SpreadconnectOrderCancellationTarget = {
        action: "ignored",
        reason: input.lockTarget.reason,
        spreadconnect_order_id: input.lockTarget.spreadconnect_order_id,
        external_order_reference: input.lockTarget.external_order_reference,
      };

      logCancellationTarget(logger, target);

      return new StepResponse(target);
    }

    const payload = input.payload;
    if (!isOrderCancelledWebhookPayload(payload)) {
      const target: SpreadconnectOrderCancellationTarget = {
        action: "ignored",
        reason: "invalid_payload",
      };

      logCancellationTarget(logger, target);

      return new StepResponse(target);
    }

    const medusaOrderId = input.lockTarget.order_id;
    let order: SpreadconnectWebhookOrderRecord | undefined;

    const query = container.resolve(ContainerRegistrationKeys.QUERY);
    const { data } = await query.graph({
      entity: "order",
      fields: [
        "id",
        "status",
        "shipping_methods.data",
        "fulfillments.id",
        "fulfillments.provider_id",
        "fulfillments.canceled_at",
        "fulfillments.shipped_at",
        "fulfillments.data",
      ],
      filters: { id: medusaOrderId },
    });

    order = data[0] as SpreadconnectWebhookOrderRecord | undefined;

    const target = resolveSpreadconnectOrderCancellationTargetState({
      payload,
      order,
    });

    logCancellationTarget(logger, target);

    return new StepResponse(target);
  },
);

export const cancelSpreadconnectWebhookFulfillmentLocallyStep = createStep(
  "cancel-spreadconnect-webhook-fulfillment-locally",
  async (
    target: SpreadconnectOrderCancellationTarget,
    { container },
  ): Promise<
    StepResponse<
      { status: "skipped" | "canceled"; fulfillment_id?: string },
      {
        order_id: string;
        fulfillment_id: string;
        canceled_at: string | Date | null;
      } | void
    >
  > => {
    if (target.action !== "cancel" || !target.fulfillment_id) {
      return new StepResponse({ status: "skipped" });
    }

    const query = container.resolve(ContainerRegistrationKeys.QUERY);
    const { data } = await query.graph({
      entity: "order",
      fields: [
        "id",
        "status",
        "items.id",
        "items.variant.manage_inventory",
        "items.variant.inventory_items.inventory.id",
        "items.variant.inventory_items.required_quantity",
        "fulfillments.id",
        "fulfillments.canceled_at",
        "fulfillments.shipped_at",
        "fulfillments.items.id",
        "fulfillments.items.quantity",
        "fulfillments.items.line_item_id",
        "fulfillments.items.inventory_item_id",
      ],
      filters: { id: target.order_id },
    });

    const order = data[0] as SpreadconnectWebhookOrderRecord | undefined;
    const fulfillment = order?.fulfillments?.find(
      (fulfillment) => fulfillment.id === target.fulfillment_id,
    );

    if (!order || order.status === "canceled" || !fulfillment || fulfillment.canceled_at) {
      return new StepResponse({ status: "skipped" });
    }

    if (fulfillment.shipped_at) {
      throw new Error(
        `Spreadconnect fulfillment ${target.fulfillment_id} is already shipped and cannot be locally canceled.`,
      );
    }

    const orderService = container.resolve(Modules.ORDER) as unknown as {
      cancelFulfillment: (data: Record<string, unknown>) => Promise<void>;
      revertLastVersion: (orderId: string) => Promise<void>;
    };
    const fulfillmentService = container.resolve(Modules.FULFILLMENT) as {
      updateFulfillment: (id: string, data: Record<string, unknown>) => Promise<unknown>;
    };
    const items = prepareCancelOrderFulfillmentItems({
      order,
      fulfillment,
    });

    if (items.length) {
      await orderService.cancelFulfillment({
        order_id: target.order_id,
        reference: Modules.FULFILLMENT,
        reference_id: target.fulfillment_id,
        items,
        metadata: {
          source: "spreadconnect_webhook",
          spreadconnect_order_id: target.spreadconnect_order_id,
        },
      });
    }

    await fulfillmentService.updateFulfillment(target.fulfillment_id, {
      canceled_at: new Date(),
    });

    return new StepResponse(
      {
        status: "canceled",
        fulfillment_id: target.fulfillment_id,
      },
      {
        order_id: target.order_id,
        fulfillment_id: target.fulfillment_id,
        canceled_at: fulfillment.canceled_at ?? null,
      },
    );
  },
  async (compensationInput, { container }) => {
    if (!compensationInput) {
      return;
    }

    const orderService = container.resolve(Modules.ORDER) as {
      revertLastVersion: (orderId: string) => Promise<void>;
    };
    const fulfillmentService = container.resolve(Modules.FULFILLMENT) as {
      updateFulfillment: (id: string, data: Record<string, unknown>) => Promise<unknown>;
    };

    await fulfillmentService.updateFulfillment(compensationInput.fulfillment_id, {
      canceled_at: compensationInput.canceled_at,
    });
    await orderService.revertLastVersion(compensationInput.order_id);
  },
);

export const queryOrderStatus = async (
  container: Parameters<Parameters<typeof createStep>[1]>[1]["container"],
  orderId: string,
): Promise<string | undefined> => {
  const query = container.resolve(ContainerRegistrationKeys.QUERY);
  const { data } = await query.graph({
    entity: "order",
    fields: ["id", "status"],
    filters: { id: orderId },
  });
  const order = data[0] as SpreadconnectWebhookOrderRecord | undefined;

  return order?.status ?? undefined;
};

export const cancelSpreadconnectWebhookOrderStep = createStep(
  "cancel-spreadconnect-webhook-order",
  async (
    target: SpreadconnectOrderCancellationTarget,
    { container },
  ): Promise<
    StepResponse<{
      status: "skipped" | "canceled" | "already_canceled" | "active_order_change";
      order_id?: string;
    }>
  > => {
    if (target.action !== "cancel") {
      return new StepResponse({ status: "skipped" });
    }

    const logger = container.resolve(ContainerRegistrationKeys.LOGGER) as Logger;

    try {
      await cancelOrderWorkflow(container).run({
        input: {
          order_id: target.order_id,
          no_notification: true,
        },
      });

      return new StepResponse({
        status: "canceled",
        order_id: target.order_id,
      });
    } catch (error) {
      if (isOrderAlreadyCanceledError(error)) {
        return new StepResponse({
          status: "already_canceled",
          order_id: target.order_id,
        });
      }

      if (isActiveOrderChangeError(error)) {
        const orderCanceled = (await queryOrderStatus(container, target.order_id)) === "canceled";

        logger.warn(
          JSON.stringify({
            event: "spreadconnect_order_cancelled_webhook_active_order_change",
            spreadconnect_order_id: target.spreadconnect_order_id,
            external_order_reference: target.external_order_reference,
            medusa_order_id: target.order_id,
            action: orderCanceled ? "already_canceled" : "ignored",
            reason: "active_order_change",
          }),
        );

        return new StepResponse({
          status: orderCanceled ? "already_canceled" : "active_order_change",
          order_id: target.order_id,
        });
      }

      throw error;
    }
  },
);
