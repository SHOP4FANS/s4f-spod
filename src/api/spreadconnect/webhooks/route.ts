import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http";
import type { Logger } from "@medusajs/framework/types";

import { SPREADCONNECT_MODULE } from "../../../modules/spreadconnect/index.js";
import SpreadconnectService from "../../../modules/spreadconnect/service.js";
import {
  isArticleAddedWebhookPayload,
  isArticleRemovedWebhookPayload,
  isArticleUpdatedWebhookPayload,
  isSpreadconnectWebhookEnvelope,
} from "../../../modules/spreadconnect/types/webhook.js";
import { receiveSpreadconnectOrderWebhookWorkflow } from "../../../workflows/spreadconnect/receive-order-webhook.js";
import { processSpreadconnectWebhookReceiptWorkflow } from "../../../workflows/spreadconnect/process-webhook-receipt.js";
import { importArticleAddedWebhookWorkflow } from "../../../workflows/spreadconnect/import-article-added-webhook.js";
import { importArticleRemovedWebhookWorkflow } from "../../../workflows/spreadconnect/import-article-removed-webhook.js";
import { importArticleUpdatedWebhookWorkflow } from "../../../workflows/spreadconnect/import-article-updated-webhook.js";

const ACCEPTED_PAYLOAD = ["accepted"];

export async function POST(req: MedusaRequest, res: MedusaResponse) {
  const logger = req.scope.resolve("logger") as Logger;
  const spreadconnectService = req.scope.resolve(
    SPREADCONNECT_MODULE,
  ) as SpreadconnectService;

  const signature = req.get("x-sprd-signature") ?? undefined;
  const rawBody = req.rawBody ?? "";

  const hasValidSignature = spreadconnectService.verifyWebhookSignature(
    rawBody,
    signature,
  );

  if (!hasValidSignature) {
    return res.status(401).json({ message: "Invalid Signature" });
  }

  if (!isSpreadconnectWebhookEnvelope(req.body)) {
    res.status(202).json(ACCEPTED_PAYLOAD);
    logger.info(
      "Accepted Spreadconnect webhook with unsupported payload shape.",
    );
    return;
  }

  switch (req.body.eventType) {
    case "Article.added": {
      if (!isArticleAddedWebhookPayload(req.body)) {
        res.status(422).json({ message: "Invalid Article.added payload." });
        return;
      }

      const payload = req.body;

      res.status(202).json(ACCEPTED_PAYLOAD);

      void importArticleAddedWebhookWorkflow(req.scope)
        .run({
          input: {
            payload,
          },
        })
        .catch((error) => {
          logger.error(
            "Failed to process Spreadconnect Article.added webhook import.",
            error,
          );
        });
      return;
    }

    case "Article.updated": {
      if (!isArticleUpdatedWebhookPayload(req.body)) {
        res.status(422).json({ message: "Invalid Article.updated payload." });
        return;
      }

      const payload = req.body;

      res.status(202).json(ACCEPTED_PAYLOAD);

      void importArticleUpdatedWebhookWorkflow(req.scope)
        .run({
          input: {
            payload,
          },
        })
        .catch((error) => {
          logger.error(
            "Failed to process Spreadconnect Article.updated webhook import.",
            error,
          );
        });
      return;
    }

    case "Article.removed": {
      if (!isArticleRemovedWebhookPayload(req.body)) {
        res.status(422).json({ message: "Invalid Article.removed payload." });
        return;
      }

      const payload = req.body;

      res.status(202).json(ACCEPTED_PAYLOAD);

      void importArticleRemovedWebhookWorkflow(req.scope)
        .run({
          input: {
            payload,
          },
        })
        .catch((error) => {
          logger.error(
            "Failed to process Spreadconnect Article.removed webhook import.",
            error,
          );
        });
      return;
    }

    case "Order.cancelled":
    case "Order.processed":
    case "Order.needs-action":
    case "Shipment.sent": {
      const { result } = await receiveSpreadconnectOrderWebhookWorkflow(req.scope).run({
        input: { payload: req.body },
      });
      res.status(202).json(ACCEPTED_PAYLOAD);
      void processSpreadconnectWebhookReceiptWorkflow(req.scope)
        .run({ input: { receipt_id: result.receipt_id } })
        .catch(() => {
          logger.warn(JSON.stringify({
            event: "spreadconnect_webhook_processing_deferred",
            receipt_id: result.receipt_id,
          }));
        });
      return;
    }

    default:
      res.status(202).json(ACCEPTED_PAYLOAD);
      logger.info(`Ignoring Spreadconnect webhook event ${req.body.eventType}.`);
      return;
  }
}
