import { deleteProductsWorkflow } from "@medusajs/medusa/core-flows";
import type {
  IProductModuleService,
  Logger,
} from "@medusajs/framework/types";
import { Modules } from "@medusajs/framework/utils";
import {
  createStep,
  createWorkflow,
  StepResponse,
  WorkflowResponse,
} from "@medusajs/framework/workflows-sdk";

import {
  buildSpreadconnectProductExternalId,
} from "../../modules/spreadconnect/mappers/article-added-to-medusa-product.js";
import {
  type ArticleRemovedWebhookPayload,
  getArticleRemovedWebhookArticleId,
  isArticleRemovedWebhookPayload,
  isSpreadconnectWebhookEnvelope,
} from "../../modules/spreadconnect/types/webhook.js";

type ImportArticleRemovedWebhookInput = {
  payload: unknown;
};

type ImportArticleRemovedWebhookStepOutput = {
  status: "ignored" | "deleted";
  eventType?: string;
  externalId?: string;
  productIds?: string[];
};

export const importArticleRemovedWebhookStep = createStep(
  "import-spreadconnect-article-removed-webhook-step",
  async (
    input: ImportArticleRemovedWebhookInput,
    { container },
  ): Promise<StepResponse<ImportArticleRemovedWebhookStepOutput>> => {
    const logger = container.resolve("logger") as Logger;
    const productModuleService = container.resolve(
      Modules.PRODUCT,
    ) as IProductModuleService;

    if (!isSpreadconnectWebhookEnvelope(input.payload)) {
      throw new Error("Invalid Spreadconnect webhook payload.");
    }

    if (input.payload.eventType !== "Article.removed") {
      logger.info(
        `Ignoring Spreadconnect webhook event ${input.payload.eventType} in Article.removed import workflow.`,
      );
      return new StepResponse<ImportArticleRemovedWebhookStepOutput>({
        status: "ignored",
        eventType: input.payload.eventType,
      });
    }

    if (!isArticleRemovedWebhookPayload(input.payload)) {
      throw new Error("Invalid Article.removed webhook payload.");
    }

    const payload: ArticleRemovedWebhookPayload = input.payload;
    const articleId = getArticleRemovedWebhookArticleId(payload);
    const externalId = buildSpreadconnectProductExternalId(articleId);

    const existingProducts = await productModuleService.listProducts({
      external_id: externalId,
    });

    if (!existingProducts.length) {
      logger.info(
        `Ignoring Article.removed webhook for missing product with external_id ${externalId}.`,
      );
      return new StepResponse<ImportArticleRemovedWebhookStepOutput>({
        status: "ignored",
        externalId,
      });
    }

    if (existingProducts.length > 1) {
      logger.warn(
        `Found multiple products with external_id ${externalId}. Deleting all matches.`,
      );
    }

    const productIds = existingProducts.map((product) => product.id);

    await deleteProductsWorkflow(container).run({
      input: {
        ids: productIds,
      },
    });

    return new StepResponse<ImportArticleRemovedWebhookStepOutput>({
      status: "deleted",
      externalId,
      productIds,
    });
  },
);

export const importArticleRemovedWebhookWorkflow = createWorkflow(
  "import-spreadconnect-article-removed-webhook",
  (input: ImportArticleRemovedWebhookInput) => {
    const result = importArticleRemovedWebhookStep(input);

    return new WorkflowResponse(result);
  },
);
