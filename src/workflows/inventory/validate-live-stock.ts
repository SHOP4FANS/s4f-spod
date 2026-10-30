import type { BigNumberInput, MedusaContainer } from "@medusajs/framework/types";
import { ContainerRegistrationKeys, MedusaError } from "@medusajs/framework/utils";
import {
  createStep,
  createWorkflow,
  StepResponse,
  WorkflowResponse,
} from "@medusajs/framework/workflows-sdk";
import { SPREADCONNECT_MODULE } from "../../modules/spreadconnect/index";
import type SpreadconnectService from "../../modules/spreadconnect/service";

export type StockLine = {
  id?: string;
  variant_id?: string | null;
  quantity: BigNumberInput;
};

type StockVariant = {
  id: string;
  sku?: string | null;
  metadata?: Record<string, unknown> | null;
  product?: {
    external_id?: string | null;
    metadata?: Record<string, unknown> | null;
    shipping_profile?: { id: string } | null;
  } | null;
};

const stockCheckFailed = (variantId: string) =>
  new MedusaError(
    MedusaError.Types.INVALID_DATA,
    `Cannot confirm Spreadconnect stock for variant ${variantId}. Please try again.`,
    "spreadconnect_stock_check_failed",
  );

// Use stored variant data. Cart metadata must not control supplier validation.
export async function validateLiveStock(
  items: StockLine[],
  container: MedusaContainer,
): Promise<void> {
  const variantIds = [
    ...new Set(items.map((item) => item.variant_id).filter((id): id is string => !!id)),
  ];
  if (!variantIds.length) return;

  const query = container.resolve(ContainerRegistrationKeys.QUERY);
  const service = container.resolve<SpreadconnectService>(SPREADCONNECT_MODULE);
  const { data } = await query.graph({
    entity: "variant",
    fields: [
      "id",
      "sku",
      "metadata",
      "product.external_id",
      "product.metadata",
      "product.shipping_profile.id",
    ],
    filters: { id: variantIds },
  });
  const variants = new Map((data as StockVariant[]).map((variant) => [variant.id, variant]));
  const quantities = new Map<string, { quantity: number; variantId: string }>();
  const profileId = service.getShippingProfileId();

  for (const item of items) {
    if (!item.variant_id) continue;
    const variant = variants.get(item.variant_id);
    if (!variant) throw stockCheckFailed(item.variant_id);
    const isSpreadconnect =
      !!variant.metadata?.spreadconnect ||
      !!variant.product?.metadata?.spreadconnect ||
      !!variant.product?.external_id?.startsWith("spreadconnect:article:") ||
      (!!profileId && variant.product?.shipping_profile?.id === profileId);
    if (!isSpreadconnect) continue;

    const sku = variant.sku?.trim();
    const quantity = Number(item.quantity);
    if (!sku || !Number.isSafeInteger(quantity) || quantity < 0) throw stockCheckFailed(variant.id);
    const previous = quantities.get(sku)?.quantity ?? 0;
    const total = previous + quantity;
    if (!Number.isSafeInteger(total)) throw stockCheckFailed(variant.id);
    quantities.set(sku, { quantity: total, variantId: variant.id });
  }

  for (const [sku, { quantity, variantId }] of quantities) {
    if (!quantity) continue;
    let stock: number | undefined;
    try {
      stock = await service.getStockBySku(sku);
    } catch {
      throw stockCheckFailed(variantId);
    }
    if (typeof stock !== "number" || !Number.isSafeInteger(stock) || stock < 0) {
      throw stockCheckFailed(variantId);
    }
    if (stock < quantity) {
      throw new MedusaError(
        MedusaError.Types.INVALID_DATA,
        `Spreadconnect has insufficient stock for variant ${variantId} (SKU ${sku}). Requested: ${quantity}. Available: ${stock}.`,
        "spreadconnect_insufficient_stock",
      );
    }
  }
}

const validatePaymentCollectionStockStep = createStep(
  "validate-spreadconnect-payment-collection-stock",
  async ({ payment_collection_id }: { payment_collection_id: string }, { container }) => {
    const query = container.resolve(ContainerRegistrationKeys.QUERY);
    const { data: links } = await query.graph({
      entity: "cart_payment_collection",
      fields: ["cart_id"],
      filters: { payment_collection_id },
    });
    if (!links.length) return new StepResponse();
    const { data: carts } = await query.graph({
      entity: "cart",
      fields: ["id", "items.id", "items.variant_id", "items.quantity"],
      filters: { id: links.map((link) => link.cart_id) },
    });
    for (const cart of carts) await validateLiveStock(cart.items ?? [], container);
    return new StepResponse();
  },
);

export const validatePaymentCollectionStockWorkflow = createWorkflow(
  "validate-spreadconnect-payment-collection-stock",
  function (input: { payment_collection_id: string }) {
    validatePaymentCollectionStockStep(input);
    return new WorkflowResponse(undefined);
  },
);
