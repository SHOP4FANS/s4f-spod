import type { ProductTypes } from "@medusajs/framework/types";

const SPREADCONNECT_EXTERNAL_ID_PREFIX = "spreadconnect:article:";

type SpreadconnectProduct = Pick<
  ProductTypes.ProductDTO,
  "external_id" | "metadata"
>;

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null;

const toFiniteNumber = (value: unknown): number | undefined => {
  if (typeof value !== "string" && typeof value !== "number") {
    return undefined;
  }

  const parsedValue = Number(value);

  return Number.isFinite(parsedValue) ? parsedValue : undefined;
};

const getSpreadconnectMetadata = (
  product: SpreadconnectProduct,
): Record<string, unknown> | undefined => {
  const metadata = product.metadata;

  if (!isObject(metadata) || !isObject(metadata.spreadconnect)) {
    return undefined;
  }

  return metadata.spreadconnect;
};

const getSpreadconnectArticleIdFromExternalId = (
  externalId?: string | null,
): number | undefined => {
  if (!externalId?.startsWith(SPREADCONNECT_EXTERNAL_ID_PREFIX)) {
    return undefined;
  }

  return toFiniteNumber(
    externalId.slice(SPREADCONNECT_EXTERNAL_ID_PREFIX.length),
  );
};

export const getSpreadconnectArticleIdFromProduct = (
  product: SpreadconnectProduct,
): number | undefined => {
  const metadataArticleId = toFiniteNumber(
    getSpreadconnectMetadata(product)?.article_id,
  );

  return (
    metadataArticleId ||
    getSpreadconnectArticleIdFromExternalId(product.external_id)
  );
};
