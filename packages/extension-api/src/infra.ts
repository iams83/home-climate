export type ProductPermission = { actions: string[]; resources: string[] };
export type ProductInfrastructureContext = {
  project: string;
  environment: 'dev' | 'main';
  account: string;
  region: string;
  stem: string;
};
export type ProductInfrastructure = {
  permissions?(context: ProductInfrastructureContext): {
    runtime?: ProductPermission[];
    foundation?: ProductPermission[];
    application?: ProductPermission[];
  };
  foundation?(scope: unknown, context: ProductInfrastructureContext): Record<string, unknown>;
  application?(
    scope: unknown,
    context: ProductInfrastructureContext & { catalog: Record<string, unknown> },
  ): void;
};
