export { stringify } from 'yaml';

/** Resolve for display in browser memory, without modifying the source tree. */
export function resolvePreviewSecrets(value: unknown, lookup: (name: string) => string) {
  const errors = new Set<string>();
  let resolved = 0;
  function visit(item: unknown, path: string): unknown {
    if (typeof item === 'string') {
      let missing = false;
      const result = item.replace(/\$\{secret\.([a-zA-Z0-9_.-]+)\}/g, (reference, name: string) => {
        try {
          const secret = lookup(name);
          if (typeof secret !== 'string') throw new Error();
          resolved++;
          return secret;
        } catch {
          missing = true;
          errors.add(
            `${path}: no se pudo resolver secret.${name}. Desbloquea el sobre del destino y comprueba que exista la entrada.`,
          );
          return reference;
        }
      });
      return missing ? item : result;
    }
    if (Array.isArray(item)) return item.map((entry, index) => visit(entry, `${path}[${index}]`));
    if (item && typeof item === 'object')
      return Object.fromEntries(
        Object.entries(item).map(([key, entry]) => [
          key,
          visit(entry, path ? `${path}.${key}` : key),
        ]),
      );
    return item;
  }
  return { value: visit(value, ''), errors: Array.from(errors), resolved };
}
