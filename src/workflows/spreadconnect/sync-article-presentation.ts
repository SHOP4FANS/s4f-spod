import type {
  IProductModuleService,
  Logger,
  ProductTypes,
} from "@medusajs/framework/types";

import {
  OPTION_TITLES,
  mapArticleWebhookToColorOptionValueMetadata,
  mapArticleWebhookToVariantImageUrlsBySku,
} from "../../modules/spreadconnect/mappers/article-added-to-medusa-product.js";
import type { ArticleWebhookPayload } from "../../modules/spreadconnect/types/webhook.js";

type SyncSpreadconnectProductPresentationInput = {
  payload: ArticleWebhookPayload;
  productId: string;
};

const normalizeSku = (sku?: string | null): string =>
  sku?.trim().toLowerCase() || "";

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const mergeSharedOptionValueMetadata = (
  existingMetadata: unknown,
  patchMetadata: Record<string, unknown>,
  logger: Logger,
  optionValue: ProductTypes.ProductOptionValueDTO,
): { metadata: Record<string, unknown>; changed: boolean } => {
  const existing = isObject(existingMetadata) ? existingMetadata : {};
  const existingSpreadconnect = isObject(existing.spreadconnect)
    ? existing.spreadconnect
    : {};
  const patchSpreadconnect = isObject(patchMetadata.spreadconnect)
    ? patchMetadata.spreadconnect
    : {};
  const nextSpreadconnect = { ...existingSpreadconnect };
  let changed = false;

  for (const [key, value] of Object.entries(patchSpreadconnect)) {
    const existingValue = nextSpreadconnect[key];

    if (existingValue === undefined || existingValue === null) {
      nextSpreadconnect[key] = value;
      changed = true;
      continue;
    }

    if (existingValue !== value) {
      logger.warn(
        `Skipping conflicting Spreadconnect metadata for shared color option value ${optionValue.id} (${optionValue.value}): ${key}.`,
      );
    }
  }

  return {
    metadata: {
      ...existing,
      ...patchMetadata,
      spreadconnect: nextSpreadconnect,
    },
    changed,
  };
};

const syncVariantImages = async (
  payload: ArticleWebhookPayload,
  product: ProductTypes.ProductDTO,
  productModuleService: IProductModuleService,
) => {
  const imageIdByUrl = new Map(
    (product.images ?? []).map((image) => [image.url, image.id]),
  );
  const imageUrlsBySku = mapArticleWebhookToVariantImageUrlsBySku(payload);

  for (const variant of product.variants ?? []) {
    const desiredImageUrls = imageUrlsBySku[normalizeSku(variant.sku)] ?? [];
    const desiredImageIds = desiredImageUrls
      .map((url) => imageIdByUrl.get(url))
      .filter((imageId): imageId is string => Boolean(imageId));
    const currentImageIds = new Set(
      (variant.images ?? []).map((image) => image.id),
    );
    const desiredImageIdSet = new Set(desiredImageIds);

    const imagesToAdd = desiredImageIds
      .filter((imageId) => !currentImageIds.has(imageId))
      .map((imageId) => ({
        image_id: imageId,
        variant_id: variant.id,
      }));
    const imagesToRemove = [...currentImageIds]
      .filter((imageId) => !desiredImageIdSet.has(imageId))
      .map((imageId) => ({
        image_id: imageId,
        variant_id: variant.id,
      }));

    if (imagesToRemove.length) {
      await productModuleService.removeImageFromVariant(imagesToRemove);
    }

    if (imagesToAdd.length) {
      await productModuleService.addImageToVariant(imagesToAdd);
    }

    const nextThumbnail = desiredImageUrls[0] ?? null;

    if ((variant.thumbnail ?? null) !== nextThumbnail) {
      await productModuleService.updateProductVariants(variant.id, {
        thumbnail: nextThumbnail,
      });
    }
  }
};

const syncColorOptionValueMetadata = async (
  payload: ArticleWebhookPayload,
  product: ProductTypes.ProductDTO,
  productModuleService: IProductModuleService,
  logger: Logger,
) => {
  const colorMetadataByValue =
    mapArticleWebhookToColorOptionValueMetadata(payload);
  const colorOption = (product.options ?? []).find(
    (option) => option.title === OPTION_TITLES.color,
  );

  if (!colorOption?.values?.length) {
    return;
  }

  for (const optionValue of colorOption.values) {
    const metadataPatch = colorMetadataByValue[optionValue.value];

    if (!metadataPatch) {
      continue;
    }

    const { metadata, changed } = mergeSharedOptionValueMetadata(
      optionValue.metadata,
      metadataPatch,
      logger,
      optionValue,
    );

    if (changed) {
      await productModuleService.updateProductOptionValues(optionValue.id, {
        metadata,
      });
    }
  }
};

export const syncSpreadconnectProductPresentation = async (
  input: SyncSpreadconnectProductPresentationInput,
  productModuleService: IProductModuleService,
  logger: Logger,
) => {
  const [product] = await productModuleService.listProducts(
    {
      id: input.productId,
    },
    {
      relations: [
        "images",
        "variants",
        "variants.images",
        "options",
        "options.values",
      ],
      take: 1,
    },
  );

  if (!product) {
    logger.warn(
      `Unable to sync Spreadconnect presentation data for missing product ${input.productId}.`,
    );
    return;
  }

  await syncVariantImages(input.payload, product, productModuleService);
  await syncColorOptionValueMetadata(
    input.payload,
    product,
    productModuleService,
    logger,
  );
};
