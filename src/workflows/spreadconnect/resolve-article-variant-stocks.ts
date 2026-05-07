import type { Logger } from "@medusajs/framework/types";

import SpreadconnectService from "../../modules/spreadconnect/service.js";
import type {
  ArticleWebhookPayload,
  WebhookArticleVariant,
} from "../../modules/spreadconnect/types/webhook.js";

const toFiniteStock = (stock: WebhookArticleVariant["stock"]) => {
  if (typeof stock === "number" && Number.isFinite(stock)) {
    return stock;
  }

  if (typeof stock === "string") {
    const parsedStock = Number(stock);

    if (Number.isFinite(parsedStock)) {
      return parsedStock;
    }
  }

  return undefined;
};

const buildWebhookVariantSku = (
  variant: WebhookArticleVariant,
  articleId: number,
  index: number,
): string => variant.sku?.trim() || `SC-${articleId}-${variant.id ?? index}`;

export const resolveArticleWebhookVariantStocks = async <
  TPayload extends ArticleWebhookPayload,
>({
  payload,
  spreadconnectService,
  logger,
}: {
  payload: TPayload;
  spreadconnectService: SpreadconnectService;
  logger: Logger;
}): Promise<TPayload> => {
  const articleId = payload.data.article.id;
  const variants = await Promise.all(
    (payload.data.article.variants as WebhookArticleVariant[]).map(
      async (variant, index) => {
        const stock = toFiniteStock(variant.stock);

        if (stock !== undefined) {
          return {
            ...variant,
            stock,
          };
        }

        const sku = buildWebhookVariantSku(variant, articleId, index);
        const resolvedStock = await spreadconnectService.getStockBySku(sku);

        if (resolvedStock === undefined) {
          logger.warn(
            `Unable to resolve Spreadconnect stock for variant SKU ${sku}.`,
          );
          return variant;
        }

        return {
          ...variant,
          stock: resolvedStock,
        };
      },
    ),
  );

  return {
    ...payload,
    data: {
      ...payload.data,
      article: {
        ...payload.data.article,
        variants,
      },
    },
  };
};
