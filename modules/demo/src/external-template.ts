import { html, type TemplateResult } from 'lit';
/** Solo HTML confiable del repositorio; Lit escapa los valores variables. */
export function externalTemplate(
  markup: string,
): (bindings: Record<string, unknown>) => TemplateResult {
  const pieces = markup.split(/{{\s*([A-Za-z][A-Za-z0-9_]*)\s*}}/g);
  const chunks = pieces.filter((_, i) => i % 2 === 0),
    keys = pieces.filter((_, i) => i % 2 === 1);
  const strings = chunks as unknown as TemplateStringsArray;
  Object.defineProperty(strings, 'raw', { value: Object.freeze([...chunks]) });
  Object.freeze(strings);
  return (bindings) =>
    html(
      strings,
      ...keys.map((key) => {
        if (!Object.hasOwn(bindings, key)) throw new Error(`Binding ausente: ${key}`);
        return bindings[key];
      }),
    );
}
