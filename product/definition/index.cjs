const { z } = require('zod');

// Sin acceso a disco, red ni inicialización de servicios.
exports.definition = {
  templateApi: 2,
  configVersion: 1,
  publicSchema: z
    .object({
      title: z.string().min(1).default('Clima Hogar'),
      maxProfiles: z.number().int().min(1).max(100).default(10),
    })
    .strict(),
  serverSchema: z
    .object({
      maxProfiles: z.number().int().min(1).max(100).default(10),
      weatherCacheSeconds: z.number().int().min(60).max(3600).default(900),
      weatherRetrySeconds: z.number().int().min(15).max(600).default(60),
      openMeteoTimeoutMs: z.number().int().min(1000).max(30000).default(10000),
    })
    .strict(),
  secretAliases: [],
  destinations: ['local', 'dinahosting'],
};
