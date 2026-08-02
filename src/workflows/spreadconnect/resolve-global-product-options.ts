import type {
  IProductModuleService,
  Logger,
  ProductTypes,
} from "@medusajs/framework/types";

export type ResolvedGlobalProductOption = {
  title: string;
  id: string;
  values: string[];
  value_ids: string[];
};

export type ResolveGlobalProductOptionsInput = {
  options: ProductTypes.CreateProductOptionDTO[];
  productModuleService: IProductModuleService;
  logger: Logger;
};

type ProductOptionWithValues = ProductTypes.ProductOptionDTO & {
  values?: ProductTypes.ProductOptionValueDTO[] | null;
};

const MANAGED_BY = "spreadconnect-import";

const dedupeValues = (values: string[]): string[] =>
  Array.from(new Set(values.map((value) => value.trim()).filter(Boolean)));

const getOptionValues = (option: ProductOptionWithValues): string[] =>
  dedupeValues((option.values ?? []).map((value) => value.value));

const getMissingValues = (
  existingValues: string[],
  desiredValues: string[],
): string[] => {
  const existing = new Set(existingValues);

  return desiredValues.filter((value) => !existing.has(value));
};

const getValueIds = (
  option: ProductOptionWithValues,
  desiredValues: string[],
): string[] => {
  const valueIdByValue = new Map(
    (option.values ?? []).map((value) => [value.value, value.id]),
  );
  const valueIds = desiredValues
    .map((value) => valueIdByValue.get(value))
    .filter((id): id is string => Boolean(id));

  if (valueIds.length !== desiredValues.length) {
    const missingValues = desiredValues.filter(
      (value) => !valueIdByValue.has(value),
    );

    throw new Error(
      `Unable to resolve product option values for global option "${option.title}": ${missingValues.join(", ")}.`,
    );
  }

  return valueIds;
};

const retrieveOptionWithValues = async (
  productModuleService: IProductModuleService,
  optionId: string,
): Promise<ProductOptionWithValues> =>
  productModuleService.retrieveProductOption(optionId, {
    relations: ["values"],
  }) as Promise<ProductOptionWithValues>;

const createGlobalProductOption = async ({
  option,
  productModuleService,
}: {
  option: ProductTypes.CreateProductOptionDTO;
  productModuleService: IProductModuleService;
}): Promise<ProductOptionWithValues> => {
  const createdOption = await productModuleService.createProductOptions({
    title: option.title,
    values: dedupeValues(option.values),
    ranks: option.ranks,
    is_exclusive: false,
    metadata: {
      ...(option.metadata ?? {}),
      spreadconnect: {
        managed_by: MANAGED_BY,
      },
    },
  });

  return retrieveOptionWithValues(productModuleService, createdOption.id);
};

const resolveGlobalProductOption = async ({
  option,
  productModuleService,
  logger,
}: {
  option: ProductTypes.CreateProductOptionDTO;
  productModuleService: IProductModuleService;
  logger: Logger;
}): Promise<ResolvedGlobalProductOption> => {
  const desiredValues = dedupeValues(option.values);
  const matchingOptions = (await productModuleService.listProductOptions(
    {
      title: option.title,
      is_exclusive: false,
    },
    {
      relations: ["values"],
    },
  )) as ProductOptionWithValues[];

  let resolvedOption: ProductOptionWithValues;

  if (!matchingOptions.length) {
    resolvedOption = await createGlobalProductOption({
      option: {
        ...option,
        values: desiredValues,
      },
      productModuleService,
    });
  } else {
    if (matchingOptions.length > 1) {
      logger.warn(
        `Found multiple global product options with title "${option.title}". Using ${matchingOptions[0].id}.`,
      );
    }

    resolvedOption = matchingOptions[0];

    const existingValues = getOptionValues(resolvedOption);
    const missingValues = getMissingValues(existingValues, desiredValues);

    if (missingValues.length) {
      await productModuleService.updateProductOptions(resolvedOption.id, {
        values: [...existingValues, ...missingValues],
      });

      resolvedOption = await retrieveOptionWithValues(
        productModuleService,
        resolvedOption.id,
      );
    }
  }

  return {
    title: resolvedOption.title,
    id: resolvedOption.id,
    values: desiredValues,
    value_ids: getValueIds(resolvedOption, desiredValues),
  };
};

export const resolveGlobalProductOptions = async ({
  options,
  productModuleService,
  logger,
}: ResolveGlobalProductOptionsInput): Promise<ResolvedGlobalProductOption[]> => {
  const resolvedOptions: ResolvedGlobalProductOption[] = [];

  for (const option of options) {
    resolvedOptions.push(
      await resolveGlobalProductOption({
        option,
        productModuleService,
        logger,
      }),
    );
  }

  return resolvedOptions;
};

export const toCreateProductOptionLinks = (
  options: ResolvedGlobalProductOption[],
): { id: string; value_ids: string[] }[] =>
  options.map((option) => ({
    id: option.id,
    value_ids: option.value_ids,
  }));

export const toProductOptionIds = (
  options: ResolvedGlobalProductOption[],
): string[] => options.map((option) => option.id);

export const syncProductGlobalOptionValueLinks = async ({
  productId,
  options,
  productModuleService,
}: {
  productId: string;
  options: ResolvedGlobalProductOption[];
  productModuleService: IProductModuleService;
}): Promise<void> => {
  const [product] = await productModuleService.listProducts(
    {
      id: productId,
    },
    {
      relations: ["options", "options.values"],
      take: 1,
    },
  );

  if (!product) {
    return;
  }

  const productOptionById = new Map(
    (product.options ?? []).map((option) => [option.id, option]),
  );
  const updates: ProductTypes.ProductOptionProductValueUpdate[] = [];

  for (const option of options) {
    const productOption = productOptionById.get(option.id);

    if (!productOption) {
      continue;
    }

    const currentValueIds = (productOption.values ?? []).map(
      (value) => value.id,
    );
    const currentValueIdSet = new Set(currentValueIds);
    const desiredValueIdSet = new Set(option.value_ids);
    const add = option.value_ids.filter((id) => !currentValueIdSet.has(id));
    const remove = currentValueIds.filter((id) => !desiredValueIdSet.has(id));

    if (!add.length && !remove.length) {
      continue;
    }

    updates.push({
      product_id: productId,
      product_option_id: option.id,
      add,
      remove,
    });
  }

  if (updates.length) {
    await productModuleService.updateProductOptionValuesOnProduct(updates);
  }
};

export const ensureProductGlobalOptionValueLinks = async ({
  productId,
  options,
  productModuleService,
}: {
  productId: string;
  options: ResolvedGlobalProductOption[];
  productModuleService: IProductModuleService;
}): Promise<void> => {
  const [product] = await productModuleService.listProducts(
    {
      id: productId,
    },
    {
      relations: ["options", "options.values"],
      take: 1,
    },
  );

  if (!product) {
    return;
  }

  const productOptionById = new Map(
    (product.options ?? []).map((option) => [option.id, option]),
  );
  const updates: ProductTypes.ProductOptionProductValueUpdate[] = [];

  for (const option of options) {
    const productOption = productOptionById.get(option.id);

    if (!productOption) {
      continue;
    }

    const currentValueIdSet = new Set(
      (productOption.values ?? []).map((value) => value.id),
    );
    const add = option.value_ids.filter((id) => !currentValueIdSet.has(id));

    if (!add.length) {
      continue;
    }

    updates.push({
      product_id: productId,
      product_option_id: option.id,
      add,
    });
  }

  if (updates.length) {
    await productModuleService.updateProductOptionValuesOnProduct(updates);
  }
};
