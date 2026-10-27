import {
  addToCartWorkflow,
  completeCartWorkflow,
  createCartWorkflow,
  updateLineItemInCartWorkflow,
} from "@medusajs/medusa/core-flows";
import { validateLiveStock } from "../spreadconnect/validate-live-stock.js";

createCartWorkflow.hooks.validate(async ({ cart }, { container }) => {
  await validateLiveStock(cart.items ?? [], container);
});

addToCartWorkflow.hooks.validate(async ({ input, cart }, { container }) => {
  await validateLiveStock([...(cart.items ?? []), ...input.items], container);
});

updateLineItemInCartWorkflow.hooks.validate(async ({ input, cart }, { container }) => {
  const items = cart.items.map((item) =>
    item.id === input.item_id
      ? { ...item, quantity: input.update.quantity ?? item.quantity }
      : item,
  );
  await validateLiveStock(items, container);
});

completeCartWorkflow.hooks.validate(async ({ cart }, { container }) => {
  // A completed cart must remain idempotent when the client retries its request.
  if (cart.completed_at) return;
  await validateLiveStock(cart.items ?? [], container);
});
