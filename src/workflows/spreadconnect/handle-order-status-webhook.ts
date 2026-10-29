import { spreadconnectOrderLockKey } from "../../lib/spreadconnect-order-lock.js";
import {
  acquireLockStep,
  createOrderFulfillmentWorkflow,
  releaseLockStep,
} from "@medusajs/medusa/core-flows";
import type { Logger, Query } from "@medusajs/framework/types";
import { ContainerRegistrationKeys } from "@medusajs/framework/utils";
import {
  createStep,
  createWorkflow,
  StepResponse,
  transform,
  when,
  WorkflowResponse,
} from "@medusajs/framework/workflows-sdk";

import { SPREADCONNECT_MODULE } from "../../modules/spreadconnect/index.js";
import SpreadconnectService from "../../modules/spreadconnect/service.js";
import {
  getMedusaOrderIdFromSpreadconnectExternalReference,
  getSpreadconnectWebhookExternalOrderReference,
  getSpreadconnectWebhookOrderId,
  isOrderNeedsActionWebhookPayload,
  isOrderProcessedWebhookPayload,
  isSpreadconnectWebhookEnvelope,
  type OrderNeedsActionWebhookPayload,
  type OrderProcessedWebhookPayload,
} from "../../modules/spreadconnect/types/webhook.js";
import {
  preparePaidSpreadconnectFulfillmentState,
  type PreparedSpreadconnectOrderSubmission,
  type ReconciliationOrder,
  type ReconciliationPaymentCollection,
  type ReconciliationShippingOption,
} from "../spreadconnect-fulfillment/steps/prepare-paid-spreadconnect-fulfillment.js";
import { storeSpreadconnectSubmissionOnShippingMethodStep } from "../spreadconnect-fulfillment/steps/store-spreadconnect-submission.js";
import type {
  SpreadconnectOrderSubmissionResult,
} from "../spreadconnect-fulfillment/steps/submit-paid-spreadconnect-order.js";
import type {
  NormalizedSpreadconnectPrice,
  NormalizedSpreadconnectShippingType,
} from "../../providers/spreadconnect-fulfillment/mapper.js";

type HandleOrderStatusWebhookInput = {
  payload: unknown;
};

type HandleOrderStatusWebhookOutput = {
  status: "ignored" | "logged";
  eventType?: string;
  priority?: "info" | "warn";
};

export type SpreadconnectOrderProcessedLockTarget =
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
      spreadconnect_order_reference: string | null;
      external_order_reference: string;
    };

