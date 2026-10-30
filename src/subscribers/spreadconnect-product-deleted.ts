import { SubscriberArgs, type SubscriberConfig } from "@medusajs/framework";

import { syncProductDeleteToSpreadconnectWorkflow } from "../workflows/products/sync-product-delete";

export default async function productDeletedHandler({
  event: { data },
  container,
}: SubscriberArgs<{
  id: string;
}>) {
  await syncProductDeleteToSpreadconnectWorkflow(container).run({
    input: {
      productId: data.id,
    },
  });
}

export const config: SubscriberConfig = {
  event: "product.deleted",
};
