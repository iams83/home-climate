// The launcher owns its compiler so application npm ci cannot remove an active binary.
let compilation = Promise.resolve();

export function bundleConfigurationPreview(contents) {
  const pending = compilation.then(async () => {
    const { build, stop } = await import('./node_modules/esbuild/lib/main.js');
    try {
      const bundle = await build({
        stdin: { contents, resolveDir: import.meta.dirname, loader: 'ts' },
        bundle: true,
        platform: 'browser',
        format: 'esm',
        write: false,
      });
      return bundle.outputFiles[0].text;
    } finally {
      await stop();
    }
  });
  // Serialize requests: stopping one compilation must not interrupt another.
  compilation = pending.catch(() => {});
  return pending;
}
