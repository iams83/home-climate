export type UnifiedSource = {
  unlocked(): boolean;
  webAuthorized(): boolean;
  dirty(): boolean;
  expiresAt(): string | null;
  names(): string[];
  reveal(name: string): Promise<string>;
  put(
    name: string,
    value: string,
    options?: { previous?: string | null; overwrite?: boolean; persist?: boolean },
  ): Promise<void>;
  remove(names: string[], options?: { persist?: boolean }): Promise<void>;
  save(): Promise<void>;
  sync(): Promise<void>;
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
export function sourceChanged() {
  for (const listener of listeners) listener();
}
export function onSourceChanged(listener: () => void) {
  listeners.add(listener);
}
