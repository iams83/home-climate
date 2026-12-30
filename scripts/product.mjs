import { readFile, writeFile, mkdir, readdir, lstat, access, copyFile } from 'node:fs/promises';
import { existsSync, readFileSync } from 'node:fs';
import { resolve, dirname, relative, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { execFileSync } from 'node:child_process';
import { build } from 'esbuild';
import ts from 'typescript';
import { publicConfigurationFiles } from './release-config.mjs';

export const root = resolve(fileURLToPath(new URL('../', import.meta.url)));
export function metadata(directory) {
  const path = resolve(directory, 'product/template.json');
  if (!existsSync(path)) {
    if (existsSync(resolve(directory, 'product'))) throw new Error('PRODUCT_METADATA_MISSING');
    return undefined;
  }
  const value = JSON.parse(readFileSync(path, 'utf8'));
  if (
    value.templateApi !== 2 ||
    value.mode !== 'product' ||
    !/^[a-f0-9]{40,64}$/.test(value.acceptedRevision ?? '') ||
    !Array.isArray(value.suites) ||
    value.suites.some((suite) => !['app', 'infra', 'release'].includes(suite))
  )
    throw new Error('PRODUCT_API_INCOMPATIBLE');
  return value;
}
export async function publicFiles(directory) {
  if (!existsSync(directory)) return [];
  const result = [];
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    if (
      /^(?:node_modules|dist|coverage|private(?:[.-].*)?|credentials?(?:[.-].*)?)$/i.test(
        entry.name,
      ) ||
      entry.name.startsWith('.') ||
      /(?:\.enc\.json(?:\..*)?|\.(?:pem|key|p12|pfx|env|log))$/i.test(entry.name)
    )
      continue;
    const path = resolve(directory, entry.name);
    if (entry.isSymbolicLink()) throw new Error('PRODUCT_SOURCE_SYMLINK');
    if (entry.isDirectory()) result.push(...(await publicFiles(path)));
    else if (entry.isFile()) result.push(path);
  }
  return result;
}
export async function checkBoundaries(directory = root, { coreDevelopment = false } = {}) {
  const info = metadata(directory);
  if (!info) return;
  const localApplications = info.localApplications ?? [];
  if (
    !Array.isArray(localApplications) ||
    new Set(localApplications).size !== localApplications.length
  )
    throw new Error('PRODUCT_LOCAL_APPLICATION_INVALID');
  for (const name of localApplications) {
    if (
      typeof name !== 'string' ||
      !/^[a-z][a-z0-9-]*$/.test(name) ||
      [
        'apps',
        'packages',
        'modules',
        'config',
        'infra',
        'scripts',
        'docker',
        'utils',
        'tests',
        'scaffolds',
        'docs',
        'product',
      ].includes(name)
    )
      throw new Error('PRODUCT_LOCAL_APPLICATION_INVALID');
    const manifest = JSON.parse(await readFile(resolve(directory, name, 'package.json'), 'utf8'));
    if (manifest.private !== true || !Array.isArray(manifest.workspaces))
      throw new Error('PRODUCT_LOCAL_APPLICATION_INVALID');
  }
  const changes = execFileSync(
    'git',
    [
      'diff',
      '--name-only',
      info.acceptedRevision,
      '--',
      '.',
      ':(exclude)product/**',
      ':(exclude)package-lock.json',
      ':(exclude)README.md',
      ':(exclude)LICENSE',
      ...localApplications.map((name) => `:(exclude)${name}/**`),
    ],
    { cwd: directory, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] },
  ).trim();
  if (changes && !coreDevelopment)
    throw new Error('PRODUCT_CORE_MODIFIED: ' + changes.split(/\r?\n/).join(', '));
  for (const required of [
    'backend/src/index.ts',
    'frontend/src/index.ts',
    'definition/index.cjs',
    'infra/src/index.ts',
    'contracts/package.json',
    'config/base.yaml',
  ])
    await access(resolve(directory, 'product', required));
  for (const area of (await readdir(resolve(directory, 'product'), { withFileTypes: true }))
    .filter(
      (entry) =>
        entry.isDirectory() &&
        !entry.name.startsWith('.') &&
        !['node_modules', 'config', 'docs'].includes(entry.name),
    )
    .map((entry) => entry.name)) {
    const manifestPath = resolve(directory, 'product', area, 'package.json');
    const browser =
      ['frontend', 'contracts'].includes(area) ||
      (existsSync(manifestPath) &&
        JSON.parse(await readFile(manifestPath, 'utf8')).webTemplate?.browser === true);
    for (const path of await publicFiles(resolve(directory, 'product', area))) {
      if (!/\.(?:ts|mjs|cjs|js)$/.test(path)) continue;
      const source = ts.createSourceFile(
        path,
        await readFile(path, 'utf8'),
        ts.ScriptTarget.Latest,
        true,
      );
      const imports = [];
      function visit(node) {
        if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) {
          if (node.moduleSpecifier && ts.isStringLiteral(node.moduleSpecifier))
            imports.push(node.moduleSpecifier.text);
        }
        if (
          ts.isCallExpression(node) &&
          (node.expression.kind === ts.SyntaxKind.ImportKeyword ||
            (ts.isIdentifier(node.expression) && node.expression.text === 'require'))
        ) {
          if (!node.arguments[0] || !ts.isStringLiteral(node.arguments[0]))
            throw new Error('PRODUCT_COMPUTED_IMPORT: ' + relative(directory, path));
          imports.push(node.arguments[0].text);
        }
        ts.forEachChild(node, visit);
      }
      visit(source);
      for (const name of imports) {
        if (
          name.startsWith('@web-template-project/') &&
          !/^@web-template-project\/(?:extension-api\/(?:backend|frontend|definition|infra)|contracts)$/.test(
            name,
          )
        )
          throw new Error('PRODUCT_INTERNAL_IMPORT: ' + relative(directory, path));
        if (name.startsWith('.') || name.startsWith('/') || /^[a-z]:/i.test(name)) {
          const target = resolve(dirname(path), name);
          if (
            !(
              area === 'tests' && target === resolve(directory, '.generated/product/backend.cjs')
            ) &&
            !target.startsWith(resolve(directory, 'product') + sep)
          )
            throw new Error('PRODUCT_INTERNAL_IMPORT: ' + relative(directory, path));
          if (browser && /product[\\/](?:backend|infra|definition)(?:[\\/]|$)/.test(target))
            throw new Error('PRODUCT_BROWSER_IMPORT');
        }
        if (area === 'definition' && name.startsWith('node:'))
          throw new Error('PRODUCT_DEFINITION_IMPORT');
        if (
          (browser || /[\\/]frontend[\\/]src[\\/]/.test(path)) &&
          (name.startsWith('node:') ||
            /^(?:@project\/(?:backend|infra|definition)|@web-template-project\/extension-api\/(?:backend|infra|definition)|aws-cdk-lib|@aws-sdk\/)/.test(
              name,
            ))
        )
          throw new Error('PRODUCT_BROWSER_IMPORT');
      }
    }
  }
}
export async function buildProduct(directory = root) {
  await checkBoundaries(directory, {
    coreDevelopment: directory === root && process.env.WEB_TEMPLATE_CORE_DEVELOPMENT === '1',
  });
  if (!metadata(directory)) return;
  execFileSync(
    process.execPath,
    [
      resolve(root, 'node_modules/typescript/bin/tsc'),
      '--project',
      resolve(directory, 'product/tsconfig.json'),
    ],
    { cwd: directory, stdio: 'pipe' },
  );
  const output = resolve(directory, '.generated/product');
  await mkdir(output, { recursive: true });
  for (const [name, source] of [
    ['definition', 'definition/index.cjs'],
    ['backend', 'backend/src/index.ts'],
    ['infra', 'infra/src/index.ts'],
  ]) {
    await build({
      entryPoints: [resolve(directory, 'product', source)],
      outfile: resolve(output, name + '.cjs'),
      bundle: true,
      platform: 'node',
      format: 'cjs',
      target: 'node22',
      logLevel: 'warning',
      nodePaths: [resolve(root, 'node_modules')],
      alias: { '@project/contracts': resolve(directory, 'product/contracts/src/index.ts') },
      ...(name === 'infra' ? { external: ['aws-cdk-lib', 'aws-cdk-lib/*', 'constructs'] } : {}),
    });
  }
}
export async function initializeProduct(name, directory = root) {
  if (!/^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/.test(name ?? '') || name.length > 27)
    throw new Error('Indica un nombre Unix de hasta 27 caracteres.');
  if (existsSync(resolve(directory, 'product'))) throw new Error('PRODUCT_ALREADY_EXISTS');
  const scaffold = resolve(root, 'scaffolds/product');
  const files = await publicFiles(scaffold);
  const prepared = [];
  for (const file of files)
    prepared.push([
      relative(scaffold, file),
      (await readFile(file, 'utf8')).replaceAll('__PROJECT_NAME__', name),
    ]);
  // Copy the working demo into the fork. It becomes product-owned source, with no
  // runtime import of the template's demonstration module.
  prepared.push([
    'backend/src/demo.ts',
    await readFile(resolve(root, 'modules/demo/src/backend.ts'), 'utf8'),
  ]);
  prepared.push([
    'backend/src/echo.ts',
    await readFile(resolve(root, 'modules/demo/src/echo.ts'), 'utf8'),
  ]);
  for (const file of ['app.html', 'app.css', 'external-template.ts'])
    prepared.push([
      'frontend/src/' + file,
      await readFile(resolve(root, 'modules/demo/src', file), 'utf8'),
    ]);
  prepared.push([
    'frontend/src/index.ts',
    await readFile(resolve(root, 'modules/demo/src/frontend.ts'), 'utf8'),
  ]);
  let revision;
  try {
    revision = execFileSync('git', ['rev-parse', 'HEAD'], {
      cwd: directory,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    }).trim();
  } catch {
    throw new Error('Inicializa el fork desde un clon con historial Git.');
  }
  for (const [file, content] of prepared) {
    const path = resolve(directory, 'product', file);
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, content, { flag: 'wx' });
  }
  await writeFile(
    resolve(directory, 'product/template.json'),
    JSON.stringify(
      {
        mode: 'product',
        templateApi: 2,
        sourceRevision: revision,
        acceptedRevision: revision,
        suites: ['app'],
      },
      null,
      2,
    ) + '\n',
    { flag: 'wx' },
  );
}
export async function packageProduct(
  directory,
  output,
  configurationFiles = publicConfigurationFiles,
) {
  const info = metadata(directory);
  const destinations = configurationFiles
    .map((file) => /^destinations\/(local|dinahosting|aws)\.yaml$/.exec(file)?.[1])
    .filter(Boolean);
  await writeFile(
    resolve(output, 'APPLICATION'),
    JSON.stringify(
      info
        ? { mode: 'product', templateApi: 2, destinations }
        : { mode: 'demo', templateApi: 2 },
    ) +
      '\n',
  );
  if (!info) return;
  await mkdir(resolve(output, '_product'), { recursive: true });
  for (const file of ['definition.cjs', 'backend.cjs'])
    await copyFile(
      resolve(directory, '.generated/product', file),
      resolve(output, '_product', file),
    );
  for (const file of configurationFiles) {
    const source = resolve(directory, 'product/config', file);
    const parts = ['product', 'config', ...file.split('/')];
    for (let i = 0; i < parts.length; i++) {
      const entry = await lstat(resolve(directory, ...parts.slice(0, i + 1)));
      if (
        entry.isSymbolicLink() ||
        (i === parts.length - 1 ? !entry.isFile() : !entry.isDirectory())
      )
        throw new Error('PRODUCT_CONFIG_SYMLINK');
    }
    const target = resolve(output, 'product/config', file);
    await mkdir(dirname(target), { recursive: true });
    await copyFile(source, target);
  }
}
if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const mode = process.argv[2];
  if (mode === 'init') {
    await initializeProduct(process.argv[3]);
    console.log('Producto creado. Revisa product/, ejecuta npm install y npm run check.');
  } else if (mode === 'build') await buildProduct();
  else if (mode === 'check') {
    await checkBoundaries(root, {
      coreDevelopment: process.env.WEB_TEMPLATE_CORE_DEVELOPMENT === '1',
    });
    console.log(
      process.env.WEB_TEMPLATE_CORE_DEVELOPMENT === '1'
        ? 'Imports del producto correctos; comparación Git del núcleo omitida en desarrollo explícito.'
        : 'Frontera del producto correcta.',
    );
  } else throw new Error('Uso: product.mjs init NOMBRE | build | check');
}
