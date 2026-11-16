export type UnifiedSource = {
  unlocked(): boolean;
  dirty(): boolean;
  names(): string[];
  value(name: string): string;
  put(name: string, value: string): void;
  remove(name: string): void;
  removeSaved(names: string[]): Promise<number | null>;
  save(): Promise<void>;
  password(): string;
  open(): Promise<void>;
};
let source: UnifiedSource | undefined;
const listeners = new Set<() => void>();
export function setUnifiedSource(value: UnifiedSource) {
  source = value;
}
export function unifiedSource(): UnifiedSource {
  if (!source) throw new Error('El almacén unificado aún no está disponible.');
  return source;
}
export function unifiedSecret(name: string): string {
  const current = unifiedSource();
  if (!current.unlocked()) throw new Error('Desbloquea el almacén unificado en Secretos.');
  return current.value(name);
}
export function sourceChanged() {
  for (const listener of listeners) listener();
}
export function onSourceChanged(listener: () => void) {
  listeners.add(listener);
}
