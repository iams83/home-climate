const { z } = require('zod');
// Sin acceso a disco, red ni inicialización de servicios.
exports.definition = {
  templateApi: 1,
  configVersion: 1,
  publicSchema: z.object({ title: z.string().min(1).default('__PROJECT_NAME__') }).strict(),
  serverSchema: z.object({}).strict(),
  secretAliases: ['signingKey'],
  destinations: ['local', 'dinahosting', 'aws'],
};
