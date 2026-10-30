import type {
  Article,
  ArticleVariant,
  EventType,
  Order,
  Shipment,
} from "spreadconnect-js-sdk" with { "resolution-mode": "import" };

type UnknownRecord = Record<string, unknown>;
export type ArticleWebhookEventType = Extract<
  EventType,
  "Article.added" | "Article.updated" | "Article.removed"
>;

export type OrderWebhookEventType = Extract<
  EventType,
  "Order.cancelled" | "Order.processed" | "Order.needs-action"
>;

type ArticleUpsertWebhookEventType = Extract<
  ArticleWebhookEventType,
  "Article.added" | "Article.updated"
>;

export type WebhookArticleVariant = ArticleVariant & {
  stock?: number | string;
};

type WebhookArticle = Article & {
  id: number;
  variants: WebhookArticleVariant[];
};

export type SpreadconnectWebhookEnvelope = {
  eventType: EventType | string;
  data?: unknown;
};

export type ArticleWebhookPayload<
  TEventType extends ArticleUpsertWebhookEventType = ArticleUpsertWebhookEventType,
> = {
  eventType: TEventType;
  data: {
    pointOfSaleId: string | number;
    article: WebhookArticle;
  };
};

export type ArticleAddedWebhookPayload = ArticleWebhookPayload<"Article.added">;

export type ArticleUpdatedWebhookPayload = ArticleWebhookPayload<"Article.updated">;

export type ArticleRemovedWebhookPayload = {
  eventType: "Article.removed";
  data: {
    pointOfSaleId: string | number;
    article?: Article & {
      id: number;
    };
    articleId?: string | number;
  };
};

export type OrderWebhookPayload<TEventType extends OrderWebhookEventType = OrderWebhookEventType> =
  {
    eventType: TEventType;
    data: Order & {
      id?: number | string;
      orderId?: number | string;
      order?: Order & {
        id?: number | string;
        orderId?: number | string;
      };
    };
    orderId?: number | string;
    externalOrderReference?: string;
  };

export type OrderCancelledWebhookPayload = OrderWebhookPayload<"Order.cancelled">;

export type OrderProcessedWebhookPayload = OrderWebhookPayload<"Order.processed">;

export type OrderNeedsActionWebhookPayload = OrderWebhookPayload<"Order.needs-action">;

export type ShipmentSentWebhookPayload = {
  eventType: Extract<EventType, "Shipment.sent">;
  data: {
    pointOfSaleId?: string | number;
    shipment: Shipment & { id: number; orderId: number };
  };
};

const isObject = (value: unknown): value is UnknownRecord =>
  typeof value === "object" && value !== null && !Array.isArray(value);

export const isShipmentSentWebhookPayload = (
  payload: unknown,
): payload is ShipmentSentWebhookPayload => {
  if (!isObject(payload) || payload.eventType !== "Shipment.sent" || !isObject(payload.data)) {
    return false;
  }

  const shipment = payload.data.shipment;
  if (!isObject(shipment)) {
    return false;
  }

  const isId = (value: unknown) =>
    typeof value === "number" && Number.isSafeInteger(value) && value > 0;
  const optionalString = (value: unknown) => value === undefined || typeof value === "string";
  const optionalDate = (value: unknown) =>
    value === undefined || (typeof value === "string" && Number.isFinite(Date.parse(value)));

  return (
    isId(shipment.id) &&
    isId(shipment.orderId) &&
    (payload.data.pointOfSaleId === undefined ||
      isNonEmptyStringOrFiniteNumber(payload.data.pointOfSaleId)) &&
    optionalString(shipment.externalOrderReference) &&
    (shipment.orderReference === undefined || isId(shipment.orderReference)) &&
    (shipment.externalOrderItemReferences === undefined ||
      (Array.isArray(shipment.externalOrderItemReferences) &&
        shipment.externalOrderItemReferences.every(
          (value) => typeof value === "string" && value.trim().length > 0,
        ))) &&
    (shipment.orderItemReferences === undefined ||
      (Array.isArray(shipment.orderItemReferences) && shipment.orderItemReferences.every(isId))) &&
    (shipment.tracking === undefined ||
      (Array.isArray(shipment.tracking) &&
        shipment.tracking.every(
          (value) => isObject(value) && optionalString(value.code) && optionalString(value.url),
        ))) &&
    optionalDate(shipment.sentDate) &&
    optionalDate(shipment.closedDate)
  );
};

const isNonEmptyStringOrFiniteNumber = (value: unknown): boolean =>
  (typeof value === "string" && value.trim().length > 0) ||
  (typeof value === "number" && Number.isFinite(value));

const ARTICLE_WEBHOOK_EVENTS = new Set<string>([
  "Article.added",
  "Article.updated",
  "Article.removed",
]);

const ARTICLE_UPSERT_WEBHOOK_EVENTS = new Set<string>(["Article.added", "Article.updated"]);

const ORDER_WEBHOOK_EVENTS = new Set<string>([
  "Order.cancelled",
  "Order.processed",
  "Order.needs-action",
]);

export const isSpreadconnectWebhookEnvelope = (
  payload: unknown,
): payload is SpreadconnectWebhookEnvelope => {
  if (!isObject(payload)) {
    return false;
  }

  return typeof payload.eventType === "string";
};

export const isArticleWebhookEventType = (
  eventType: string,
): eventType is ArticleWebhookEventType => ARTICLE_WEBHOOK_EVENTS.has(eventType);

export const isArticleUpsertWebhookEventType = (
  eventType: string,
): eventType is ArticleUpsertWebhookEventType => ARTICLE_UPSERT_WEBHOOK_EVENTS.has(eventType);

export const isOrderWebhookEventType = (eventType: string): eventType is OrderWebhookEventType =>
  ORDER_WEBHOOK_EVENTS.has(eventType);

