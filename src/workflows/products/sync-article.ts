import type { IProductModuleService, MedusaContainer } from "@medusajs/framework/types";
import { MedusaError, Modules } from "@medusajs/framework/utils";
import {
  createStep,
  createWorkflow,
  StepResponse,
  WorkflowResponse,
} from "@medusajs/framework/workflows-sdk";
import { createProductsWorkflow, updateProductsWorkflow } from "@medusajs/medusa/core-flows";
import {
  buildSpreadconnectProductExternalId,
  mapArticleWebhookToCreateProductInput,
  mapArticleWebhookToProductOptions,
  mapArticleWebhookToUpdateProductInput,
} from "../../mappers/product";
import { SPREADCONNECT_MODULE } from "../../modules/spreadconnect/index";
import SpreadconnectService from "../../modules/spreadconnect/service";
import { isArticleWebhookPayload } from "../../types/webhook";
import { resolveArticleSizeCharts } from "./resolve-article-size-charts";
import { resolveArticleWebhookVariantStocks } from "./resolve-article-variant-stocks";
import {
  ensureProductGlobalOptionValueLinks,
  resolveGlobalProductOptions,
  syncProductGlobalOptionValueLinks,
  toCreateProductOptionLinks,
  toProductOptionIds,
} from "./resolve-global-product-options";
import { syncSpreadconnectVariantInventory } from "./sync-article-inventory";
import { syncSpreadconnectProductPresentation } from "./sync-article-presentation";

export async function syncArticle(payloadInput: unknown, container: MedusaContainer) {
  if (!isArticleWebhookPayload(payloadInput)) {
    throw new MedusaError(MedusaError.Types.INVALID_DATA, "Invalid Spreadconnect article payload.");
  }
  const logger = container.resolve("logger");
  const productModuleService = container.resolve<IProductModuleService>(Modules.PRODUCT);
  const spreadconnectService = container.resolve<SpreadconnectService>(SPREADCONNECT_MODULE);
  const defaultStockLocationId = spreadconnectService.getDefaultStockLocationId();
  const payload = await resolveArticleWebhookVariantStocks({
    payload: payloadInput,
    spreadconnectService,
    logger,
  });
  const sizeChartsByProductTypeId = await resolveArticleSizeCharts({
    payload,
    spreadconnectService,
    logger,
  });
  const externalId = buildSpreadconnectProductExternalId(payload.data.article.id);
  const products = await productModuleService.listProducts(
    { external_id: externalId },
    { relations: ["variants", "images"] },
  );
  if (products.length > 1) {
    throw new MedusaError(
      MedusaError.Types.INVALID_DATA,
      `Multiple products use ${externalId}. Remove the duplicate before retrying.`,
    );
  }
  const existingProduct = products[0];
  const globalOptions = await resolveGlobalProductOptions({
    options: mapArticleWebhookToProductOptions(payload),
    productModuleService,
    logger,
  });
  const commonInput = {
    payload,
    currencyCode: spreadconnectService.getDefaultCurrencyCode(),
    sizeChartsByProductTypeId,
  };
  let productId: string;
  if (existingProduct) {
    await ensureProductGlobalOptionValueLinks({
      productId: existingProduct.id,
      options: globalOptions,
      productModuleService,
    });
    const mapped = mapArticleWebhookToUpdateProductInput({ ...commonInput, existingProduct });
    mapped.option_ids = toProductOptionIds(globalOptions);
    await updateProductsWorkflow(container).run({ input: { products: [mapped] } });
    productId = existingProduct.id;
  } else {
    const mapped = mapArticleWebhookToCreateProductInput({
      ...commonInput,
      shippingProfileId: spreadconnectService.getShippingProfileId(),
    });
    mapped.options = toCreateProductOptionLinks(globalOptions);
    const { result } = await createProductsWorkflow(container).run({
      input: { products: [mapped] },
    });
    productId = result[0].id;
  }
  await syncProductGlobalOptionValueLinks({
    productId,
    options: globalOptions,
    productModuleService,
  });
  await syncSpreadconnectProductPresentation({ payload, productId }, productModuleService, logger);
  await syncSpreadconnectVariantInventory(
    { payload, productId, defaultStockLocationId },
    container,
  );
  return { status: existingProduct ? "updated" : "created", productId, externalId };
}

const syncArticleStep = createStep(
  "sync-spreadconnect-article",
  async (input: { payload: unknown }, { container }) =>
    new StepResponse(await syncArticle(input.payload, container)),
);

export const syncArticleWorkflow = createWorkflow(
  "sync-spreadconnect-article",
  function (input: { payload: unknown }) {
    return new WorkflowResponse(syncArticleStep(input));
  },
);
