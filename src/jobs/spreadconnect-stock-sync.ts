import type { MedusaContainer } from "@medusajs/framework/types";
import { syncSpreadconnectStock } from "../workflows/spreadconnect/sync-stock.js";

export default async function spreadconnectStockSyncJob(container: MedusaContainer) {
  const logger = container.resolve("logger");
  logger.info("Spreadconnect daily stock sync started.");
  try {
    const result = await syncSpreadconnectStock(container);
    logger.info(`Spreadconnect daily stock sync completed: ${JSON.stringify(result)}`);
  } catch (error) {
    logger.error("Spreadconnect daily stock sync failed. Earlier batches may have completed.");
    throw error;
  }
}

export const config = {
  name: "spreadconnect-stock-sync",
  schedule: "0 3 * * *",
};
