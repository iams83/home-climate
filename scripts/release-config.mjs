import { copyFile, lstat, mkdir } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';

// Only versioned runtime layers belong in an artifact. Never enumerate extra inputs.
export const publicConfigurationFiles = [
  'base.yaml',
  ...['dev', 'main'].map((environment) => `environments/${environment}.yaml`),
  ...['local', 'dinahosting', 'aws'].map((destination) => `destinations/${destination}.yaml`),
  ...['dev', 'main'].flatMap((environment) =>
    ['local', 'dinahosting', 'aws'].map(
      (destination) => `deployments/${environment}/${destination}.yaml`,
    ),
  ),
];

export async function copyPublicConfiguration(sourceRoot, outputRoot) {
  const inputs = [];
  for (const file of publicConfigurationFiles) {
    const parts = ['config', ...file.split('/')];
    let present = true;
    for (let index = 0; index < parts.length; index++) {
      const path = resolve(sourceRoot, ...parts.slice(0, index + 1));
      let entry;
      try {
        entry = await lstat(path);
      } catch (cause) {
        if (cause.code !== 'ENOENT' || !file.startsWith('deployments/')) throw cause;
        present = false;
        break;
      }
      if (
        entry.isSymbolicLink() ||
        (index === parts.length - 1 ? !entry.isFile() : !entry.isDirectory())
      )
        throw new Error(`Entrada de configuración pública inválida: config/${file}`);
    }
    if (present) inputs.push(file);
  }
  // Validate every permitted path before copying any content.
  for (const file of inputs) {
    const output = resolve(outputRoot, 'config', file);
    await mkdir(dirname(output), { recursive: true });
    await copyFile(resolve(sourceRoot, 'config', file), output);
  }
}
