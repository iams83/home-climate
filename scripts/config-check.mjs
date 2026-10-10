import { loadConfig, publicConfig } from '../packages/config/dist/index.js';
import { resolve } from 'node:path';
try {
  const c = loadConfig({ rootDir: resolve(import.meta.dirname, '..') });
  console.log(
    JSON.stringify(
      {
        ...publicConfig(c),
        providers: {
          database: c.services.database.provider,
          files: c.services.files.provider,
          secrets: c.services.secrets.provider,
        },
      },
      null,
      2,
    ),
  );
} catch (error) {
  console.error(error instanceof Error ? error.message : 'Configuración inválida');
  process.exitCode = 1;
}
