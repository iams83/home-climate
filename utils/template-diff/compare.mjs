import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { lstat, readdir, readFile } from 'node:fs/promises';
import { basename, join, posix, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

export const CORE_DIRECTORIES = Object.freeze([
  'apps',
  'packages',
  'modules',
  'infra',
  'scripts',
  'docker',
  'utils',
  'tests',
  'scaffolds',
  'docs',
]);

export const CORE_ROOT_FILES = Object.freeze([
  'AGENTS.md',
  'README.md',
  'package.json',
  'start.cjs',
  '.prettierignore',
  '.gitignore',
]);

const IGNORED_DIRECTORY_NAMES = new Set([
  'node_modules',
  'dist',
  'cdk.out',
  '.generated',
  '.local',
  'release',
  'coverage',
  '.git',
  '.obsidian',
]);

const PRIVATE_FILE_PATTERNS = [
  /^\.env(?:\..+)?$/i,
  /\.enc\.json$/i,
  /^credentials\.php$/i,
  /\.(?:pem|key|p12|pfx)$/i,
  /\.tsbuildinfo$/i,
];

function isPrivateOrIgnoredFile(name) {
  return PRIVATE_FILE_PATTERNS.some((pattern) => pattern.test(name));
}

async function isRealDirectory(directory) {
  try {
    const stat = await lstat(directory);
    return stat.isDirectory() && !stat.isSymbolicLink();
  } catch {
    return false;
  }
}

async function isRealFile(filePath) {
  try {
    const stat = await lstat(filePath);
    return stat.isFile() && !stat.isSymbolicLink();
  } catch {
    return false;
  }
}

async function assertTemplateDirectory(directory, label) {
  if (!(await isRealDirectory(directory)))
    throw Object.assign(new Error(`La carpeta ${label} no existe o no es un directorio válido: ${directory}`), {
      exitCode: 2,
    });
  const hasPackage = await isRealFile(join(directory, 'package.json'));
  const hasCoreDir =
    (await isRealDirectory(join(directory, 'apps'))) ||
    (await isRealDirectory(join(directory, 'packages')));
  if (!hasPackage || !hasCoreDir)
    throw Object.assign(
      new Error(
        `La carpeta ${label} no parece un proyecto basado en web-template (faltan package.json y apps/ o packages/): ${directory}`,
      ),
      { exitCode: 2 },
    );
}

async function collectAreaFiles(root, area) {
  const start = join(root, area);
  if (!(await isRealDirectory(start))) return [];
  const results = [];
  async function walk(currentAbs, currentRel) {
    const entries = await readdir(currentAbs, { withFileTypes: true });
    entries.sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      if (entry.isSymbolicLink()) continue;
      if (entry.isDirectory()) {
        if (IGNORED_DIRECTORY_NAMES.has(entry.name)) continue;
        await walk(join(currentAbs, entry.name), posix.join(currentRel, entry.name));
      } else if (entry.isFile()) {
        if (isPrivateOrIgnoredFile(entry.name)) continue;
        results.push(posix.join(currentRel, entry.name));
      }
    }
  }
  await walk(start, area);
  return results;
}

function isLikelyBinary(buffer) {
  const sample = buffer.subarray(0, Math.min(buffer.length, 8192));
  return sample.includes(0);
}

function digestFile(buffer, strictEol) {
  if (strictEol || isLikelyBinary(buffer))
    return createHash('sha256').update(buffer).digest('hex');
  const normalized = buffer.toString('utf8').replace(/\r\n/g, '\n');
  return createHash('sha256').update(normalized, 'utf8').digest('hex');
}

