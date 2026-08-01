import type { Article, ArticleVariant, EventType } from "spreadconnect-js-sdk" with { "resolution-mode": "import" };

type UnknownRecord = Record<string, unknown>;
export type ArticleWebhookEventType = Extract<
  EventType,
  "Article.added" | "Article.updated" | "Article.removed"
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
  TEventType extends
    ArticleUpsertWebhookEventType = ArticleUpsertWebhookEventType,
> = {
  eventType: TEventType;
  data: {
    pointOfSaleId: string | number;
    article: WebhookArticle;
  };
};

export type ArticleAddedWebhookPayload =
  ArticleWebhookPayload<"Article.added">;

export type ArticleUpdatedWebhookPayload =
  ArticleWebhookPayload<"Article.updated">;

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

const isObject = (value: unknown): value is UnknownRecord =>
  typeof value === "object" && value !== null;

const ARTICLE_WEBHOOK_EVENTS = new Set<string>([
  "Article.added",
  "Article.updated",
  "Article.removed",
]);

const ARTICLE_UPSERT_WEBHOOK_EVENTS = new Set<string>([
  "Article.added",
  "Article.updated",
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
): eventType is ArticleWebhookEventType =>
  ARTICLE_WEBHOOK_EVENTS.has(eventType);

export const isArticleUpsertWebhookEventType = (
  eventType: string,
): eventType is ArticleUpsertWebhookEventType =>
  ARTICLE_UPSERT_WEBHOOK_EVENTS.has(eventType);

export const isArticleWebhookPayload = (
  payload: unknown,
): payload is ArticleWebhookPayload => {
  if (!isSpreadconnectWebhookEnvelope(payload)) {
    return false;
  }

  if (
    !isArticleUpsertWebhookEventType(payload.eventType) ||
    !isObject(payload.data)
  ) {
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
    (!Array.isArray(article.images) ||
      !article.images.every((image) => isObject(image)))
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
