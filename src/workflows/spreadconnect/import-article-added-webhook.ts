import { createProductsWorkflow } from "@medusajs/medusa/core-flows";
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
  mapArticleWebhookToCreateProductInput,
} from "../../modules/spreadconnect/mappers/article-added-to-medusa-product.js";
import SpreadconnectService from "../../modules/spreadconnect/service.js";
import {
  type ArticleAddedWebhookPayload,
  isArticleAddedWebhookPayload,
  isSpreadconnectWebhookEnvelope,
} from "../../modules/spreadconnect/types/webhook.js";
import { resolveArticleWebhookVariantStocks } from "./resolve-article-variant-stocks.js";
import { resolveArticleSizeCharts } from "./resolve-article-size-charts.js";
import {
  resolveGlobalProductOptions,
  toCreateProductOptionLinks,
} from "./resolve-global-product-options.js";
import { syncSpreadconnectProductPresentation } from "./sync-article-presentation.js";
import { syncSpreadconnectVariantInventory } from "./sync-article-inventory.js";

type ImportArticleAddedWebhookInput = {
  payload: unknown;
};

type ImportArticleAddedWebhookStepOutput = {
  status: "ignored" | "created";
  eventType?: string;
  externalId?: string;
  productId?: string;
};

export const importArticleAddedWebhookStep = createStep(
  "import-spreadconnect-article-added-webhook-step",
  async (
    input: ImportArticleAddedWebhookInput,
    { container },
  ): Promise<StepResponse<ImportArticleAddedWebhookStepOutput>> => {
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

    if (input.payload.eventType !== "Article.added") {
      logger.info(
        `Ignoring Spreadconnect webhook event ${input.payload.eventType} in Article.added import workflow.`,
      );
      return new StepResponse<ImportArticleAddedWebhookStepOutput>({
        status: "ignored",
        eventType: input.payload.eventType,
      });
    }

    if (!isArticleAddedWebhookPayload(input.payload)) {
      throw new Error("Invalid Article.added webhook payload.");
    }

    const payload: ArticleAddedWebhookPayload =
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
    const shippingProfileId = spreadconnectService.getShippingProfileId();
    const defaultStockLocationId =
      spreadconnectService.getDefaultStockLocationId();
    const articleId = payload.data.article.id;
    const externalId = buildSpreadconnectProductExternalId(articleId);

    const existingProducts = await productModuleService.listProducts({
      external_id: externalId,
    });
    const [existingProduct] = existingProducts;

    if (existingProduct) {
      logger.info(
        `Ignoring Article.added webhook for existing product ${existingProduct.id} with external_id ${externalId}.`,
      );
      return new StepResponse<ImportArticleAddedWebhookStepOutput>({
        status: "ignored",
        externalId,
        productId: existingProduct.id,
      });
    }

    const mappedCreateInput = mapArticleWebhookToCreateProductInput({
      payload,
      currencyCode,
      shippingProfileId,
      sizeChartsByProductTypeId,
    });
    const globalOptions = await resolveGlobalProductOptions({
      options: mapArticleWebhookToProductOptions(payload),
      productModuleService,
      logger,
    });

    mappedCreateInput.options = toCreateProductOptionLinks(globalOptions);

    const { result } = await createProductsWorkflow(container).run({
      input: {
        products: [mappedCreateInput],
      },
    });

    const createdProductId = result[0]?.id;

    if (createdProductId) {
      await syncSpreadconnectProductPresentation(
        {
          payload,
          productId: createdProductId,
        },
        productModuleService,
        logger,
      );
      await syncSpreadconnectVariantInventory(
        {
          payload,
          productId: createdProductId,
          defaultStockLocationId,
        },
        container as any,
      );
    }

    return new StepResponse<ImportArticleAddedWebhookStepOutput>({
      status: "created",
      externalId,
      productId: createdProductId,
    });
  },
);

export const importArticleAddedWebhookWorkflow = createWorkflow(
  "import-spreadconnect-article-added-webhook",
  (input: ImportArticleAddedWebhookInput) => {
    const result = importArticleAddedWebhookStep(input);

    return new WorkflowResponse(result);
  },
);
