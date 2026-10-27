import type { MedusaContainer, Query } from "@medusajs/framework/types";
import { ContainerRegistrationKeys } from "@medusajs/framework/utils";
import { updateInventoryLevelsWorkflow } from "@medusajs/medusa/core-flows";
import { SPREADCONNECT_MODULE } from "../../modules/spreadconnect/index.js";
import type SpreadconnectService from "../../modules/spreadconnect/service.js";

export type StockVariant = {
  id: string;
  sku?: string | null;
  manage_inventory?: boolean;
  inventory_items?: {
    inventory_item_id?: string;
    required_quantity?: number;
    inventory?: {
      location_levels?: {
        location_id: string;
        stocked_quantity: number | string;
      }[];
    };
  }[];
};

export function prepareStockUpdates(
  variants: StockVariant[],
  stocks: Record<string, number>,
  locationId: string,
) {
  const updates = new Map<
    string,
    {
      inventory_item_id: string;
      location_id: string;
      stocked_quantity: number;
    }
  >();
  let skipped = 0;
  let unchanged = 0;
  for (const variant of variants) {
    const stock =
      variant.sku && Object.prototype.hasOwnProperty.call(stocks, variant.sku)
        ? stocks[variant.sku]
        : undefined;
    const links = variant.inventory_items ?? [];
    const item = links[0];
    const level = item?.inventory?.location_levels?.find(
      (entry) => entry.location_id === locationId,
    );
    // Imports create one inventory item per variant with a required quantity of one.
    if (
      !variant.manage_inventory ||
      !Number.isSafeInteger(stock) ||
      stock! < 0 ||
      links.length !== 1 ||
      item.required_quantity !== 1 ||
      !item.inventory_item_id ||
      !level
    ) {
      skipped++;
      continue;
    }
    if (Number(level.stocked_quantity) === stock) {
      unchanged++;
      continue;
    }
    const previous = updates.get(item.inventory_item_id);
    if (previous && previous.stocked_quantity !== stock) {
      throw new Error("Spreadconnect variants have conflicting stock for one inventory item.");
    }
    updates.set(item.inventory_item_id, {
      inventory_item_id: item.inventory_item_id,
      location_id: locationId,
      stocked_quantity: stock!,
    });
  }
  return { updates: [...updates.values()], skipped, unchanged };
}

// Each batch commits through the core workflow. Later failures preserve earlier batches.
export async function syncSpreadconnectStock(container: MedusaContainer) {
  const service = container.resolve<SpreadconnectService>(SPREADCONNECT_MODULE);
  const query = container.resolve<Query>(ContainerRegistrationKeys.QUERY);
  const logger = container.resolve(ContainerRegistrationKeys.LOGGER);
  const locationId = service.getDefaultStockLocationId();
  const totals = { pages: 0, updated: 0, unchanged: 0, skipped: 0 };
  let offset = 0;

  while (true) {
    const page = await service.listStocks({ limit: 100, offset });
    const stocks = page.items!;
    const skus = Object.keys(stocks);
    totals.pages++;
    if (!skus.length) break;

    // Product and variant belong to the same module, so this filter needs no index.
    for (let skip = 0; ; skip += 100) {
      const { data } = await query.graph({
        entity: "product_variant",
        fields: [
          "id",
          "sku",
          "manage_inventory",
          "inventory_items.inventory_item_id",
          "inventory_items.required_quantity",
          "inventory_items.inventory.location_levels.location_id",
          "inventory_items.inventory.location_levels.stocked_quantity",
        ],
        filters: {
          sku: skus,
          product: { external_id: { $like: "spreadconnect:article:%" } },
        },
        pagination: { take: 100, skip, order: { id: "ASC" } },
      });
      const batch = prepareStockUpdates(data as StockVariant[], stocks, locationId);
      if (batch.updates.length) {
        await updateInventoryLevelsWorkflow(container).run({
          input: { updates: batch.updates },
        });
      }
      totals.updated += batch.updates.length;
      totals.unchanged += batch.unchanged;
      totals.skipped += batch.skipped;
      if (data.length < 100) break;
    }
    // Use the server's page size. A short page ends the scan, regardless of count semantics.
    if (skus.length < page.limit) break;
    offset += page.limit;
  }
  if (totals.skipped) {
    logger.warn(
      `Spreadconnect stock sync skipped ${totals.skipped} variants with invalid stock or unsupported inventory setup.`,
    );
  }
  return totals;
}