export const isArticleWebhookPayload = (payload: unknown): payload is ArticleWebhookPayload => {
  if (!isSpreadconnectWebhookEnvelope(payload)) {
    return false;
  }

  if (!isArticleUpsertWebhookEventType(payload.eventType) || !isObject(payload.data)) {
    return false;
  }

  const { pointOfSaleId, article } = payload.data;

  if (
    (typeof pointOfSaleId !== "string" && typeof pointOfSaleId !== "number") ||
    !isObject(article)
  ) {
    return false;
  }

  if (typeof article.id !== "number" || !Array.isArray(article.variants)) {
    return false;
  }

  if (
    !article.variants.every((variant) => {
      return isObject(variant);
    })
  ) {
    return false;
  }

  if (
    article.images &&
    (!Array.isArray(article.images) || !article.images.every((image) => isObject(image)))
  ) {
    return false;
  }

  return true;
};

export const isArticleAddedWebhookPayload = (
  payload: unknown,
): payload is ArticleAddedWebhookPayload =>
  isArticleWebhookPayload(payload) && payload.eventType === "Article.added";

export const isArticleUpdatedWebhookPayload = (
  payload: unknown,
): payload is ArticleUpdatedWebhookPayload =>
  isArticleWebhookPayload(payload) && payload.eventType === "Article.updated";

export const isArticleRemovedWebhookPayload = (
  payload: unknown,
): payload is ArticleRemovedWebhookPayload => {
  if (!isSpreadconnectWebhookEnvelope(payload)) {
    return false;
  }

  if (payload.eventType !== "Article.removed" || !isObject(payload.data)) {
    return false;
  }

  const { pointOfSaleId, article } = payload.data;
  const articleId = isObject(article) ? article.id : payload.data.articleId;

  return (
    (typeof pointOfSaleId === "string" || typeof pointOfSaleId === "number") &&
    (typeof articleId === "number" || typeof articleId === "string") &&
    Number.isFinite(Number(articleId))
  );
};

export const getArticleRemovedWebhookArticleId = (
  payload: ArticleRemovedWebhookPayload,
): number => {
  const articleId = payload.data.article?.id ?? payload.data.articleId;

  return Number(articleId);
};

export const isOrderWebhookPayload = (payload: unknown): payload is OrderWebhookPayload => {
  if (!isSpreadconnectWebhookEnvelope(payload)) {
    return false;
  }

  if (!isOrderWebhookEventType(payload.eventType) || !isObject(payload.data)) {
    return false;
  }

  const envelope = payload as SpreadconnectWebhookEnvelope & UnknownRecord;
  const { id, orderId, order, externalOrderReference } = payload.data;
  const hasValidId =
    isNonEmptyStringOrFiniteNumber(id) ||
    isNonEmptyStringOrFiniteNumber(orderId) ||
    (isObject(order) &&
      (isNonEmptyStringOrFiniteNumber(order.id) ||
        isNonEmptyStringOrFiniteNumber(order.orderId))) ||
    isNonEmptyStringOrFiniteNumber(envelope.orderId);

  if (!hasValidId) {
    return false;
  }

  if (externalOrderReference !== undefined && typeof externalOrderReference !== "string") {
    return false;
  }

  if (
    envelope.externalOrderReference !== undefined &&
    typeof envelope.externalOrderReference !== "string"
  ) {
    return false;
  }

  if (
    isObject(order) &&
    order.externalOrderReference !== undefined &&
    typeof order.externalOrderReference !== "string"
  ) {
    return false;
  }

  return true;
};

export const isOrderCancelledWebhookPayload = (
  payload: unknown,
): payload is OrderCancelledWebhookPayload =>
  isOrderWebhookPayload(payload) && payload.eventType === "Order.cancelled";

export const isOrderProcessedWebhookPayload = (
  payload: unknown,
): payload is OrderProcessedWebhookPayload =>
  isOrderWebhookPayload(payload) && payload.eventType === "Order.processed";

export const isOrderNeedsActionWebhookPayload = (
  payload: unknown,
): payload is OrderNeedsActionWebhookPayload =>
  isOrderWebhookPayload(payload) && payload.eventType === "Order.needs-action";

export const getSpreadconnectWebhookOrderId = (payload: OrderWebhookPayload): string => {
  const nestedOrder = isObject(payload.data.order) ? payload.data.order : {};
  const orderId =
    payload.data.id ??
    payload.data.orderId ??
    nestedOrder.id ??
    nestedOrder.orderId ??
    payload.orderId;

  return isNonEmptyStringOrFiniteNumber(orderId) ? String(orderId).trim() : "";
};

export const getSpreadconnectWebhookExternalOrderReference = (
  payload: OrderWebhookPayload,
): string | undefined => {
  const nestedOrder = isObject(payload.data.order) ? payload.data.order : {};
  const externalOrderReference =
    payload.data.externalOrderReference ??
    nestedOrder.externalOrderReference ??
    payload.externalOrderReference;

  return typeof externalOrderReference === "string"
    ? externalOrderReference.trim() || undefined
    : undefined;
};

export const getMedusaOrderIdFromSpreadconnectExternalReference = (
  payload: OrderWebhookPayload,
): string | undefined => {
  const externalOrderReference = getSpreadconnectWebhookExternalOrderReference(payload);

  return getMedusaOrderIdFromExternalReference(externalOrderReference);
};

export const getMedusaOrderIdFromExternalReference = (
  externalOrderReference: string | undefined,
): string | undefined => {
  if (!externalOrderReference?.startsWith("medusa:")) {
    return undefined;
  }

  const orderId = externalOrderReference.slice("medusa:".length).trim();

  return orderId || undefined;
};
