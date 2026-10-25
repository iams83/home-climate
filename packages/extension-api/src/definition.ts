import { z } from 'zod';
export const TEMPLATE_API = 2;
export type ProductDefinition = {
  templateApi: 2;
  configVersion: number;
  publicSchema: z.ZodType;
  serverSchema: z.ZodType;
  secretAliases: readonly string[];
  destinations: readonly ('local' | 'dinahosting' | 'aws')[];
};
export function defineProduct<T extends ProductDefinition>(definition: T): T {
  if (
    definition.templateApi !== TEMPLATE_API ||
    !Number.isInteger(definition.configVersion) ||
    definition.configVersion < 1
  )
    throw new Error('PRODUCT_API_INCOMPATIBLE');
  if (
    !definition.publicSchema ||
    !definition.serverSchema ||
    new Set(definition.secretAliases).size !== definition.secretAliases.length ||
    definition.secretAliases.some((alias) => !/^[a-zA-Z][a-zA-Z0-9_-]*$/.test(alias))
  )
    throw new Error('PRODUCT_DEFINITION_INVALID');
  return Object.freeze(definition);
}