function unifiedPatch(leftPath, rightPath, strictEol) {
  const args = ['diff', '--no-index', '--no-color'];
  if (!strictEol) args.push('--ignore-cr-at-eol');
  args.push('--', leftPath, rightPath);
  try {
    execFileSync('git', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
    return '';
  } catch (error) {
    if (error && typeof error === 'object' && 'status' in error && error.status === 1)
      return String(error.stdout ?? '').trimEnd();
    return '(No se pudo generar el patch con git diff --no-index)';
  }
}

export function resolveAreas({ only, includeConfig = false } = {}) {
  const available = [
    ...CORE_DIRECTORIES,
    ...(includeConfig ? ['config'] : []),
    'root',
  ];
  if (!only || !only.length) return available;
  const requested = only.map((item) => item.trim()).filter(Boolean);
  const allowed = new Set([...CORE_DIRECTORIES, 'config', 'root']);
  const unknown = requested.filter((item) => !allowed.has(item));
  if (unknown.length)
    throw Object.assign(
      new Error(
        `Área no reconocida en --only: ${unknown.join(', ')}. Áreas válidas: ${[...allowed].join(', ')}`,
      ),
      { exitCode: 2 },
    );
  return [...new Set(requested)];
}

export async function compareTemplateDirectories(leftInput, rightInput, options = {}) {
  const left = resolve(leftInput);
  const right = resolve(rightInput);
  await assertTemplateDirectory(left, 'A');
  await assertTemplateDirectory(right, 'B');

  const strictEol = Boolean(options.strictEol);
  const includePatch = Boolean(options.patch);
  const selectedAreas = resolveAreas({
    only: options.only,
    includeConfig: Boolean(options.includeConfig),
  });

  const areas = [];
  const differences = [];
  let totalFiles = 0;

  for (const area of selectedAreas) {
    const relPaths =
      area === 'root'
        ? (
            await Promise.all(
              CORE_ROOT_FILES.map(async (file) =>
                (await isRealFile(join(left, file))) || (await isRealFile(join(right, file)))
                  ? file
                  : null,
              ),
            )
          ).filter(Boolean)
        : [
            ...new Set([
              ...(await collectAreaFiles(left, area)),
              ...(await collectAreaFiles(right, area)),
            ]),
          ].sort();

    let onlyLeft = 0;
    let onlyRight = 0;
    let modified = 0;

    for (const relPath of relPaths) {
      totalFiles++;
      const leftPath = join(left, ...relPath.split('/'));
      const rightPath = join(right, ...relPath.split('/'));
      const [hasLeft, hasRight] = await Promise.all([
        isRealFile(leftPath),
        isRealFile(rightPath),
      ]);
      if (hasLeft && !hasRight) {
        onlyLeft++;
        differences.push({ area, path: relPath, status: 'only_left' });
        continue;
      }
      if (!hasLeft && hasRight) {
        onlyRight++;
        differences.push({ area, path: relPath, status: 'only_right' });
        continue;
      }
      const [leftBuf, rightBuf] = await Promise.all([readFile(leftPath), readFile(rightPath)]);
      if (digestFile(leftBuf, strictEol) !== digestFile(rightBuf, strictEol)) {
        modified++;
        const entry = { area, path: relPath, status: 'modified' };
        if (includePatch) entry.patch = unifiedPatch(leftPath, rightPath, strictEol);
        differences.push(entry);
      }
    }

    areas.push({
      area,
      total: relPaths.length,
      onlyLeft,
      onlyRight,
      modified,
      equal: onlyLeft === 0 && onlyRight === 0 && modified === 0,
    });
  }

  const summary = {
    totalFiles,
    onlyLeft: differences.filter((d) => d.status === 'only_left').length,
    onlyRight: differences.filter((d) => d.status === 'only_right').length,
    modified: differences.filter((d) => d.status === 'modified').length,
    differences: differences.length,
  };

  return {
    left,
    right,
    leftName: basename(left),
    rightName: basename(right),
    strictEol,
    includeConfig: selectedAreas.includes('config'),
    equal: differences.length === 0,
    summary,
    areas,
    differences,
  };
}

const HELP_TEXT = `Uso:
  node utils/template-diff/compare.mjs <carpeta-a> <carpeta-b> [opciones]
  node utils/template-diff/compare.mjs <otra-carpeta> [opciones]   (compara el directorio actual contra <otra-carpeta>)
  npm --silent run template:diff -- <carpeta-a> <carpeta-b> [opciones]

Compara el código del núcleo e infraestructura de dos carpetas basadas en web-template.
Excluye product/, datos privados (.local/, .env*, *.enc.json, claves), artefactos generados
(node_modules/, dist/, .generated/, release/, cdk.out/) y enlaces simbólicos.

Opciones:
  --json             Emite el resultado en JSON estructurado (recomendado para agentes)
  --patch, --diff    Incluye el patch unificado para cada fichero modificado
  --only <areas>     Lista separada por comas de áreas a comparar:
                     apps,packages,modules,infra,scripts,docker,utils,tests,scaffolds,docs,config,root
  --include-config   Incluye también la carpeta config/ (excluida por defecto)
  --strict-eol       Considera CRLF vs LF como diferencia (por defecto normaliza saltos de línea)
  -h, --help         Muestra esta ayuda

Códigos de salida:
  0  Infraestructura idéntica (sin diferencias)
  1  Se encontraron diferencias
  2  Argumentos o carpetas no válidos
`;

export function parseArgs(argv, cwd = process.cwd()) {
  const positional = [];
  const options = {
    json: false,
    patch: false,
    includeConfig: false,
    strictEol: false,
    help: false,
    only: [],
  };

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '-h' || arg === '--help') {
      options.help = true;
    } else if (arg === '--json') {
      options.json = true;
    } else if (arg === '--patch' || arg === '--diff') {
      options.patch = true;
    } else if (arg === '--include-config') {
      options.includeConfig = true;
    } else if (arg === '--strict-eol') {
      options.strictEol = true;
    } else if (arg === '--only') {
      const next = argv[++i];
      if (!next)
        throw Object.assign(new Error('Falta el valor de --only (ej. --only utils,tests).'), {
          exitCode: 2,
        });
      options.only.push(...next.split(','));
    } else if (arg.startsWith('--only=')) {
      options.only.push(...arg.slice('--only='.length).split(','));
    } else if (arg.startsWith('-')) {
      throw Object.assign(new Error(`Opción no reconocida: ${arg}`), { exitCode: 2 });
    } else {
      positional.push(arg);
    }
  }

  if (options.help) return { options };
  if (positional.length === 1) return { left: cwd, right: positional[0], options };
  if (positional.length === 2) return { left: positional[0], right: positional[1], options };
  throw Object.assign(
    new Error('Indica una carpeta (para comparar con el directorio actual) o dos carpetas.'),
    { exitCode: 2 },
  );
}

