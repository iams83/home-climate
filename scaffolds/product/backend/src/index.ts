import { z } from 'zod';
import type { ProductBackend } from '@web-template-project/extension-api/backend';
import { greetingSchema } from '@project/contracts';
import { registerDemo } from './demo.js';
export const createProductBackend: ProductBackend = ({
  routes,
  configuration,
  documents,
  files,
  secrets,
  project,
  environment,
}) => {
  registerDemo(routes, {
    documents,
    files,
    signingSecret: () => secrets.get('signingKey'),
    project,
    environment,
  });
  routes.register(
    {
      method: 'get',
      path: '/hello',
      access: 'public',
      description: 'Saludo del producto',
      output: greetingSchema,
    },
    () => ({ message: (configuration.public as { title: string }).title }),
  );
  routes.register(
    {
      method: 'get',
      path: '/identity',
      access: 'session',
      description: 'Identidad autenticada',
      output: z.object({ issuer: z.string(), subject: z.string() }),
    },
    ({ principal }) => ({ issuer: principal!.issuer, subject: principal!.subject }),
  );
};
