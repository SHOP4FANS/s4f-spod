import type { IProductModuleService, Logger } from "@medusajs/framework/types";
import { Modules } from "@medusajs/framework/utils";
import {
  createStep,
  createWorkflow,
  StepResponse,
  WorkflowResponse,
} from "@medusajs/framework/workflows-sdk";

import { getSpreadconnectArticleIdFromProduct } from "../../mappers/article-id";
import { SPREADCONNECT_MODULE } from "../../modules/spreadconnect/index";
import SpreadconnectService from "../../modules/spreadconnect/service";

type SyncProductDeleteToSpreadconnectInput = {
  productId: string;
};

type SyncProductDeleteToSpreadconnectStepOutput = {
  status: "ignored" | "deleted" | "not_found";
  productId: string;
  articleId?: number;
  reason?: string;
  responseStatus?: number;
};

export const syncProductDeleteToSpreadconnectStep = createStep(
  "sync-medusa-product-delete-to-spreadconnect-step",
  async (
    input: SyncProductDeleteToSpreadconnectInput,
    { container },
  ): Promise<StepResponse<SyncProductDeleteToSpreadconnectStepOutput>> => {
    const logger = container.resolve("logger") as Logger;
    const productModuleService = container.resolve(Modules.PRODUCT) as IProductModuleService;
    const spreadconnectService = container.resolve(SPREADCONNECT_MODULE) as SpreadconnectService;

    let product;

    try {
      product = await productModuleService.retrieveProduct(input.productId, {
        withDeleted: true,
      });
    } catch (error) {
      if (!(error instanceof Error) || !("type" in error) || error.type !== "not_found")
        throw error;
      logger.warn(`Ignoring product.deleted event for missing product ${input.productId}.`);

      return new StepResponse<SyncProductDeleteToSpreadconnectStepOutput>({
        status: "ignored",
        productId: input.productId,
        reason: "product_not_found",
      });
    }

    const articleId = getSpreadconnectArticleIdFromProduct(product);

    if (!articleId) {
      logger.debug(
        `Ignoring product.deleted event for non-Spreadconnect product ${input.productId}.`,
      );

      return new StepResponse<SyncProductDeleteToSpreadconnectStepOutput>({
        status: "ignored",
        productId: input.productId,
        reason: "missing_spreadconnect_article_id",
      });
    }

    const result = await spreadconnectService.deleteArticle(articleId);

    return new StepResponse<SyncProductDeleteToSpreadconnectStepOutput>({
      status: result,
      articleId,
      productId: input.productId,
    });
  },
);

export const syncProductDeleteToSpreadconnectWorkflow = createWorkflow(
  "sync-medusa-product-delete-to-spreadconnect",
  (input: SyncProductDeleteToSpreadconnectInput) => {
    const result = syncProductDeleteToSpreadconnectStep(input);

    return new WorkflowResponse(result);
  },
);