export type SpreadconnectOrderProcessedTarget =
  | {
      action: "ignored";
      reason:
        | "invalid_payload"
        | "missing_medusa_reference"
        | "order_not_found"
        | "order_canceled"
        | "not_spreadconnect"
        | "spreadconnect_order_mismatch";
      spreadconnect_order_id?: string;
      external_order_reference?: string | null;
    }
  | {
      action: "already_fulfilled";
      order_id: string;
      fulfillment_id: string;
      spreadconnect_order_id: string;
      external_order_reference: string;
    }
  | {
      action: "fulfill";
      order_id: string;
      shipping_method_id: string;
      spreadconnect_order_id: string;
      spreadconnect_order_reference: string | null;
      external_order_reference: string;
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

const orderStatusLogPayload = (
  payload: OrderProcessedWebhookPayload | OrderNeedsActionWebhookPayload,
) => ({
  spreadconnect_order_id: getSpreadconnectWebhookOrderId(payload),
  spreadconnect_order_reference: toNonEmptyString(payload.data.order?.orderReference ?? payload.data.orderReference) ?? null,
  external_order_reference: getSpreadconnectWebhookExternalOrderReference(payload),
  state: payload.data.order?.state ?? payload.data.state,
});

const getSpreadconnectOrderIdFromData = (
  data: Record<string, unknown> | null | undefined,
): string | undefined =>
  isRecord(data) ? toNonEmptyString(data.spreadconnect_order_id) : undefined;

const isMatchingSpreadconnectFulfillment = (
  fulfillment: NonNullable<ReconciliationOrder["fulfillments"]>[number],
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

const resolveSpreadconnectShippingMethod = (
  order: ReconciliationOrder,
  spreadconnectOrderId: string,
) => {
  const spreadconnectMethods = (order.shipping_methods ?? []).filter((method) => {
    const data = isRecord(method.data) ? method.data : {};

    return data.integration === "spreadconnect" || Boolean(data.spreadconnect_order_id);
  });
  const matchingStoredMethod = spreadconnectMethods.find(
    (method) => getSpreadconnectOrderIdFromData(method.data) === spreadconnectOrderId,
  );

  if (matchingStoredMethod) {
    return matchingStoredMethod;
  }

  if (spreadconnectMethods.some((method) => getSpreadconnectOrderIdFromData(method.data))) {
    return undefined;
  }

  return spreadconnectMethods[0];
};

export const resolveSpreadconnectOrderProcessedLockState = (input: {
  payload: unknown;
}): SpreadconnectOrderProcessedLockTarget => {
  if (!isOrderProcessedWebhookPayload(input.payload)) {
    return {
      action: "ignored",
      reason: "invalid_payload",
    };
  }

  const spreadconnectOrderId = getSpreadconnectWebhookOrderId(input.payload);
  const externalOrderReference =
    getSpreadconnectWebhookExternalOrderReference(input.payload) || null;
  const medusaOrderId = getMedusaOrderIdFromSpreadconnectExternalReference(input.payload);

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
    spreadconnect_order_reference: toNonEmptyString(input.payload.data.order?.orderReference ?? input.payload.data.orderReference) ?? null,
    external_order_reference: externalOrderReference,
  };
};

export const resolveSpreadconnectOrderProcessedTargetState = (input: {
  payload: unknown;
  order?: ReconciliationOrder;
}): SpreadconnectOrderProcessedTarget => {
  if (!isOrderProcessedWebhookPayload(input.payload)) {
    return {
      action: "ignored",
      reason: "invalid_payload",
    };
  }

  const spreadconnectOrderId = getSpreadconnectWebhookOrderId(input.payload);
  const externalOrderReference =
    getSpreadconnectWebhookExternalOrderReference(input.payload) || null;
  const medusaOrderId = getMedusaOrderIdFromSpreadconnectExternalReference(input.payload);

  if (!medusaOrderId || !externalOrderReference) {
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
      action: "ignored",
      reason: "order_canceled",
      spreadconnect_order_id: spreadconnectOrderId,
      external_order_reference: externalOrderReference,
    };
  }

  const fulfillment = input.order.fulfillments?.find((fulfillment) =>
    isMatchingSpreadconnectFulfillment(fulfillment, spreadconnectOrderId),
  );

  if (fulfillment) {
    return {
      action: "already_fulfilled",
      order_id: input.order.id,
      fulfillment_id: fulfillment.id,
      spreadconnect_order_id: spreadconnectOrderId,
      external_order_reference: externalOrderReference,
    };
  }

  const shippingMethod = resolveSpreadconnectShippingMethod(input.order, spreadconnectOrderId);

  if (!shippingMethod?.id) {
    const hasSubmittedSpreadconnectMethod = (input.order.shipping_methods ?? []).some((method) =>
      getSpreadconnectOrderIdFromData(method.data),
    );

    return {
      action: "ignored",
      reason: hasSubmittedSpreadconnectMethod ? "spreadconnect_order_mismatch" : "not_spreadconnect",
      spreadconnect_order_id: spreadconnectOrderId,
      external_order_reference: externalOrderReference,
    };
  }

  return {
    action: "fulfill",
    order_id: input.order.id,
    shipping_method_id: shippingMethod.id,
    spreadconnect_order_id: spreadconnectOrderId,
    spreadconnect_order_reference: toNonEmptyString(input.payload.data.order?.orderReference ?? input.payload.data.orderReference) ?? null,
    external_order_reference: externalOrderReference,
  };
};

