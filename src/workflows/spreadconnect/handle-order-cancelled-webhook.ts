import { spreadconnectOrderLockKey } from "../../lib/spreadconnect-order-lock.js";
import {
  acquireLockStep,
  cancelOrderWorkflow,
  releaseLockStep,
} from "@medusajs/medusa/core-flows";
import type { Logger, Query } from "@medusajs/framework/types";
import {
  ContainerRegistrationKeys,
  MathBN,
  Modules,
} from "@medusajs/framework/utils";
import {
  createStep,
  createWorkflow,
  StepResponse,
  transform,
  when,
  WorkflowResponse,
} from "@medusajs/framework/workflows-sdk";

import {
  getMedusaOrderIdFromSpreadconnectExternalReference,
  getSpreadconnectWebhookExternalOrderReference,
  getSpreadconnectWebhookOrderId,
  isOrderCancelledWebhookPayload,
  type OrderCancelledWebhookPayload,
} from "../../modules/spreadconnect/types/webhook.js";

type HandleOrderCancelledWebhookInput = {
  payload: unknown;
};

export type SpreadconnectWebhookFulfillmentRecord = {
  id: string;
  provider_id?: string | null;
  canceled_at?: string | Date | null;
  shipped_at?: string | Date | null;
  items?: SpreadconnectWebhookFulfillmentItemRecord[] | null;
  data?: Record<string, unknown> | null;
};

type SpreadconnectWebhookFulfillmentItemRecord = {
  id?: string;
  quantity: unknown;
  line_item_id?: string | null;
  inventory_item_id?: string | null;
};

type SpreadconnectWebhookOrderItemRecord = {
  id: string;
  variant?: {
    manage_inventory?: boolean | null;
    inventory_items?: {
      inventory?: { id?: string | null } | string | null;
      required_quantity?: unknown;
    }[] | null;
  } | null;
};

export type SpreadconnectWebhookOrderRecord = {
  id: string;
  status?: string | null;
  items?: SpreadconnectWebhookOrderItemRecord[] | null;
  fulfillments?: SpreadconnectWebhookFulfillmentRecord[] | null;
  shipping_methods?: Array<{ data?: Record<string, unknown> | null }> | null;
};

export type SpreadconnectOrderCancellationLockTarget =
  | {
      action: "ignored";
      reason: "invalid_payload" | "missing_medusa_reference";
      spreadconnect_order_id?: string;
      external_order_reference?: string | null;
    }
  | {
      action: "lock";
      order_id: string;
      spreadconnect_order_id: string;
      external_order_reference: string;
    };

export type SpreadconnectOrderCancellationTarget =
  | {
      action: "ignored";
      reason: "invalid_payload" | "missing_medusa_reference" | "order_not_found" | "spreadconnect_order_mismatch";
      spreadconnect_order_id?: string;
      external_order_reference?: string | null;
    }
  | {
      action: "already_canceled";
      order_id: string;
      spreadconnect_order_id: string;
      external_order_reference: string;
    }
  | {
      action: "cancel";
      order_id: string;
      spreadconnect_order_id: string;
      external_order_reference: string;
      fulfillment_id?: string;
    };

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const toNonEmptyString = (value: unknown): string | undefined => {
  if (typeof value === "string") {
    const normalized = value.trim();

    return normalized || undefined;
  }

  if (typeof value === "number" && Number.isFinite(value)) {
    return String(value);
  }

  return undefined;
};

const isMatchingSpreadconnectFulfillment = (
  fulfillment: SpreadconnectWebhookFulfillmentRecord,
  spreadconnectOrderId: string,
): boolean => {
  if (fulfillment.canceled_at) {
    return false;
  }

  const data = isRecord(fulfillment.data) ? fulfillment.data : {};
  const fulfillmentOrderId = toNonEmptyString(data.spreadconnect_order_id);
  const isSpreadconnect =
    data.integration === "spreadconnect" || Boolean(fulfillmentOrderId);

  return isSpreadconnect && fulfillmentOrderId === spreadconnectOrderId;
};

export const resolveSpreadconnectOrderCancellationLockState = (input: {
  payload: unknown;
}): SpreadconnectOrderCancellationLockTarget => {
  if (!isOrderCancelledWebhookPayload(input.payload)) {
    return {
      action: "ignored",
      reason: "invalid_payload",
    };
  }

  const spreadconnectOrderId = getSpreadconnectWebhookOrderId(input.payload);
  const externalOrderReference =
    getSpreadconnectWebhookExternalOrderReference(input.payload) || null;
  const medusaOrderId = getMedusaOrderIdFromSpreadconnectExternalReference(
    input.payload,
  );

  if (!medusaOrderId || !externalOrderReference) {
    return {
      action: "ignored",
      reason: "missing_medusa_reference",
      spreadconnect_order_id: spreadconnectOrderId,
      external_order_reference: externalOrderReference,
    };
  }

  return {
    action: "lock",
    order_id: medusaOrderId,
    spreadconnect_order_id: spreadconnectOrderId,
    external_order_reference: externalOrderReference,
  };
};

