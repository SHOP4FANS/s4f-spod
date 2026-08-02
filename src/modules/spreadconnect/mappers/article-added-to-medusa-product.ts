import type {
  ProductStatus,
  ProductTypes,
  CreateProductWorkflowInputDTO,
  CreateProductVariantWorkflowInputDTO,
  UpdateProductWorkflowInputDTO,
  UpdateProductVariantWorkflowInputDTO,
} from "@medusajs/framework/types";
import type {
  ArticleWebhookPayload,
  WebhookArticleVariant,
} from "../types/webhook.js";
import type { SizeChart } from "spreadconnect-js-sdk" with { "resolution-mode": "import" };

type ExistingProductForUpdate = Pick<
  ProductTypes.ProductDTO,
  "id" | "variants" | "images" | "handle"
>;

type MappedVariant = {
  title: string;
  sku: string;
  options: Record<string, string>;
  metadata: Record<string, unknown>;
  prices: CreateProductVariantWorkflowInputDTO["prices"];
  manage_inventory: boolean;
  allow_backorder: boolean;
  thumbnail?: string;
  imageUrls: string[];
};

type MappedProductDetails = {
  title: string;
  description: string;
  status: ProductStatus;
  external_id: string;
  thumbnail?: string;
  metadata: Record<string, unknown>;
};

export type SpreadconnectSizeChartsByProductTypeId = Record<
  string,
  SizeChart | null
>;

const PRODUCT_STATUS: ProductStatus = "draft";

export const OPTION_TITLES = {
  productType: "Product Type",
  color: "Color",
  size: "Size",
} as const;

const toStringValue = (value: string | number | null | undefined): string =>
  value !== undefined && value !== null ? String(value) : "";

const toNonEmptyValue = (value: string, fallback: string): string => {
  const trimmedValue = value.trim();
  return trimmedValue || fallback;
};

const normalizeSku = (sku?: string | null): string =>
  sku?.trim().toLowerCase() || "";

const slugifyValue = (value: string): string =>
  value
    .normalize("NFKD")
    .replace(/[^\w\s-]/g, "")
    .trim()
    .toLowerCase()
    .replace(/[\s_-]+/g, "-")
    .replace(/^-+|-+$/g, "");

const hasManagedStock = (variant: WebhookArticleVariant): boolean =>
  typeof variant.stock === "number" && Number.isFinite(variant.stock);

const toStockValue = (variant: WebhookArticleVariant): number | null =>
  hasManagedStock(variant) ? variant.stock as number : null;

const buildProductHandle = (
  article: ArticleWebhookPayload["data"]["article"],
): string => {
  const baseHandle = slugifyValue(
    article.title?.trim() || "spreadconnect-article",
  );

  return `${baseHandle || "spreadconnect-article"}-${article.id}`;
};

const buildVariantSku = (
  variant: WebhookArticleVariant,
  articleId: number,
  index: number,
): string => {
  if (variant.sku?.trim()) {
    return variant.sku.trim();
  }

  return `SC-${articleId}-${variant.id ?? index}`;
};

const buildVariantOptionValues = (variant: WebhookArticleVariant) => ({
  [OPTION_TITLES.productType]: toNonEmptyValue(
    toStringValue(variant.productTypeName),
    `Product Type ${toStringValue(variant.productTypeId) || "Unknown"}`,
  ),
  [OPTION_TITLES.color]: toNonEmptyValue(
    toStringValue(variant.appearanceName || variant.appearanceColorValue),
    `Color ${toStringValue(variant.appearanceId) || "Unknown"}`,
  ),
  [OPTION_TITLES.size]: toNonEmptyValue(
    toStringValue(variant.sizeName),
    `Size ${toStringValue(variant.sizeId) || "Unknown"}`,
  ),
});

const getProductTypeIds = (payload: ArticleWebhookPayload): string[] =>
  dedupe(
    payload.data.article.variants.map((variant) =>
      toStringValue(variant.productTypeId),
    ),
  );

const getProductTypeNames = (payload: ArticleWebhookPayload): string[] =>
  dedupe(
    payload.data.article.variants.map((variant) =>
      toStringValue(variant.productTypeName),
    ),
  );

const normalizeHexCode = (value?: string | null): string | null => {
  const trimmedValue = value?.trim();

  if (!trimmedValue) {
    return null;
  }

  if (trimmedValue.startsWith("#")) {
    return trimmedValue;
  }

  if (/^[\da-f]{3}([\da-f]{3})?$/i.test(trimmedValue)) {
    return `#${trimmedValue}`;
  }

  return trimmedValue;
};

const buildVariantTitle = (
  variant: WebhookArticleVariant,
  fallbackSku: string,
): string => {
  const productType = toStringValue(variant.productTypeName).trim();
  const color = toStringValue(variant.appearanceName).trim();
  const size = toStringValue(variant.sizeName).trim();

  const titleParts = [productType, color, size].filter(Boolean);
  return titleParts.length ? titleParts.join(" / ") : fallbackSku;
};

