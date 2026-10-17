import { resolve, posix } from 'node:path';
import { parseDocument, stringify } from 'yaml';
import {
  loadProductMetadata,
  loadConfig,
  loadLayers,
  mergeLayers,
  loadAwsDeployment,
  resolveReferences,
  collectSecretReferences,
  secretNames,
  configSchema,
  assertEditableConfiguration,
  runtimeSnapshot,
} from './configuration-library.mjs';
import { validSecretName } from './vault-model.mjs';
import { LocalError } from './local-runtime.mjs';
import { configurationFilename, readYamlFile, saveYamlFile, digest } from './yaml-files.mjs';
import { parseSftpUri } from './sftp-uri.mjs';

export const legacyRuntimeFields = [
  'app.publicurl',
  'app.basepath',
  'runtime.host',
  'runtime.port',
  'secrets.filepath',
  'database.filepath',
  'files.directorypath',
  'paths.privatedir',
];
const parseMap = (content, id) => {
  const document = parseDocument(content, { maxAliasCount: 0 });
  if (document.errors.length) {
    const error = document.errors[0];
    const offset = error.pos?.[0] ?? 0;
    const line = content.slice(0, offset).split('\n').length;
    throw new LocalError(`${id}: YAML inválido (${error.code}), línea ${line}.`, 400);
  }
  const value = document.toJS({ maxAliasCount: 0 });
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw new LocalError(`${id}: se requiere un mapa YAML.`, 400);
  return mergeLayers({}, value);
};
function origins(layers) {
  let merged = {},
    result = {};
  function mark(value, path, id, previous) {
    if (value && typeof value === 'object' && !Array.isArray(value)) {
      if ('provider' in value && value.provider !== previous?.provider)
        for (const key of Object.keys(result)) if (key.startsWith(path + '.')) delete result[key];
      for (const [key, item] of Object.entries(value))
        mark(item, path ? path + '.' + key : key, id, previous?.[key]);
    } else result[path] = id;
  }
  for (const layer of layers) {
    mark(layer.value, '', layer.id, merged);
    merged = mergeLayers(merged, layer.value);
  }
  // Fields deleted by a provider replacement must not keep an obsolete origin.
  return { merged, origins: result };
}
export function createRuntimeConfiguration({
  root,
  remote,
  guard = () => {},
  previewDeploymentId = async () => undefined,
}) {
  const profiles = new Map();
  const remotePrivateLayers = new Map();
  let pending = Promise.resolve();
  let saving = false;
  const profile = (destination, environment) => profiles.get(destination + '.' + environment) || {};
  function descriptors(destination, state) {
    if (!['local', 'dinahosting', 'aws'].includes(destination))
      throw new LocalError('Destino no disponible.', 400);
    const values = profile(destination, state.environment);
    const files = [
      ['base', 'Base', 'config/base.yaml', false],
      ['environment', 'Entorno', `config/environments/${state.environment}.yaml`, false],
      ['destination', 'Destino', `config/destinations/${destination}.yaml`, false],
      [
        'deployment',
        'Montaje',
        `config/deployments/${state.environment}/${destination}.yaml`,
        true,
      ],
    ].map(([id, label, path, optional]) => ({
      id,
      label,
      path: resolve(root, path),
      optional,
      location: 'local',
      selected: true,
    }));
    if (loadProductMetadata(root)) {
      const layers = files.flatMap((file) => [
        file,
        {
          ...file,
          id: 'product-' + file.id,
          label: 'Producto · ' + file.label,
          path: file.path.replace(resolve(root, 'config'), resolve(root, 'product/config')),
        },
      ]);
      files.splice(0, files.length, ...layers);
    }
    files.push({
      id: 'private',
      label: 'YAML privado',
      path: values['config.privatefile'] || '',
      optional: true,
      location: destination === 'dinahosting' ? 'sftp' : 'local',
      selected: Boolean(values['config.privatefile']),
    });
    if (destination === 'aws' && values['config.resourcesfile'])
      files.push({
        id: 'catalog',
        label: 'Catálogo de recursos',
        path: values['config.resourcesfile'],
        optional: true,
        location: destination === 'dinahosting' ? 'sftp' : 'local',
        selected: true,
      });
    for (const file of files)
      if (file.path) {
        configurationFilename(file.path, file.id === 'catalog');
        if (file.location === 'local') file.path = resolve(file.path);
        else if (
          !posix.isAbsolute(file.path) ||
          posix.normalize(file.path) !== file.path ||
          /\\/.test(file.path)
        )
          throw new LocalError('La ruta remota debe ser absoluta y POSIX.', 400);
      }
    return files;
  }
  const reference = (destination, state) => {
    const values = profile(destination, state.environment);
    let endpoint = null;
    if (destination === 'dinahosting' && values['sftp.uri']) {
      const { host, port, remoteDir, username } = parseSftpUri(values['sftp.uri']);
      endpoint = [host, port, remoteDir, username, values['sftp.fingerprint'] || ''];
    }
    return digest(
      JSON.stringify([state.branch, destination, descriptors(destination, state), endpoint]),
    );
  };
  async function load(destination, state, remoteDrafts = {}) {
    const files = descriptors(destination, state);
    for (const file of files) {
      if (!file.selected) {
        Object.assign(file, { exists: false, content: '', version: 'missing', available: true });
        continue;
      }
      if (file.location === 'local')
        Object.assign(file, await readYamlFile(file.path), { available: true });
    }
    for (const file of files)
      if (file.selected && file.location === 'sftp' && typeof remoteDrafts[file.id] === 'string')
        Object.assign(file, {
          exists: true,
          content: remoteDrafts[file.id],
          available: true,
          version: 'draft',
        });
    const remoteFiles = files.filter(
      (file) => file.selected && file.location === 'sftp' && !file.available,
    );
    if (remoteFiles.length) {
      try {
        const contents = await remote.configurationFiles({
          target: state.environment,
          files: remoteFiles.map((file) => ({ path: file.path })),
        });
        remoteFiles.forEach((file, i) => Object.assign(file, contents[i], { available: true }));
      } catch {
        remoteFiles.forEach((file) =>
          Object.assign(file, {
            exists: false,
            content: '',
            version: 'unavailable',
            available: false,
            error: 'No se pudo leer por SFTP. Guarda la conexión, verifica la huella y recarga.',
          }),
        );
      }
    }
    const privateFile = files.find((file) => file.id === 'private' && file.location === 'sftp');
    if (privateFile?.selected && !Object.hasOwn(remoteDrafts, 'private')) {
      const scope = destination + '.' + state.environment;
      remotePrivateLayers.delete(scope);
      if (privateFile.available && privateFile.exists)
        remotePrivateLayers.set(scope, {
          reference: reference(destination, state),
          content: privateFile.content,
        });
    }
    return {
      files,
      reference: reference(destination, state),
      environment: state.environment,
      branch: state.branch,
    };
  }
  function evaluate(
    destination,
    state,
    files,
    { includeMount = true, preview = false, deploymentId } = {},
  ) {
    let value,
      sourceYaml = '',
      sourceFieldOrigins = {},
      sourceOrigins = {};
    const secretSource = (tree) => {
      const secrets = tree?.services?.secrets;
      return secrets?.provider === 'file' && typeof secrets.file === 'string'
        ? {
            provider: 'file',
            file: destination === 'dinahosting' ? secrets.file : resolve(root, secrets.file),
          }
        : { provider: secrets?.provider };
    };
    try {
      if (files.some((file) => !file.available))
        throw new LocalError(
          'Faltan capas remotas. No se puede validar el resultado completo.',
          400,
        );
      const layers = files.filter(
        (file) =>
          file.id !== 'catalog' &&
          (includeMount || !['deployment', 'product-deployment'].includes(file.id)) &&
          file.selected &&
          (file.exists || file.content),
      );
      for (const file of files)
        if (!file.optional && !file.exists && !file.content)
          throw new LocalError(`${file.id}: falta el fichero obligatorio.`, 400);
      const source = origins(
        layers.map((file) => ({ id: file.id, value: parseMap(file.content, file.id) })),
      );
      sourceYaml = stringify(source.merged);
      sourceFieldOrigins = source.origins;
      sourceOrigins = { ...sourceFieldOrigins };
      for (const file of files)
        if (file.id !== 'catalog' && file.selected && (file.exists || file.content))
          assertEditableConfiguration(
            parseMap(file.content, file.id),
            destination,
            file.id,
            ['deployment', 'product-deployment', 'private'].includes(file.id),
          );
      const values = profile(destination, state.environment);
      const privateFile = files.find((file) => file.id === 'private');
      const catalogFile = files.find((file) => file.id === 'catalog');
      const remoteRoot = values['sftp.uri'] ? parseSftpUri(values['sftp.uri']).remoteDir : '/app';
      const layerContents = Object.fromEntries(
        files
          .filter((file) => file.id !== 'catalog' && file.path)
          .map((file) => [
            resolve(file.path),
            !includeMount && ['deployment', 'product-deployment'].includes(file.id)
              ? null
              : file.exists || file.content
                ? file.content
                : null,
          ]),
      );
      const options = {
        rootDir: root,
        environment: state.environment,
        destination,
        env: {},
        deploymentId,
        pendingDeployment: !deploymentId,
        ...(destination === 'local'
          ? {
              runtimeSecretsFile: resolve(
                root,
                '.local',
                state.environment,
                'local',
                'deployments',
                '${deployment.id}',
                'secrets.enc.json',
              ),
            }
          : {}),
        ...(privateFile?.selected ? { privateFile: privateFile.path } : {}),
        ...(catalogFile ? { catalog: parseMap(catalogFile.content, 'catalog') } : {}),
        layerContents,
        ...(destination === 'dinahosting'
          ? {
              previewRoot: remoteRoot,
              runtimeSecretsFile: posix.join(
                '.local',
                'runtime',
                '${deployment.id}',
                'secrets.enc.json',
              ),
            }
          : {}),
      };
      let tentative = false;
      sourceOrigins['app.basePath'] = 'derived';
      sourceOrigins['app.apiBase'] = 'derived';
      sourceOrigins['app.origin'] = 'derived';
      sourceOrigins['deployment.id'] = 'runtime';
      sourceOrigins['deployment.environment'] = 'runtime';
      sourceOrigins['deployment.destination'] = 'runtime';
      if (['local', 'dinahosting'].includes(destination)) {
        const loaded = loadLayers(options);
        if (
          resolveReferences(
            loaded.raw.services?.secrets?.provider,
            loaded.context,
            false,
            'services.secrets.provider',
          ) === 'file'
        )
          sourceOrigins['services.secrets.file'] = 'runtime';
      }
      if (destination === 'aws' && !catalogFile) {
        // Explicit preview markers only; never written to YAML, a catalog or AWS.
        const loaded = loadLayers(options),
          stem = `tentative-${loaded.project.name}-${state.environment}`;
        options.catalog = {
          project: loaded.project.name,
          environment: state.environment,
          destination: 'aws',
          resources: {
            files: { bucket: `${stem}-files` },
            database: { table: `${stem}-records` },
            secrets: { application: `${stem}-secrets` },
            auth: {
              issuer: 'https://cognito.example.invalid/tentative-pool',
              clientId: 'tentative-client',
            },
          },
        };
        tentative = true;
      }
      if (preview) {
        const loaded = loadLayers(options);
        value = resolveReferences(loaded.raw, loaded.context, true);
        value.deployment = { ...value.deployment, id: loaded.deploymentId };
        // This view composes layers; only the complete result can satisfy the runtime schema.
        // preview() independently validates all layers for saving.
        if (!includeMount)
          return {
            valid: true,
            partial: true,
            tentative,
            tentativeCatalog: tentative ? stringify(options.catalog) : '',
            yaml: stringify(value),
            sourceYaml,
            sourceOrigins: sourceFieldOrigins,
            origins: sourceOrigins,
            errors: [],
            value,
            secretSource: secretSource(value),
          };
      }
      const config = loadConfig(options);
      if (destination === 'aws') loadAwsDeployment(options);
      const { rootDir, privateDir, ...effective } = config;
      if (destination === 'dinahosting')
        effective.services = runtimeSnapshot(config).configuration.services;
      return {
        valid: true,
        tentative,
        tentativeCatalog: tentative ? stringify(options.catalog) : '',
        yaml: stringify(effective),
        sourceYaml,
        sourceOrigins: sourceFieldOrigins,
        origins: sourceOrigins,
        errors: [],
        config,
        ...(preview ? { value: effective, secretSource: secretSource(effective) } : {}),
      };
    } catch (cause) {
      // Schema errors are deliberately value-free; parser errors are sanitised above.
      const safe =
        cause instanceof LocalError ||
        [
          'PRODUCT_API_INCOMPATIBLE',
          'PRODUCT_CONFIG_INCOMPATIBLE',
          'PRODUCT_DEFINITION_INVALID',
          'PRODUCT_DESTINATION_UNSUPPORTED',
          'PRODUCT_SECRET_ALIAS_INVALID',
          'PRODUCT_SECRET_REFERENCE_INVALID',
          'PRODUCT_METADATA_MISSING',
        ].includes(cause.message) ||
        /^Configuración inválida:|^Referencia |^El catálogo |^publicUrl |^HTTP |^app.basePath |^AWS |^NeDB |^dev y main deben compartir |^El prefijo proyecto-entorno |^El despliegue CloudFront inicial /.test(
          cause.message || '',
        );
      return {
        valid: false,
        yaml: preview && value ? stringify(value) : '',
        sourceYaml,
        sourceOrigins: sourceFieldOrigins,
        origins: preview ? sourceOrigins : {},
        ...(preview ? { value, secretSource: secretSource(value) } : {}),
        errors: [
          safe
            ? cause.message
            : 'No se pudo validar la configuración. Revisa tipos, referencias y campos de las capas.',
        ],
      };
    }
  }
  function check(destination, state, body) {
    if (body.environment !== state.environment || body.reference !== reference(destination, state))
      throw new LocalError(
        'Cambió la rama o la selección de ficheros. Descarga el borrador y recarga.',
        409,
      );
  }
  async function preview(destination, state, body) {
    check(destination, state, body);
    if (body.includeMount !== undefined && !['true', 'false'].includes(body.includeMount))
      throw new LocalError('La opción Incluir montaje debe ser true o false.', 400);
    let drafts;
    try {
      drafts = JSON.parse(body.drafts || '{}');
    } catch {
      throw new LocalError('Borradores inválidos.', 400);
    }
    if (!drafts || typeof drafts !== 'object' || Array.isArray(drafts))
      throw new LocalError('Borradores inválidos.', 400);
    const loaded = await load(destination, state, drafts);
    if (
      Object.keys(drafts).some(
        (id) => !loaded.files.some((file) => file.id === id && file.selected),
      )
    )
      throw new LocalError('Capa no seleccionada.', 400);
    for (const file of loaded.files)
      if (Object.hasOwn(drafts, file.id)) {
        if (typeof drafts[file.id] !== 'string' || Buffer.byteLength(drafts[file.id]) > 128 * 1024)
          throw new LocalError('Borrador inválido o demasiado grande.', 413);
        file.content = drafts[file.id];
      }
    const complete = evaluate(destination, state, loaded.files);
    const deploymentId = complete.valid
      ? await previewDeploymentId(destination, state, complete.config)
      : undefined;
    return {
      ...evaluate(destination, state, loaded.files, {
        includeMount: body.includeMount !== 'false',
        preview: true,
        deploymentId,
      }),
      saveValid: complete.valid,
      files: loaded.files,
      reference: loaded.reference,
    };
  }
  async function effective(destination, state, options = {}) {
    const loaded = await load(destination, state);
    return evaluate(destination, state, loaded.files, options);
  }
  async function publicEffective(destination, state) {
    const files = descriptors(destination, state).filter(
      (file) => !['private', 'catalog'].includes(file.id),
    );
    for (const file of files)
      Object.assign(file, await readYamlFile(file.path), { available: true });
    return evaluate(destination, state, files);
  }
  async function secretReferences(state) {
    const references = new Map(),
      warnings = [];
    for (const environment of ['dev', 'main']) {
      for (const destination of ['local', 'dinahosting', 'aws']) {
        const scope = { destination, environment };
        let merged = {};
        let files;
        try {
          files = descriptors(destination, { ...state, environment });
        } catch {
          warnings.push(
            `${destination} · ${environment}: no se pudo consultar la selección de capas.`,
          );
          continue;
        }
        for (const file of files.filter((file) => file.selected && file.id !== 'catalog')) {
          if (file.location !== 'local') {
            const cached = remotePrivateLayers.get(destination + '.' + environment);
            if (cached?.reference === reference(destination, { ...state, environment })) {
              try {
                merged = mergeLayers(merged, parseMap(cached.content, file.id));
              } catch {
                warnings.push(
                  `${destination} · ${environment}: no se pudo consultar la capa ${file.label}.`,
                );
              }
            } else
              warnings.push(
                `${destination} · ${environment}: abre su configuración para incluir la capa privada remota en esta lista.`,
              );
            continue;
          }
          try {
            const loaded = await readYamlFile(file.path);
            if (loaded.exists) merged = mergeLayers(merged, parseMap(loaded.content, file.id));
            else if (!file.optional)
              warnings.push(`${destination} · ${environment}: falta la capa ${file.label}.`);
          } catch {
            warnings.push(
              `${destination} · ${environment}: no se pudo consultar la capa ${file.label}.`,
            );
          }
        }
        if (
          loadProductMetadata(root) ||
          merged.demo?.enabled === false ||
          merged.services?.auth?.provider === 'none'
        )
          merged = { ...merged, demo: { enabled: false } };
        const names = new Set(collectSecretReferences(merged));
        const logicalName = (value) => {
          if (typeof value !== 'string') return;
          try {
            const resolved = resolveReferences(
              value,
              {
                environment,
                project: merged.project || {},
                deployment: { environment, destination },
                config: {
                  ...merged,
                  deployment: { ...merged.deployment, environment, destination },
                },
              },
              true,
            );
            for (const name of secretNames(resolved)) if (validSecretName(name)) names.add(name);
          } catch {
            /* Incomplete configuration still exposes its explicit references above. */
          }
        };
        if (merged.services?.auth?.provider === 'google')
          logicalName(merged.services.auth.clientSecret);
        if (merged.services?.database?.provider === 'mysql')
          logicalName(merged.services.database.connectionSecret);
        const demo = configSchema.shape.demo.safeParse(merged.demo);
        if (demo.success && demo.data.enabled) logicalName(demo.data.signingSecret);
        for (const name of names) {
          if (!validSecretName(name)) continue;
          if (!references.has(name)) references.set(name, { name, usages: [] });
          references.get(name).usages.push(scope);
        }
      }
    }
    return {
      references: [...references.values()].sort((a, b) => a.name.localeCompare(b.name)),
      referenceWarnings: warnings,
    };
  }
  const serial = (operation) => {
    const result = pending.then(async () => {
      if (saving) throw new LocalError('Hay un guardado en curso.');
      saving = true;
      try {
        return await operation();
      } finally {
        saving = false;
      }
    });
    pending = result.catch(() => {});
    return result;
  };
  function save(destination, state, body) {
    return serial(async () => {
      guard();
      check(destination, state, body);
      const loaded = await load(destination, state);
      const drafts = body.drafts ? JSON.parse(body.drafts) : { [body.id]: body.content };
      const versions = body.versions ? JSON.parse(body.versions) : { [body.id]: body.version };
      if (
        !drafts ||
        typeof drafts !== 'object' ||
        Array.isArray(drafts) ||
        Object.keys(drafts).length < 1
      )
        throw new LocalError('No hay borradores para guardar.', 400);
      const files = Object.keys(drafts).map((id) => {
        const file = loaded.files.find((file) => file.id === id && file.selected);
        if (
          !file?.available ||
          typeof drafts[id] !== 'string' ||
          Buffer.byteLength(drafts[id]) > 128 * 1024
        )
          throw new LocalError('Fichero no disponible o borrador inválido.', 400);
        if (versions[id] !== file.version)
          throw new LocalError(
            'Un fichero cambió fuera del editor. Conserva los borradores y recarga.',
            409,
          );
        parseMap(drafts[id], id);
        return file;
      });
      const candidate = loaded.files.map((file) =>
        Object.hasOwn(drafts, file.id) ? { ...file, content: drafts[file.id] } : file,
      );
      const validation = evaluate(destination, state, candidate);
      if (!validation.valid) throw new LocalError(validation.errors.join(' '), 400);
      const saved = [];
      for (const file of files) {
        try {
          let result;
          if (file.location === 'local')
            result = await saveYamlFile(file.path, drafts[file.id], versions[file.id]);
          else
            [result] = await remote.configurationFiles({
              target: state.environment,
              files: [{ path: file.path, content: drafts[file.id], version: versions[file.id] }],
            });
          if (file.location === 'sftp' && file.id === 'private')
            remotePrivateLayers.set(destination + '.' + state.environment, {
              reference: reference(destination, state),
              content: drafts[file.id],
            });
          saved.push({ ...result, id: file.id });
        } catch (cause) {
          return {
            saved,
            error:
              cause instanceof LocalError
                ? cause.message
                : 'No se pudo guardar el fichero. Conserva los borradores restantes.',
          };
        }
      }
      return { saved };
    });
  }
  function migration(destination, state, files, legacy) {
    const current = evaluate(destination, state, files);
    if (!current.valid)
      throw new LocalError('Valida las capas antes de trasladar los ajustes.', 400);
    const c = current.config,
      patch = {},
      put = (keys, value) => {
        if (!value) return;
        let node = patch;
        for (const key of keys.slice(0, -1)) node = node[key] ??= {};
        node[keys.at(-1)] = value;
      };
    const mapping = {
      'app.publicurl': ['app', 'publicUrl'],
      'runtime.host': ['runtime', 'host'],
      'runtime.port': ['runtime', 'port'],
    };
    if (legacy['app.basepath'])
      throw new LocalError(
        'app.basePath es de solo lectura. Elimina el ajuste antiguo app.basepath.',
        400,
      );
    for (const [key, keys] of Object.entries(mapping))
      put(keys, key === 'runtime.port' && legacy[key] ? Number(legacy[key]) : legacy[key]);
    const privateRoot = legacy['paths.privatedir'];
    if (['local', 'dinahosting'].includes(destination) && legacy['secrets.filepath'])
      throw new LocalError(
        'services.secrets.file es de solo lectura. Elimina el ajuste antiguo secrets.filepath.',
        400,
      );
    if (c.services.database.provider === 'nedb')
      put(
        ['services', 'database', 'file'],
        legacy['database.filepath'] ||
          (privateRoot
            ? posix.join(
                privateRoot.replace(/\\/g, '/'),
                `${c.project.name}-${state.environment}.db`,
              )
            : ''),
      );
    if (c.services.files.provider === 'local')
      put(
        ['services', 'files', 'directory'],
        legacy['files.directorypath'] ||
          (privateRoot ? posix.join(privateRoot.replace(/\\/g, '/'), 'files') : ''),
      );
    const privateLayer = files.find((file) => file.id === 'private');
    const existing = privateLayer?.content ? parseMap(privateLayer.content, 'private') : {};
    return stringify(mergeLayers(existing, patch));
  }
  return {
    activity: () => ({ busy: saving }),
    setProfile: (destination, environment, values) =>
      profiles.set(destination + '.' + environment, values),
    load,
    preview,
    effective,
    publicEffective,
    secretReferences,
    save,
    migration,
    profile,
  };
}
