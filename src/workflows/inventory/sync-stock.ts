import type { MedusaContainer, Query } from "@medusajs/framework/types";
import { ContainerRegistrationKeys } from "@medusajs/framework/utils";
import { updateInventoryLevelsWorkflow } from "@medusajs/medusa/core-flows";
import { SPREADCONNECT_MODULE } from "../../modules/spreadconnect/index";
import type SpreadconnectService from "../../modules/spreadconnect/service";

import { prepareStockUpdates, type StockVariant } from "../../mappers/stock";
export { prepareStockUpdates } from "../../mappers/stock";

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
