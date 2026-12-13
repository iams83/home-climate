import { mkdir, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';

export async function writeProductCspDefinition(root, contentSecurityPolicy) {
  const definitionDirectory = resolve(root, 'product/definition');
  await Promise.all([
    mkdir(definitionDirectory, { recursive: true }),
    mkdir(resolve(root, 'product/config/destinations'), { recursive: true }),
    mkdir(resolve(root, 'product/config/environments'), { recursive: true }),
    mkdir(resolve(root, '.generated/product'), { recursive: true }),
  ]);
  await writeFile(resolve(root, 'product/template.json'), '{"mode":"product","templateApi":2}');
  await writeFile(resolve(root, 'product/config/base.yaml'), '{}\n');
  for (const destination of ['local', 'dinahosting', 'aws'])
    await writeFile(resolve(root, `product/config/destinations/${destination}.yaml`), '{}\n');
  for (const environment of ['dev', 'main'])
    await writeFile(resolve(root, `product/config/environments/${environment}.yaml`), '{}\n');
  const csp =
    contentSecurityPolicy === undefined
      ? ''
      : `, contentSecurityPolicy: ${JSON.stringify(contentSecurityPolicy)}`;
  await writeFile(
    resolve(definitionDirectory, 'index.cjs'),
    `module.exports.definition = {
      templateApi: 2,
      configVersion: 1,
      publicSchema: { safeParse: (value) => ({ success: true, data: value }) },
      serverSchema: { safeParse: (value) => ({ success: true, data: value }) },
      secretAliases: [],
      destinations: ['local', 'dinahosting', 'aws']${csp}
    };\n`,
  );
  await writeFile(
    resolve(root, '.generated/product/infra.cjs'),
    'module.exports.infrastructure = {};\n',
  );
}
