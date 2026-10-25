export const maxUnlockTokenAge: number;
export function tokenExpiry(time: number): string;
export function parseUnlockToken(
  token: string,
  now?: number,
): {
  publicKey: string;
  expiresAt: string;
  wrappedKey: string;
  nonce: string;
  ciphertext: string;
  header: string;
};
export function sealUnlockToken(
  publicKey: string,
  expiresAt: string,
  password: string,
  binding: string,
): Promise<string>;
export function openUnlockToken(
  token: string,
  privateKey: string,
  binding: string,
): Promise<string>;
