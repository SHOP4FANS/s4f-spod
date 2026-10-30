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