const buildVariantMetadata = (variant: WebhookArticleVariant) => ({
  spreadconnect: {
    variant_id: variant.id,
    product_type_id: variant.productTypeId,
    appearance_id: variant.appearanceId,
    size_id: variant.sizeId,
    image_ids: variant.imageIds ?? [],
    b2b_price: variant.b2bPrice ?? null,
    stock: toStockValue(variant),
  },
});

const dedupe = (values: string[]): string[] =>
  Array.from(new Set(values.map((value) => value.trim()).filter(Boolean)));

const toVariantPrices = (
  variant: WebhookArticleVariant,
  currencyCode: string,
): CreateProductVariantWorkflowInputDTO["prices"] =>
  typeof variant.d2cPrice === "number" && Number.isFinite(variant.d2cPrice)
    ? [
        {
          currency_code: currencyCode,
          amount: variant.d2cPrice,
        },
      ]
    : [];

const buildImageUrlById = (
  payload: ArticleWebhookPayload,
): Map<number, string> =>
  new Map(
    (payload.data.article.images ?? [])
      .filter((image): image is { id: number; imageUrl: string } => {
        return typeof image.id === "number" && Boolean(image.imageUrl?.trim());
      })
      .map((image) => [image.id, image.imageUrl.trim()]),
  );

const resolveVariantThumbnail = (
  variant: WebhookArticleVariant,
  imageUrlById: Map<number, string>,
): string | undefined => {
  const firstImageId = (variant.imageIds ?? []).find(
    (imageId): imageId is number => typeof imageId === "number",
  );

  if (firstImageId === undefined) {
    return undefined;
  }

  return imageUrlById.get(firstImageId);
};

const resolveVariantImageUrls = (
  variant: WebhookArticleVariant,
  imageUrlById: Map<number, string>,
): string[] =>
  dedupe(
    (variant.imageIds ?? [])
      .filter((imageId): imageId is number => typeof imageId === "number")
      .map((imageId) => imageUrlById.get(imageId) ?? ""),
  );

const mapCommonVariants = (
  payload: ArticleWebhookPayload,
  currencyCode: string,
): MappedVariant[] => {
  const imageUrlById = buildImageUrlById(payload);

  return payload.data.article.variants.map((variant, index) => {
    const sku = buildVariantSku(variant, payload.data.article.id, index);
    const options = buildVariantOptionValues(variant);

    return {
      title: buildVariantTitle(variant, sku),
      sku,
      options,
      metadata: buildVariantMetadata(variant),
      prices: toVariantPrices(variant, currencyCode),
      manage_inventory: hasManagedStock(variant),
      allow_backorder: !hasManagedStock(variant),
      thumbnail: resolveVariantThumbnail(variant, imageUrlById),
      imageUrls: resolveVariantImageUrls(variant, imageUrlById),
    };
  });
};

const mapProductImages = (payload: ArticleWebhookPayload) => {
  const imageUrls = dedupe(
    (payload.data.article.images ?? [])
      .map((image) => image.imageUrl?.trim() ?? "")
      .filter(Boolean),
  );

  return imageUrls.map((url) => ({ url }));
};

const mapProductOptions = (
  variants: Pick<MappedVariant, "options">[],
): ProductTypes.CreateProductOptionDTO[] => {
  const productTypes = dedupe(
    variants.map(
      (variant) => variant.options?.[OPTION_TITLES.productType] || "",
    ),
  );
  const colors = dedupe(
    variants.map((variant) => variant.options?.[OPTION_TITLES.color] || ""),
  );
  const sizes = dedupe(
    variants.map((variant) => variant.options?.[OPTION_TITLES.size] || ""),
  );

  return [
    {
      title: OPTION_TITLES.productType,
      values: productTypes.length ? productTypes : ["Unknown Product Type"],
    },
    {
      title: OPTION_TITLES.color,
      values: colors.length ? colors : ["Unknown Color"],
    },
    {
      title: OPTION_TITLES.size,
      values: sizes.length ? sizes : ["Unknown Size"],
    },
  ];
};

export const mapArticleWebhookToProductOptions = (
  payload: ArticleWebhookPayload,
): ProductTypes.CreateProductOptionDTO[] => {
  const variants = payload.data.article.variants.map((variant) => ({
    options: buildVariantOptionValues(variant),
  }));

  return mapProductOptions(variants);
};

const mapProductDetails = (
  payload: ArticleWebhookPayload,
  sizeChartsByProductTypeId: SpreadconnectSizeChartsByProductTypeId = {},
): MappedProductDetails => {
  const { article, pointOfSaleId } = payload.data;
  const images = mapProductImages(payload);
  const productTypeIds = getProductTypeIds(payload);
  const primaryProductTypeId = productTypeIds[0] ?? null;

  return {
    title: article.title || `Spreadconnect Article ${article.id}`,
    description: article.description ?? "",
    status: PRODUCT_STATUS,
    external_id: buildSpreadconnectProductExternalId(article.id),
    thumbnail: images[0]?.url,
    metadata: {
      spreadconnect: {
        article_id: article.id,
        point_of_sale_id: String(pointOfSaleId),
        product_type_ids: productTypeIds,
        product_type_names: getProductTypeNames(payload),
        size_chart: primaryProductTypeId
          ? sizeChartsByProductTypeId[primaryProductTypeId] ?? null
          : null,
        size_charts_by_product_type_id: sizeChartsByProductTypeId,
      },
    },
  };
};

