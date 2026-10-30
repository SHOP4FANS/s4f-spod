import type { MedusaContainer } from "@medusajs/framework/types";
import { ContainerRegistrationKeys, MedusaError } from "@medusajs/framework/utils";
import { StepResponse } from "@medusajs/framework/workflows-sdk";
import {
  calculateShippingOptionsPricesWorkflow,
  listShippingOptionsForCartWithPricingWorkflow,
} from "@medusajs/medusa/core-flows";

export async function loadCartShippingContext(cartId: string, container: MedusaContainer) {
  const query = container.resolve(ContainerRegistrationKeys.QUERY);
  const {
    data: [cart],
  } = await query.graph({
    entity: "cart",
    fields: ["id", "email", "currency_code"],
    filters: { id: cartId },
  });
  if (!cart) {
    throw new MedusaError(MedusaError.Types.NOT_FOUND, "Cart not found.");
  }
  return { email: cart.email, currency_code: cart.currency_code };
}

calculateShippingOptionsPricesWorkflow.hooks.setCalculatedShippingPricingContext(
  async ({ input }, { container }) =>
    new StepResponse(await loadCartShippingContext(input.cart_id, container)),
);

listShippingOptionsForCartWithPricingWorkflow.hooks.setCalculatedShippingPricingContext(
  async ({ input }, { container }) =>
    new StepResponse(await loadCartShippingContext(input.cart_id, container)),
);
