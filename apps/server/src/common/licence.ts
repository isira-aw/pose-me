/**
 * Signed licences. Format: base64url(JSON).base64url(Ed25519 signature).
 * Only we hold the private key (tools/licence.mjs); the product has the public
 * one. While VENDOR_PUBLIC_KEY is empty, licensing is off.
 */
import { createPublicKey, verify } from 'crypto';
import { Licence, PasswordReset } from '@pos/shared';

/** Paste the key printed by `node tools/licence.mjs keygen`. */
const VENDOR_PUBLIC_KEY = '';

// The override is for tests only; a released build must not accept another key.
const publicKey = () => (process.env.NODE_ENV !== 'production' && process.env.LICENCE_PUBLIC_KEY) || VENDOR_PUBLIC_KEY;

export const licensingOn = () => !!publicKey();

export function readSigned<T extends Licence | PasswordReset>(code: string): T | null {
  const key = publicKey();
  const [body, signature, extra] = code.replace(/\s+/g, '').split('.');
  if (!key || !body || !signature || extra !== undefined) return null;
  try {
    const pub = createPublicKey({ key: Buffer.from(key, 'base64'), format: 'der', type: 'spki' });
    if (!verify(null, Buffer.from(body), pub, Buffer.from(signature, 'base64url'))) return null;
    return JSON.parse(Buffer.from(body, 'base64url').toString()) as T;
  } catch {
    return null;
  }
}
