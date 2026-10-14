import { updateProductsWorkflow } from "@medusajs/medusa/core-flows";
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

import { SPREADCONNECT_MODULE } from "../../modules/spreadconnect/index.js";
import {
  buildSpreadconnectProductExternalId,
  mapArticleWebhookToProductOptions,
  mapArticleWebhookToUpdateProductDetailsInput,
  mapArticleWebhookToUpdateProductInput,
} from "../../modules/spreadconnect/mappers/article-added-to-medusa-product.js";
import SpreadconnectService from "../../modules/spreadconnect/service.js";
import {
  type ArticleUpdatedWebhookPayload,
  isArticleUpdatedWebhookPayload,
  isSpreadconnectWebhookEnvelope,
} from "../../modules/spreadconnect/types/webhook.js";
import { resolveArticleWebhookVariantStocks } from "./resolve-article-variant-stocks.js";
import { resolveArticleSizeCharts } from "./resolve-article-size-charts.js";
import {
  ensureProductGlobalOptionValueLinks,
  resolveGlobalProductOptions,
  syncProductGlobalOptionValueLinks,
  toProductOptionIds,
} from "./resolve-global-product-options.js";
import { syncSpreadconnectProductPresentation } from "./sync-article-presentation.js";
import { syncSpreadconnectVariantInventory } from "./sync-article-inventory.js";

type ImportArticleUpdatedWebhookInput = {
  payload: unknown;
};

type ImportArticleUpdatedWebhookStepOutput = {
  status: "ignored" | "updated";
  eventType?: string;
  externalId?: string;
  productId?: string;
};

export const importArticleUpdatedWebhookStep = createStep(
  "import-spreadconnect-article-updated-webhook-step",
  async (
    input: ImportArticleUpdatedWebhookInput,
    { container },
  ): Promise<StepResponse<ImportArticleUpdatedWebhookStepOutput>> => {
    const logger = container.resolve("logger") as Logger;
    const productModuleService = container.resolve(
      Modules.PRODUCT,
    ) as IProductModuleService;
    const spreadconnectService = container.resolve(
      SPREADCONNECT_MODULE,
    ) as SpreadconnectService;

    if (!isSpreadconnectWebhookEnvelope(input.payload)) {
      throw new Error("Invalid Spreadconnect webhook payload.");
    }

    if (input.payload.eventType !== "Article.updated") {
      logger.info(
        `Ignoring Spreadconnect webhook event ${input.payload.eventType} in Article.updated import workflow.`,
      );
      return new StepResponse<ImportArticleUpdatedWebhookStepOutput>({
        status: "ignored",
        eventType: input.payload.eventType,
      });
    }

    if (!isArticleUpdatedWebhookPayload(input.payload)) {
      throw new Error("Invalid Article.updated webhook payload.");
    }

    const payload: ArticleUpdatedWebhookPayload =
      await resolveArticleWebhookVariantStocks({
        payload: input.payload,
        spreadconnectService,
        logger,
      });
    const sizeChartsByProductTypeId = await resolveArticleSizeCharts({
      payload,
      spreadconnectService,
      logger,
    });
    const currencyCode = spreadconnectService.getDefaultCurrencyCode();
    const defaultStockLocationId =
      spreadconnectService.getDefaultStockLocationId();
    const articleId = payload.data.article.id;
    const externalId = buildSpreadconnectProductExternalId(articleId);

    const existingProducts = await productModuleService.listProducts(
      {
        external_id: externalId,
      },
      {
        relations: ["variants", "images"],
      },
    );
    const [existingProduct] = existingProducts;

    if (existingProducts.length > 1) {
      logger.warn(
        `Found multiple products with external_id ${externalId}. Updating the first match (${existingProduct.id}).`,
      );
    }

    if (!existingProduct) {
      logger.info(
        `Ignoring Article.updated webhook for missing product with external_id ${externalId}.`,
      );
      return new StepResponse<ImportArticleUpdatedWebhookStepOutput>({
        status: "ignored",
        externalId,
      });
    }

    const mappedUpdateInput = mapArticleWebhookToUpdateProductInput({
      payload,
      existingProduct,
      currencyCode,
      sizeChartsByProductTypeId,
    });
    const globalOptions = await resolveGlobalProductOptions({
      options: mapArticleWebhookToProductOptions(payload),
      productModuleService,
      logger,
    });

    mappedUpdateInput.option_ids = toProductOptionIds(globalOptions);

    await ensureProductGlobalOptionValueLinks({
      productId: existingProduct.id,
      options: globalOptions,
      productModuleService,
    });

    const { result } = await updateProductsWorkflow(container).run({
      input: {
        products: [mappedUpdateInput],
      },
    });

    const updatedProductId = result[0]?.id;
    const productId = updatedProductId || existingProduct.id;

    await syncProductGlobalOptionValueLinks({
      productId,
      options: globalOptions,
      productModuleService,
    });

    await productModuleService.updateProducts(
      productId,
      mapArticleWebhookToUpdateProductDetailsInput(
        payload,
        sizeChartsByProductTypeId,
      ),
    );

    if (productId) {
      await syncSpreadconnectProductPresentation(
        {
          payload,
          productId,
        },
        productModuleService,
        logger,
      );
      await syncSpreadconnectVariantInventory(
        {
          payload,
          productId,
          defaultStockLocationId,
        },
        container as any,
      );
    }

    return new StepResponse<ImportArticleUpdatedWebhookStepOutput>({
      status: "updated",
      externalId,
      productId,
    });
  },
);

export const importArticleUpdatedWebhookWorkflow = createWorkflow(
  "import-spreadconnect-article-updated-webhook",
  (input: ImportArticleUpdatedWebhookInput) => {
    const result = importArticleUpdatedWebhookStep(input);

    return new WorkflowResponse(result);
  },
);
