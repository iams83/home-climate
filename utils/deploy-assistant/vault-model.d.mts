export const validSecretName: (name: unknown) => boolean;
export function validateSecretValues(values: unknown): Record<string, string>;
export class SecretVault {
  constructor(
    scrypt: (
      password: Uint8Array,
      salt: Uint8Array,
      n: number,
      r: number,
      p: number,
      length: number,
    ) => Promise<Uint8Array>,
  );
  readonly unlocked: boolean;
  readonly dirty: boolean;
  readonly revision: number;
  unlock(encoded: string, password: string): Promise<void>;
  create(password: string): Promise<void>;
  rekey(password: string): Promise<void>;
  names(query?: string): string[];
  value(name: string): string;
  put(name: string, value: string, previous?: string | null): void;
  remove(name: string): void;
  removeSaved(names: string[], persist: (encoded: string) => Promise<void>): Promise<number>;
  exportEncrypted(): Promise<{ revision: number; encoded: string }>;
  markSaved(revision: number): void;
  lock(): void;
}