const logProcessedTarget = (
  logger: Logger,
  target: SpreadconnectOrderProcessedTarget,
) => {
  logger.info(
    JSON.stringify({
      event: "spreadconnect_order_processed_webhook",
      spreadconnect_order_id: target.spreadconnect_order_id,
      external_order_reference: target.external_order_reference,
      medusa_order_id: "order_id" in target ? target.order_id : undefined,
      action: target.action,
      reason: target.action === "ignored" ? target.reason : undefined,
      fulfillment_id:
        target.action === "already_fulfilled" ? target.fulfillment_id : undefined,
    }),
  );
};

export const handleSpreadconnectOrderStatusWebhookStep = createStep(
  "handle-spreadconnect-order-status-webhook-step",
  async (
    input: HandleOrderStatusWebhookInput,
    { container },
  ): Promise<StepResponse<HandleOrderStatusWebhookOutput>> => {
    const logger = container.resolve(ContainerRegistrationKeys.LOGGER) as Logger;

    if (!isSpreadconnectWebhookEnvelope(input.payload)) {
      throw new Error("Invalid Spreadconnect webhook payload.");
    }

    if (isOrderNeedsActionWebhookPayload(input.payload)) {
      logger.warn(
        JSON.stringify({
          event: "spreadconnect_order_needs_action_webhook",
          ...orderStatusLogPayload(input.payload),
        }),
      );

      return new StepResponse({
        status: "logged",
        eventType: "Order.needs-action",
        priority: "warn",
      });
    }

    if (!isOrderProcessedWebhookPayload(input.payload)) {
      logger.info(
        `Ignoring Spreadconnect webhook event ${input.payload.eventType} in order status workflow.`,
      );
    }

    return new StepResponse({
      status: "ignored",
      eventType: input.payload.eventType,
    });
  },
);

const resolveSpreadconnectOrderProcessedLockTargetStep = createStep(
  "resolve-spreadconnect-order-processed-lock-target",
  async (
    input: HandleOrderStatusWebhookInput,
  ): Promise<StepResponse<SpreadconnectOrderProcessedLockTarget>> =>
    new StepResponse(resolveSpreadconnectOrderProcessedLockState({ payload: input.payload })),
);

const resolveSpreadconnectOrderProcessedTargetStep = createStep(
  "resolve-spreadconnect-order-processed-target",
  async (
    input: HandleOrderStatusWebhookInput & {
      lockTarget: SpreadconnectOrderProcessedLockTarget;
      acquiredLock?: unknown;
    },
    { container },
  ): Promise<StepResponse<SpreadconnectOrderProcessedTarget>> => {
    const logger = container.resolve(ContainerRegistrationKeys.LOGGER) as Logger;

    if (input.lockTarget.action === "ignored") {
      const target: SpreadconnectOrderProcessedTarget = {
        action: "ignored",
        reason: input.lockTarget.reason,
        spreadconnect_order_id: input.lockTarget.spreadconnect_order_id,
        external_order_reference: input.lockTarget.external_order_reference,
      };

      if (isOrderProcessedWebhookPayload(input.payload)) {
        logProcessedTarget(logger, target);
      }

      return new StepResponse(target);
    }

    const query = container.resolve(ContainerRegistrationKeys.QUERY) as unknown as Query;
    const { data } = await query.graph({
      entity: "order",
      fields: [
        "id",
        "status",
        "shipping_methods.id",
        "shipping_methods.data",
        "fulfillments.id",
        "fulfillments.provider_id",
        "fulfillments.canceled_at",
        "fulfillments.data",
      ],
      filters: { id: input.lockTarget.order_id },
    });
    const order = data[0] as ReconciliationOrder | undefined;
    const target = resolveSpreadconnectOrderProcessedTargetState({
      payload: input.payload,
      order,
    });

    logProcessedTarget(logger, target);

    return new StepResponse(target);
  },
);

