import { Module } from "@medusajs/framework/utils";

import SpreadconnectOrderSyncModuleService from "./service.js";

export const SPREADCONNECT_ORDER_SYNC_MODULE = "spreadconnectOrderSync";

export default Module(SPREADCONNECT_ORDER_SYNC_MODULE, {
  service: SpreadconnectOrderSyncModuleService,
});
