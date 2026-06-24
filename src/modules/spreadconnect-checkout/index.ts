import { Module } from "@medusajs/framework/utils";

import SpreadconnectCheckoutService from "./service.js";

export const SPREADCONNECT_CHECKOUT_MODULE = "spreadconnectCheckout";

export default Module(SPREADCONNECT_CHECKOUT_MODULE, {
  service: SpreadconnectCheckoutService,
});
