import { ModuleProvider, Modules } from "@medusajs/framework/utils";

import SpreadconnectFulfillmentProviderService from "./service.js";

export default ModuleProvider(Modules.FULFILLMENT, {
  services: [SpreadconnectFulfillmentProviderService],
});