export const buildSpreadconnectProductExternalId = (
  articleId: number,
): string => `spreadconnect:article:${articleId}`;

export const mapArticleWebhookToCreateProductInput = ({
  payload,
  currencyCode,
  shippingProfileId,
  sizeChartsByProductTypeId,
}: {
  payload: ArticleWebhookPayload;
  currencyCode: string;
  shippingProfileId?: string;
  sizeChartsByProductTypeId?: SpreadconnectSizeChartsByProductTypeId;
}): CreateProductWorkflowInputDTO => {
  const { article } = payload.data;
  const mappedVariants = mapCommonVariants(payload, currencyCode);
  const images = mapProductImages(payload);
  const variants: CreateProductVariantWorkflowInputDTO[] = mappedVariants.map(
    (variant) => ({
      title: variant.title,
      sku: variant.sku,
      options: variant.options,
      metadata: variant.metadata,
      prices: variant.prices,
      manage_inventory: variant.manage_inventory,
      allow_backorder: variant.allow_backorder,
    }),
  );

  return {
    ...mapProductDetails(payload, sizeChartsByProductTypeId),
    handle: buildProductHandle(article),
    ...(shippingProfileId ? { shipping_profile_id: shippingProfileId } : {}),
    images,
    options: mapProductOptions(mappedVariants),
    variants,
  };
};

export const mapArticleWebhookToUpdateProductInput = ({
  payload,
  existingProduct,
  currencyCode,
  sizeChartsByProductTypeId,
}: {
  payload: ArticleWebhookPayload;
  existingProduct: ExistingProductForUpdate;
  currencyCode: string;
  sizeChartsByProductTypeId?: SpreadconnectSizeChartsByProductTypeId;
}): UpdateProductWorkflowInputDTO & { id: string } => {
  const { article } = payload.data;
  const mappedVariants = mapCommonVariants(payload, currencyCode);

  const existingVariantBySku = new Map(
    (existingProduct.variants ?? [])
      .filter((variant) => variant.sku)
      .map((variant) => [normalizeSku(variant.sku), variant.id]),
  );

  const existingImageIdByUrl = new Map(
    (existingProduct.images ?? []).map((image) => [image.url, image.id]),
  );

  const images = mapProductImages(payload).map((image) => ({
    id: existingImageIdByUrl.get(image.url),
    url: image.url,
  }));

  const variants: UpdateProductVariantWorkflowInputDTO[] = mappedVariants.map(
    (variant) => {
      const existingVariantId = existingVariantBySku.get(
        normalizeSku(variant.sku),
      );

      return {
        ...(existingVariantId ? { id: existingVariantId } : {}),
        title: variant.title,
        sku: variant.sku,
        options: variant.options,
        thumbnail: variant.thumbnail,
        allow_backorder: variant.allow_backorder,
        manage_inventory: variant.manage_inventory,
        metadata: variant.metadata,
        prices: variant.prices,
      };
    },
  );

  return {
    id: existingProduct.id,
    ...mapProductDetails(payload, sizeChartsByProductTypeId),
    ...(!existingProduct.handle ? { handle: buildProductHandle(article) } : {}),
    images,
    variants,
  };
};

export const mapArticleWebhookToUpdateProductDetailsInput = mapProductDetails;

export const mapArticleWebhookToVariantImageUrlsBySku = (
  payload: ArticleWebhookPayload,
): Record<string, string[]> => {
  const imageUrlById = buildImageUrlById(payload);

  return Object.fromEntries(
    payload.data.article.variants.map((variant, index) => [
      normalizeSku(buildVariantSku(variant, payload.data.article.id, index)),
      resolveVariantImageUrls(variant, imageUrlById),
    ]),
  );
};

export const mapArticleWebhookToColorOptionValueMetadata = (
  payload: ArticleWebhookPayload,
): Record<string, Record<string, unknown>> => {
  const metadataByColorValue = new Map<string, Record<string, unknown>>();

  for (const variant of payload.data.article.variants) {
    const colorValue = buildVariantOptionValues(variant)[OPTION_TITLES.color];

    if (metadataByColorValue.has(colorValue)) {
      continue;
    }

    metadataByColorValue.set(colorValue, {
      spreadconnect: {
        appearance_id: variant.appearanceId ?? null,
        hex_code: normalizeHexCode(variant.appearanceColorValue),
      },
    });
  }

  return Object.fromEntries(metadataByColorValue);
};

export const getSpreadconnectProductTypeIdsFromPayload = getProductTypeIds;

export const mapArticleAddedToCreateProductInput =
  mapArticleWebhookToCreateProductInput;

export const mapArticleAddedToUpdateProductInput =
  mapArticleWebhookToUpdateProductInput;