const prepareProcessedSpreadconnectFulfillmentStep = createStep(
  "prepare-processed-spreadconnect-fulfillment",
  async (
    target: SpreadconnectOrderProcessedTarget,
    { container },
  ): Promise<StepResponse<PreparedSpreadconnectOrderSubmission>> => {
    if (target.action !== "fulfill") {
      return new StepResponse({
        eligible: false,
        reason: target.action === "already_fulfilled" ? "already_fulfilled" : "order_not_found",
      });
    }

    const query = container.resolve(ContainerRegistrationKeys.QUERY) as unknown as Query;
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
    const paymentCollectionId = order?.payment_collections?.[0]?.id;

    if (!paymentCollectionId) {
      return new StepResponse({
        eligible: false,
        reason: "payment_collection_not_found",
        order_id: target.order_id,
      });
    }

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
      filters: { id: paymentCollectionId },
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

    return new StepResponse(
      preparePaidSpreadconnectFulfillmentState({
        order,
        paymentCollection,
        shippingOptions: shippingOptions as unknown as ReconciliationShippingOption[],
        configuredFulfillmentProviderId,
        allowSubmitted: true,
        shippingMethodId: target.shipping_method_id,
        target: {
          order_id: target.order_id,
          payment_collection_id: paymentCollectionId,
        },
      }),
    );
  },
);

export const handleSpreadconnectOrderStatusWebhookWorkflow = createWorkflow(
  "handle-spreadconnect-order-status-webhook",
  function (input: HandleOrderStatusWebhookInput) {
    handleSpreadconnectOrderStatusWebhookStep(input);

    const lockTarget = resolveSpreadconnectOrderProcessedLockTargetStep(input);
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

    const target = resolveSpreadconnectOrderProcessedTargetStep({
      payload: input.payload,
      lockTarget,
      acquiredLock,
    });
    const prepared = prepareProcessedSpreadconnectFulfillmentStep(target);
    const processedSubmission = transform(
      { target, prepared },
      ({ target, prepared }): SpreadconnectOrderSubmissionResult => {
        if (target.action !== "fulfill" || !prepared.eligible) {
          return {
            status: "skipped",
          };
        }

        const methodData = prepared.order.shipping_methods?.[0]?.data;
        const data = isRecord(methodData) ? methodData : {};

        return {
          status: "submitted",
          order_id: target.order_id,
          shipping_method_id: target.shipping_method_id,
          shipping_option_id: prepared.shipping_option_id,
          preferred_type: prepared.preferred_type,
          spreadconnect_order_id: target.spreadconnect_order_id,
          spreadconnect_order_reference: target.spreadconnect_order_reference,
          external_order_reference: target.external_order_reference,
          shipping_type: isRecord(data.shipping_type)
            ? (data.shipping_type as NormalizedSpreadconnectShippingType)
            : undefined,
          shipping_price: isRecord(data.shipping_price)
            ? (data.shipping_price as NormalizedSpreadconnectPrice)
            : undefined,
        };
      },
    );
    const storedSubmission = storeSpreadconnectSubmissionOnShippingMethodStep({
      prepared,
      submission: processedSubmission,
      status: "processed",
    });
    const fulfillmentInput = transform(
      { prepared, storedSubmission },
      ({ prepared }) => {
        if (!prepared.eligible) {
          return {
            order_id: "",
            shipping_option_id: "",
            items: [],
          };
        }

        return {
          order_id: prepared.order_id,
          shipping_option_id: prepared.shipping_option_id,
          items: prepared.items,
        };
      },
    );
    const fulfillment = when(
      "create-processed-spreadconnect-fulfillment",
      { target, prepared },
      ({ target, prepared }) => target.action === "fulfill" && prepared.eligible,
    ).then(() =>
      createOrderFulfillmentWorkflow.runAsStep({
        input: fulfillmentInput,
      }),
    );
    const releaseLockInput = transform(
      { lockTarget, storedSubmission, fulfillment },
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
      prepared,
      storedSubmission,
      fulfillment,
    });
  },
);
