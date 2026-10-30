import type { Logger } from "@medusajs/framework/types";

import SpreadconnectService from "../../modules/spreadconnect/service";
import type { ArticleWebhookPayload, WebhookArticleVariant } from "../../types/webhook";

const toFiniteStock = (stock: WebhookArticleVariant["stock"]) => {
  if (typeof stock === "number" && Number.isSafeInteger(stock) && stock >= 0) {
    return stock;
  }

  if (typeof stock === "string" && stock.trim()) {
    const parsedStock = Number(stock);

    if (Number.isSafeInteger(parsedStock) && parsedStock >= 0) {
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

export const resolveArticleWebhookVariantStocks = async <TPayload extends ArticleWebhookPayload>({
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
    (payload.data.article.variants as WebhookArticleVariant[]).map(async (variant, index) => {
      const stock = toFiniteStock(variant.stock);

      if (stock !== undefined) {
        return {
          ...variant,
          stock,
        };
      }

      const sku = buildWebhookVariantSku(variant, articleId, index);
      const resolvedStock = await spreadconnectService.getStockBySku(sku);

      if (
        resolvedStock === undefined ||
        !Number.isSafeInteger(resolvedStock) ||
        resolvedStock < 0
      ) {
        throw new Error(`Unable to resolve Spreadconnect stock for variant SKU ${sku}.`);
      }

      return {
        ...variant,
        stock: resolvedStock,
      };
    }),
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
