import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { lstat, readFile, readdir, realpath } from 'node:fs/promises';
import { resolve } from 'node:path';
import { assertFrontendIdentity, frontendAssets } from './smoke.mjs';
import { configurationFilesFor } from './release-config.mjs';
import { loadEnabledDestinations } from '../packages/config/dist/index.js';
export const awsFrontendPath = 'release/frontend';

const requiredBundleFiles = [
  'APPLICATION',
  'ENVIRONMENT',
  'REVISION',
  'index.mjs',
  'package.json',
  ...[
    'swagger-ui.css',
    'swagger-ui-bundle.js',
    'swagger-ui-bundle.js.LICENSE.txt',
    'LICENSE',
    'NOTICE',
  ].map((name) => `swagger-ui/${name}`),
];
async function verifyFrontend(root, expected) {
  const directory = resolve(await realpath(root), awsFrontendPath);
  const index = resolve(directory, 'index.html');
  if ((await realpath(index)) !== index) throw new Error('Ruta del frontend enlazada');
  const html = await readFile(index, 'utf8');
  assertFrontendIdentity(html, expected);
  for (const { url } of frontendAssets(html, new URL('https://artifact.invalid/'))) {
    // Check path segments before resolving paths from the HTML against the build directory.
    const segments = url.pathname.slice(1).split('/').map(decodeURIComponent);
    if (
      segments.some(
        (segment) => !segment || segment.startsWith('.') || /[\\/\x00-\x1f\x7f:]/.test(segment),
      )
    )
      throw new Error('Ruta de asset inválida');
    const path = resolve(directory, ...segments);
    const entry = await lstat(path).catch(() => undefined);
    if (!entry?.isFile() || entry.size === 0 || (await realpath(path)) !== path)
      throw new Error(`Asset frontend ausente o inválido: ${url.pathname}`);
  }
}

export function assertSourceRevision(root, revision) {
  if (!/^[a-f0-9]{40}$/.test(revision ?? '')) throw new Error('Falta revisión Git verificable');
  let head;
  try {
    head = execFileSync('git', ['rev-parse', '--verify', 'HEAD'], {
      cwd: root,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    }).trim();
  } catch {
    throw new Error('La publicación AWS requiere un checkout Git');
  }
  if (head !== revision) throw new Error('HEAD no coincide con la revisión de origen AWS');
}

export async function assertBuildArtifact(root, expected, sourceRoot = root) {
  const enabled = loadEnabledDestinations({ rootDir: sourceRoot });
  if (!enabled.includes('aws')) throw new Error('DESTINATION_DISABLED: AWS deshabilitado.');
  const filesFor = configurationFilesFor(enabled);
  const baseFiles = [...requiredBundleFiles, ...filesFor.map((path) => `config/${path}`)];
  const productFiles = [
    '_product/backend.cjs',
    '_product/definition.cjs',
    ...filesFor.map((path) => `product/config/${path}`),
  ];
  const directory = resolve(root, 'release/aws');
  for (const path of [resolve(root, 'release'), directory])
    if (!(await lstat(path)).isDirectory()) throw new Error('Ruta del paquete Lambda inválida');

  const permitted = [...baseFiles, ...productFiles];
  const files = new Set();
  async function list(prefix = '') {
    for (const entry of await readdir(resolve(directory, prefix), { withFileTypes: true })) {
      const path = prefix + entry.name;
      if (entry.isDirectory() && permitted.some((file) => file.startsWith(`${path}/`)))
        await list(`${path}/`);
      else if (entry.isFile() && permitted.includes(path)) files.add(path);
      else throw new Error('El paquete Lambda contiene una ruta no permitida');
    }
  }
  await list();
  if (baseFiles.some((path) => !files.has(path))) throw new Error('Paquete Lambda incompleto');

  const read = (path) => readFile(resolve(directory, path), 'utf8');
  const [application, revision, environment, manifest] = await Promise.all([
    read('APPLICATION'),
    read('REVISION'),
    read('ENVIRONMENT'),
    read('package.json'),
  ]);
  const { mode, templateApi } = JSON.parse(application);
  if (templateApi !== 2 || !['demo', 'product'].includes(mode))
    throw new Error('Identidad de aplicación Lambda inválida');
  if (productFiles.some((path) => files.has(path) !== (mode === 'product')))
    throw new Error('Contenido del producto Lambda inesperado');
  if (
    revision.trim() !== expected.revision ||
    environment.trim() !== expected.environment ||
    JSON.parse(manifest).name !== expected.project
  )
    throw new Error('Identidad del paquete Lambda inesperada');
  await verifyFrontend(root, expected);

  const hash = createHash('sha256');
  for (const path of [...files].sort()) {
    const content = await readFile(resolve(directory, path));
    hash.update(path + '\0').update(createHash('sha256').update(content).digest());
  }
  return hash.digest('hex');
}