export const resolveSpreadconnectOrderCancellationTargetState = (input: {
  payload: OrderCancelledWebhookPayload;
  order?: SpreadconnectWebhookOrderRecord;
}): SpreadconnectOrderCancellationTarget => {
  const spreadconnectOrderId = getSpreadconnectWebhookOrderId(input.payload);
  const externalOrderReference =
    getSpreadconnectWebhookExternalOrderReference(input.payload) || null;
  const medusaOrderId = getMedusaOrderIdFromSpreadconnectExternalReference(
    input.payload,
  );

  if (!medusaOrderId) {
    return {
      action: "ignored",
      reason: "missing_medusa_reference",
      spreadconnect_order_id: spreadconnectOrderId,
      external_order_reference: externalOrderReference,
    };
  }

  if (!input.order) {
    return {
      action: "ignored",
      reason: "order_not_found",
      spreadconnect_order_id: spreadconnectOrderId,
      external_order_reference: externalOrderReference,
    };
  }

  if (input.order.status === "canceled") {
    return {
      action: "already_canceled",
      order_id: input.order.id,
      spreadconnect_order_id: spreadconnectOrderId,
      external_order_reference: externalOrderReference ?? `medusa:${input.order.id}`,
    };
  }

  const fulfillment = input.order.fulfillments?.find((fulfillment) =>
    isMatchingSpreadconnectFulfillment(fulfillment, spreadconnectOrderId),
  );

  const hasStoredMatch = (input.order.shipping_methods ?? []).some((method) =>
    toNonEmptyString(method.data?.spreadconnect_order_id) === spreadconnectOrderId,
  ) || (input.order.fulfillments ?? []).some((entry) =>
    entry.data?.integration === "spreadconnect" &&
    toNonEmptyString(entry.data.spreadconnect_order_id) === spreadconnectOrderId,
  );
  if (!hasStoredMatch) {
    return {
      action: "ignored",
      reason: "spreadconnect_order_mismatch",
      spreadconnect_order_id: spreadconnectOrderId,
      external_order_reference: externalOrderReference,
    };
  }

  return {
    action: "cancel",
    order_id: input.order.id,
    spreadconnect_order_id: spreadconnectOrderId,
    external_order_reference: externalOrderReference ?? `medusa:${input.order.id}`,
    fulfillment_id: fulfillment?.id,
  };
};

const logCancellationTarget = (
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
      fulfillment_id:
        target.action === "cancel" ? target.fulfillment_id : undefined,
    }),
  );
};

const resolveSpreadconnectOrderCancellationLockTargetStep = createStep(
  "resolve-spreadconnect-order-cancellation-lock-target",
  async (
    input: HandleOrderCancelledWebhookInput,
  ): Promise<StepResponse<SpreadconnectOrderCancellationLockTarget>> =>
    new StepResponse(
      resolveSpreadconnectOrderCancellationLockState({ payload: input.payload }),
    ),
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

    const query = container.resolve(
      ContainerRegistrationKeys.QUERY,
    ) as unknown as Query;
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

const getInventoryId = (value: unknown): string | undefined => {
  if (typeof value === "string") {
    return toNonEmptyString(value);
  }

  if (isRecord(value)) {
    return toNonEmptyString(value.id);
  }

  return undefined;
};

const prepareCancelOrderFulfillmentItems = (input: {
  order: SpreadconnectWebhookOrderRecord;
  fulfillment: SpreadconnectWebhookFulfillmentRecord;
}) => {
  const fulfillmentItems = input.fulfillment.items ?? [];
  const lineItemIds = Array.from(
    new Set(
      fulfillmentItems
        .map((item) => toNonEmptyString(item.line_item_id))
        .filter((id): id is string => Boolean(id)),
    ),
  );

  return lineItemIds.map((lineItemId) => {
    const orderItem = input.order.items?.find((item) => item.id === lineItemId);
    const fulfillmentItem = fulfillmentItems.find(
      (item) => item.line_item_id === lineItemId,
    );
    const inventoryItems = orderItem?.variant?.manage_inventory
      ? orderItem.variant.inventory_items
      : undefined;
    let quantity = fulfillmentItem?.quantity;

    if (inventoryItems?.length && fulfillmentItem?.inventory_item_id) {
      const inventoryItem = inventoryItems.find(
        (item) =>
          getInventoryId(item.inventory) === fulfillmentItem.inventory_item_id,
      );

      if (inventoryItem?.required_quantity) {
        quantity = MathBN.div(
          quantity as Parameters<typeof MathBN.div>[0],
          inventoryItem.required_quantity as Parameters<typeof MathBN.div>[1],
        );
      }
    }

    return {
      id: lineItemId,
      quantity,
    };
  });
};

const cancelSpreadconnectWebhookFulfillmentLocallyStep = createStep(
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

    const query = container.resolve(
      ContainerRegistrationKeys.QUERY,
    ) as unknown as Query;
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

    if (
      !order ||
      order.status === "canceled" ||
      !fulfillment ||
      fulfillment.canceled_at
    ) {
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
      updateFulfillment: (
        id: string,
        data: Record<string, unknown>,
      ) => Promise<unknown>;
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
      updateFulfillment: (
        id: string,
        data: Record<string, unknown>,
      ) => Promise<unknown>;
    };

    await fulfillmentService.updateFulfillment(compensationInput.fulfillment_id, {
      canceled_at: compensationInput.canceled_at,
    });
    await orderService.revertLastVersion(compensationInput.order_id);
  },
);

