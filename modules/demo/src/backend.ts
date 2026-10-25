import { randomBytes, createHmac } from 'node:crypto';
import { z } from 'zod';
import { noteSchema, fileSchema } from '@web-template-project/contracts';
import type { ServiceCapabilities } from '@web-template-project/contracts';
import type {
  RouteRegistry,
  DocumentStore,
  FileStore,
} from '@web-template-project/extension-api/backend';
export function registerDemo(
  routes: RouteRegistry,
  services: {
    documents: DocumentStore;
    files: FileStore;
    signingSecret(): Promise<string>;
    project: string;
    environment: string;
    capabilities?: ServiceCapabilities;
  },
) {
  if (services.capabilities?.apiKeys)
    routes.register(
      {
        method: 'post',
        path: '/application-echo',
        access: 'sessionOrApiKey',
        apiKeyScopes: ['demo:echo'],
        description: 'Eco HTTP autenticado por sesión o API key',
        input: z.object({ text: z.string().max(1000) }).strict(),
        output: z.object({ text: z.string() }),
      },
      ({ input }) => ({ text: input.text }),
    );
  if (services.capabilities?.auth === false) return;
  if (services.capabilities?.database !== false) {
    routes.register(
      {
        method: 'get',
        path: '/note',
        access: 'session',
        description: 'Dato aislado por usuario',
        output: noteSchema.extend({ revision: z.number() }),
      },
      async ({ principal }) => {
        const record = await services.documents.get<{ text: string }>({
          partition: 'note',
          sort: principal!.ownerKey,
        });
        return { text: record?.value.text ?? '', revision: record?.revision ?? 0 };
      },
    );
    routes.register(
      {
        method: 'put',
        path: '/note',
        access: 'session',
        description: 'Dato guardado',
        input: noteSchema.extend({ expectedRevision: z.number().int().min(0) }),
        output: z.object({ revision: z.number() }),
      },
      async ({ principal, input }) => ({
        revision: await services.documents.put(
          { partition: 'note', sort: principal!.ownerKey },
          { text: input.text },
          { expectedRevision: input.expectedRevision },
        ),
      }),
    );
  }
  if (services.capabilities?.files !== false) {
    routes.register(
      {
        method: 'get',
        path: '/file',
        access: 'session',
        description: 'Fichero privado',
        output: fileSchema,
      },
      async ({ principal }) => {
        const bytes = await services.files.get(`${principal!.ownerKey}/demo.txt`);
        return { text: bytes ? Buffer.from(bytes).toString('utf8') : '' };
      },
    );
    routes.register(
      {
        method: 'put',
        path: '/file',
        access: 'session',
        description: 'Fichero guardado',
        input: fileSchema,
        output: z.object({ ok: z.literal(true) }),
      },
      async ({ principal, input }) => {
        await services.files.put(`${principal!.ownerKey}/demo.txt`, Buffer.from(input.text));
        return { ok: true as const };
      },
    );
    routes.register(
      {
        method: 'delete',
        path: '/file',
        access: 'session',
        description: 'Fichero eliminado',
        output: z.object({ ok: z.literal(true) }),
      },
      async ({ principal }) => {
        await services.files.delete(`${principal!.ownerKey}/demo.txt`);
        return { ok: true as const };
      },
    );
  }
  routes.register(
    {
      method: 'post',
      path: '/secret',
      access: 'session',
      description: 'Prueba HMAC sin revelar el secreto',
      output: z.object({ configured: z.literal(true), challenge: z.string(), proof: z.string() }),
    },
    async ({ principal }) => {
      const challenge = randomBytes(32).toString('base64url');
      const proof = createHmac('sha256', await services.signingSecret())
        .update(`${services.project}:${services.environment}:${principal!.ownerKey}:${challenge}`)
        .digest('hex');
      return { configured: true as const, challenge, proof };
    },
  );
}
