import { model } from "@medusajs/framework/utils";

const WebhookReceipt = model
  .define("spreadconnect_webhook_receipt", {
    id: model.id({ prefix: "scwh" }).primaryKey(),
    event_type: model.text(),
    resource_key: model.text().nullable(),
    payload: model.json(),
    status: model.enum(["pending", "completed", "ignored"]).default("pending"),
    attempts: model.number().default(0),
    next_attempt_at: model.dateTime(),
    last_error: model.text().nullable(),
  })
  .indexes([{ on: ["status", "next_attempt_at"] }]);

export default WebhookReceipt;
