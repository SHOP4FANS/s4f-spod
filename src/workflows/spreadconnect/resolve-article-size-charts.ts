import type { Logger } from "@medusajs/framework/types";

import {
  getSpreadconnectProductTypeIdsFromPayload,
  type SpreadconnectSizeChartsByProductTypeId,
} from "../../modules/spreadconnect/mappers/article-added-to-medusa-product.js";
import SpreadconnectService from "../../modules/spreadconnect/service.js";
import type { ArticleWebhookPayload } from "../../modules/spreadconnect/types/webhook.js";

export const resolveArticleSizeCharts = async ({
  payload,
  spreadconnectService,
  logger,
}: {
  payload: ArticleWebhookPayload;
  spreadconnectService: SpreadconnectService;
  logger: Logger;
}): Promise<SpreadconnectSizeChartsByProductTypeId> => {
  const sizeChartsByProductTypeId: SpreadconnectSizeChartsByProductTypeId = {};

  for (const productTypeId of getSpreadconnectProductTypeIdsFromPayload(payload)) {
    const sizeChart =
      await spreadconnectService.getProductTypeSizeChart(productTypeId);

    if (!sizeChart) {
      logger.warn(
        `Spreadconnect size chart for product type ${productTypeId} was not available during product import.`,
      );
    }

    sizeChartsByProductTypeId[productTypeId] = sizeChart;
  }

  return sizeChartsByProductTypeId;
};
