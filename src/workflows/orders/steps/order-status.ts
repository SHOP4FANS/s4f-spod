import type { Logger } from "@medusajs/framework/types";
import { ContainerRegistrationKeys } from "@medusajs/framework/utils";
import { createStep, StepResponse } from "@medusajs/framework/workflows-sdk";
import { SPREADCONNECT_MODULE } from "../../../modules/spreadconnect/index";
import SpreadconnectService from "../../../modules/spreadconnect/service";
import {
  HandleOrderStatusWebhookInput,
  HandleOrderStatusWebhookOutput,
  orderStatusLogPayload,
  resolveSpreadconnectOrderProcessedLockState,
  resolveSpreadconnectOrderProcessedTargetState,
  SpreadconnectOrderProcessedLockTarget,
  SpreadconnectOrderProcessedTarget,
} from "../../../policies/order-status";
import {
  isOrderNeedsActionWebhookPayload,
  isOrderProcessedWebhookPayload,
  isSpreadconnectWebhookEnvelope,
} from "../../../types/webhook";
import {
  preparePaidSpreadconnectFulfillmentState,
  type PreparedSpreadconnectOrderSubmission,
  type ReconciliationOrder,
  type ReconciliationPaymentCollection,
  type ReconciliationShippingOption,
} from "../../fulfillment/steps/prepare-paid-spreadconnect-fulfillment";

export const logProcessedTarget = (logger: Logger, target: SpreadconnectOrderProcessedTarget) => {
  logger.info(
    JSON.stringify({
      event: "spreadconnect_order_processed_webhook",
      spreadconnect_order_id: target.spreadconnect_order_id,
      external_order_reference: target.external_order_reference,
      medusa_order_id: "order_id" in target ? target.order_id : undefined,
      action: target.action,
      reason: target.action === "ignored" ? target.reason : undefined,
      fulfillment_id: target.action === "already_fulfilled" ? target.fulfillment_id : undefined,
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

export const resolveSpreadconnectOrderProcessedLockTargetStep = createStep(
  "resolve-spreadconnect-order-processed-lock-target",
  async (
    input: HandleOrderStatusWebhookInput,
  ): Promise<StepResponse<SpreadconnectOrderProcessedLockTarget>> =>
    new StepResponse(resolveSpreadconnectOrderProcessedLockState({ payload: input.payload })),
);

export const resolveSpreadconnectOrderProcessedTargetStep = createStep(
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

    const query = container.resolve(ContainerRegistrationKeys.QUERY);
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

export const prepareProcessedSpreadconnectFulfillmentStep = createStep(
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

    const query = container.resolve(ContainerRegistrationKeys.QUERY);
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
        shippingOptions: shippingOptions as ReconciliationShippingOption[],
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
