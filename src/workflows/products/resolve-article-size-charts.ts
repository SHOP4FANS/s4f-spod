import type { Logger } from "@medusajs/framework/types";

import {
  getSpreadconnectProductTypeIdsFromPayload,
  type SpreadconnectSizeChartsByProductTypeId,
} from "../../mappers/product";
import SpreadconnectService from "../../modules/spreadconnect/service";
import type { ArticleWebhookPayload } from "../../types/webhook";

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
    const sizeChart = await spreadconnectService.getProductTypeSizeChart(productTypeId);

    if (!sizeChart) {
      logger.warn(
        `Spreadconnect size chart for product type ${productTypeId} was not available during product import.`,
      );
    }

    sizeChartsByProductTypeId[productTypeId] = sizeChart;
  }

  return sizeChartsByProductTypeId;
};
