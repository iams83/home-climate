import { z } from 'zod';
export const helloSchema = z.object({
  message: z.string(),
  project: z.string(),
  environment: z.enum(['dev', 'main']),
  destination: z.enum(['local', 'dinahosting', 'aws']),
  revision: z.string(),
});
export type ServiceCapabilities = {
  database: boolean;
  files: boolean;
  auth: boolean;
  apiKeys?: boolean;
};
export const resourceStatusSchema = z.enum(['OK', 'ERROR', 'DISABLED']);
export const healthSchema = z
  .object({
    ok: z.boolean(),
    revision: z.string(),
    resources: z
      .object({
        secrets: z.enum(['OK', 'ERROR']),
        files: resourceStatusSchema,
        database: resourceStatusSchema,
        auth: resourceStatusSchema,
      })
      .strict(),
  })
  .strict()
  .refine(
    (health) => health.ok === Object.values(health.resources).every((status) => status !== 'ERROR'),
  );
export const noteSchema = z.object({ text: z.string().max(2000) }).strict();
export const fileSchema = z.object({ text: z.string().max(16384) }).strict();
export const identitySchema = z.object({
  issuer: z.string(),
  subject: z.string(),
  name: z.string().optional(),
  email: z.string().optional(),
});
export const sessionSchema = z.object({
  authenticated: z.boolean(),
  identity: identitySchema.optional(),
  csrfToken: z.string().optional(),
});
export type Hello = z.infer<typeof helloSchema>;
export type Health = z.infer<typeof healthSchema>;
export type Identity = z.infer<typeof identitySchema>;
export type SessionInfo = z.infer<typeof sessionSchema>;