const getErrorMessage = (error: unknown): string =>
  error instanceof Error
    ? error.message
    : isRecord(error) && typeof error.message === "string"
      ? error.message
      : "";

export const isActiveOrderChangeError = (error: unknown): boolean =>
  getErrorMessage(error).includes("already has an existing active order change");

export const isOrderAlreadyCanceledError = (error: unknown): boolean =>
  getErrorMessage(error).includes("has been canceled");

const queryOrderStatus = async (
  container: Parameters<Parameters<typeof createStep>[1]>[1]["container"],
  orderId: string,
): Promise<string | undefined> => {
  const query = container.resolve(
    ContainerRegistrationKeys.QUERY,
  ) as unknown as Query;
  const { data } = await query.graph({
    entity: "order",
    fields: ["id", "status"],
    filters: { id: orderId },
  });
  const order = data[0] as SpreadconnectWebhookOrderRecord | undefined;

  return order?.status ?? undefined;
};

const waitForOrderCanceled = async (
  container: Parameters<Parameters<typeof createStep>[1]>[1]["container"],
  orderId: string,
): Promise<boolean> => {
  for (let attempt = 0; attempt < 10; attempt += 1) {
    if ((await queryOrderStatus(container, orderId)) === "canceled") {
      return true;
    }

    await new Promise((resolve) => setTimeout(resolve, 300));
  }

  return false;
};

const cancelSpreadconnectWebhookOrderStep = createStep(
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
        const orderCanceled = await waitForOrderCanceled(container, target.order_id);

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

export const handleSpreadconnectOrderCancelledWebhookWorkflow = createWorkflow(
  "handle-spreadconnect-order-cancelled-webhook",
  function (input: HandleOrderCancelledWebhookInput) {
    const lockTarget = resolveSpreadconnectOrderCancellationLockTargetStep(input);
    const lock = transform({ lockTarget }, ({ lockTarget }) => ({
      key:
        lockTarget.action === "lock"
          ? spreadconnectOrderLockKey(lockTarget.order_id)
          : [],
      timeout: 30,
      ttl: 300,
      executeOnSubWorkflow: true,
    }));

    const acquiredLock = acquireLockStep(lock);

    const target = resolveSpreadconnectOrderCancellationTargetStep({
      payload: input.payload,
      lockTarget,
      acquiredLock,
    });

    const canceledFulfillment = when(
      "cancel-spreadconnect-order-fulfillment",
      { target },
      ({ target }) => target.action === "cancel" && Boolean(target.fulfillment_id),
    ).then(() => cancelSpreadconnectWebhookFulfillmentLocallyStep(target));

    const cancelOrderTarget = transform(
      { target, canceledFulfillment },
      ({ target }) => {
        if (target.action !== "cancel") {
          return {
            action: "ignored" as const,
            reason: "order_not_found" as const,
          };
        }

        return target;
      },
    );

    const canceledOrder = when(
      "cancel-spreadconnect-order",
      { target },
      ({ target }) => target.action === "cancel",
    ).then(() => cancelSpreadconnectWebhookOrderStep(cancelOrderTarget));

    const releaseLockInput = transform(
      { lockTarget, canceledFulfillment, canceledOrder },
      ({ lockTarget }) => ({
        key:
          lockTarget.action === "lock"
            ? spreadconnectOrderLockKey(lockTarget.order_id)
            : [],
        executeOnSubWorkflow: true,
      }),
    );

    releaseLockStep(releaseLockInput);

    return new WorkflowResponse({
      target,
      canceledFulfillment,
      canceledOrder,
    });
  },
);