export function formatTextReport(report) {
  const lines = [
    `Comparación de infraestructura web-template`,
    `  A: ${report.left}`,
    `  B: ${report.right}`,
    '',
    'Resumen por área:',
  ];
  for (const area of report.areas) {
    const state = area.equal
      ? 'OK (0 diferencias)'
      : `DIFF (solo A=${area.onlyLeft}, solo B=${area.onlyRight}, modificados=${area.modified})`;
    lines.push(`  - ${area.area.padEnd(10)} ${String(area.total).padStart(3)} ficheros · ${state}`);
  }
  lines.push('');
  if (report.equal) {
    lines.push(`Resultado: IDÉNTICO (${report.summary.totalFiles} ficheros comparados).`);
    return lines.join('\n') + '\n';
  }
  lines.push(
    `Resultado: ${report.summary.differences} diferencia(s) ` +
      `(solo A=${report.summary.onlyLeft}, solo B=${report.summary.onlyRight}, modificados=${report.summary.modified}):`,
  );
  const tags = {
    only_left: `[SOLO A:${report.leftName}]`,
    only_right: `[SOLO B:${report.rightName}]`,
    modified: '[MODIFICADO]',
  };
  for (const diff of report.differences) {
    lines.push(`  ${tags[diff.status]} ${diff.path}`);
    if (diff.patch) {
      lines.push(diff.patch);
      lines.push('');
    }
  }
  return lines.join('\n') + '\n';
}

export async function runTemplateDiff(argv, { cwd = process.cwd(), stdout = process.stdout, stderr = process.stderr } = {}) {
  try {
    const parsed = parseArgs(argv, cwd);
    if (parsed.options.help) {
      stdout.write(HELP_TEXT);
      return 0;
    }
    const report = await compareTemplateDirectories(parsed.left, parsed.right, parsed.options);
    if (parsed.options.json) stdout.write(JSON.stringify(report, null, 2) + '\n');
    else stdout.write(formatTextReport(report));
    return report.equal ? 0 : 1;
  } catch (error) {
    const exitCode = error && typeof error === 'object' && 'exitCode' in error ? Number(error.exitCode) : 2;
    const message = error instanceof Error ? error.message : String(error);
    if (argv.includes('--json'))
      stdout.write(JSON.stringify({ error: message, exitCode }) + '\n');
    else stderr.write(`Error: ${message}\n`);
    return exitCode;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  process.exitCode = await runTemplateDiff(process.argv.slice(2));
}
