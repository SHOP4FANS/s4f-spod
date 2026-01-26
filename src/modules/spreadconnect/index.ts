import { Module } from "@medusajs/framework/utils";
import SpreadconnectService from "./service.js";

export const SPREADCONNECT_MODULE = "spreadconnect";

export default Module(SPREADCONNECT_MODULE, {
  service: SpreadconnectService,
});
