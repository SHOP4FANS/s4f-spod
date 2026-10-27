import { createLinksWorkflow } from "@medusajs/medusa/core-flows";
import type {
  IInventoryService,
  IStockLocationService,
  Logger,
  Query,
} from "@medusajs/framework/types";
import { ContainerRegistrationKeys, Modules } from "@medusajs/framework/utils";

import type {
  ArticleWebhookPayload,
  WebhookArticleVariant,
} from "../../modules/spreadconnect/types/webhook.js";

type SyncSpreadconnectVariantInventoryInput = {
  payload: ArticleWebhookPayload;
  productId: string;
  defaultStockLocationId: string;
};

type ProductVariantInventoryRecord = {
  id: string;
  sku?: string | null;
  title?: string | null;
  manage_inventory?: boolean;
  inventory_items?: {
    inventory_item_id?: string;
    required_quantity?: number;
    inventory?: {
      id?: string;
      sku?: string | null;
      location_levels?: {
        id?: string;
        location_id?: string;
        stocked_quantity?: number;
      }[];
    };
  }[];
};

const normalizeSku = (sku?: string | null): string =>
  sku?.trim().toLowerCase() || "";

const buildWebhookVariantSku = (
  variant: WebhookArticleVariant,
  articleId: number,
  index: number,
): string => variant.sku?.trim() || `SC-${articleId}-${variant.id ?? index}`;

const hasManagedStock = (variant: WebhookArticleVariant): boolean =>
  typeof variant.stock === "number" && Number.isFinite(variant.stock);

const toStockValue = (variant: WebhookArticleVariant): number | undefined =>
  hasManagedStock(variant) ? (variant.stock as number) : undefined;

export const syncSpreadconnectVariantInventory = async (
  input: SyncSpreadconnectVariantInventoryInput,
  container: Record<string, unknown>,
): Promise<void> => {
  const logger = (container as any).resolve("logger") as Logger;
  const query = (container as any).resolve(
    ContainerRegistrationKeys.QUERY,
  ) as Query;
  const inventoryService = (container as any).resolve(
    Modules.INVENTORY,
  ) as IInventoryService;
  const stockLocationService = (container as any).resolve(
    Modules.STOCK_LOCATION,
  ) as IStockLocationService;

  const stockLocations = await stockLocationService.listStockLocations({
    id: [input.defaultStockLocationId],
  });

  if (!stockLocations.length) {
    throw new Error(
      `Spreadconnect default stock location ${input.defaultStockLocationId} was not found.`,
    );
  }

  const { data: variants } = await query.graph({
    entity: "product_variant",
    fields: [
      "id",
      "sku",
      "title",
      "manage_inventory",
      "inventory_items.inventory_item_id",
      "inventory_items.required_quantity",
      "inventory_items.inventory.id",
      "inventory_items.inventory.sku",
      "inventory_items.inventory.location_levels.id",
      "inventory_items.inventory.location_levels.location_id",
      "inventory_items.inventory.location_levels.stocked_quantity",
    ],
    filters: {
      product_id: input.productId,
    },
  });

  const productVariantBySku = new Map(
    (variants as ProductVariantInventoryRecord[])
      .filter((variant) => variant.id)
      .map((variant) => [normalizeSku(variant.sku), variant]),
  );

  for (const [index, variant] of (
    input.payload.data.article.variants as WebhookArticleVariant[]
  ).entries()) {
    const stock = toStockValue(variant);

    if (stock === undefined) {
      continue;
    }

    const sku = buildWebhookVariantSku(
      variant,
      input.payload.data.article.id,
      index,
    );
    const productVariant = productVariantBySku.get(normalizeSku(sku));

    if (!productVariant) {
      logger.warn(
        `Unable to sync inventory for Spreadconnect variant SKU ${sku}: matching Medusa variant not found on product ${input.productId}.`,
      );
      continue;
    }

    let inventoryItemId =
      productVariant.inventory_items?.[0]?.inventory_item_id ||
      productVariant.inventory_items?.[0]?.inventory?.id;

    if (!inventoryItemId) {
      const createdInventoryItem = await inventoryService.createInventoryItems({
        sku: productVariant.sku || sku,
        title: productVariant.title || sku,
        description: productVariant.title || sku,
        requires_shipping: true,
      });

      inventoryItemId = createdInventoryItem.id;

      await createLinksWorkflow(container as any).run({
        input: [
          {
            [Modules.PRODUCT]: {
              variant_id: productVariant.id,
            },
            [Modules.INVENTORY]: {
              inventory_item_id: inventoryItemId,
            },
            data: {
              required_quantity: 1,
            },
          },
        ],
      });
    }

    const existingLevel = productVariant.inventory_items
      ?.flatMap(
        (inventoryItem) => inventoryItem.inventory?.location_levels || [],
      )
      .find((level) => level.location_id === input.defaultStockLocationId);

    if (existingLevel) {
      await inventoryService.updateInventoryLevels({
        inventory_item_id: inventoryItemId,
        location_id: input.defaultStockLocationId,
        stocked_quantity: stock,
      });
    } else {
      await inventoryService.createInventoryLevels({
        inventory_item_id: inventoryItemId,
        location_id: input.defaultStockLocationId,
        stocked_quantity: stock,
      });
    }
  }
};
