// Session tokens and export encryption, using only Node's crypto module.

import { createCipheriv, createDecipheriv, createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';

export interface SessionClaims {
  accountId: number;
  deviceId: number;
  exp: number; // seconds since epoch
}

const b64 = (buf: Buffer) => buf.toString('base64url');

/** Signs any claims object that carries an expiry (exp, seconds since epoch). */
export function signToken<T extends { exp: number }>(claims: T, secret: string): string {
  const payload = b64(Buffer.from(JSON.stringify(claims)));
  const sig = b64(createHmac('sha256', secret).update(payload).digest());
  return `${payload}.${sig}`;
}

export function verifyToken<T extends { exp: number }>(token: string, secret: string, nowSeconds: number): T | null {
  const [payload, sig] = token.split('.');
  if (!payload || !sig) return null;
  const expected = createHmac('sha256', secret).update(payload).digest();
  const given = Buffer.from(sig, 'base64url');
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) return null;
  try {
    const claims = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')) as T;
    if (typeof claims.exp !== 'number' || claims.exp < nowSeconds) return null;
    return claims;
  } catch {
    return null;
  }
}

// App sessions and staff tokens use different keys derived from the same secret,
// so one can never be used as the other.
const appKey = (secret: string) => `${secret}:app`;
export const staffKey = (secret: string) => `${secret}:staff`;

export function signSession(claims: SessionClaims, secret: string): string {
  return signToken(claims, appKey(secret));
}

export function verifySession(token: string, secret: string, nowSeconds = Math.floor(Date.now() / 1000)): SessionClaims | null {
  return verifyToken<SessionClaims>(token, appKey(secret), nowSeconds);
}

function key32(secret: string): Buffer {
  return createHash('sha256').update(secret).digest();
}

/** AES-256-GCM; output = iv(12) + tag(16) + ciphertext. */
export function encrypt(plain: string, secret: string): Buffer {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key32(secret), iv);
  const body = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
  return Buffer.concat([iv, cipher.getAuthTag(), body]);
}

export function decrypt(data: Buffer, secret: string): string {
  const decipher = createDecipheriv('aes-256-gcm', key32(secret), data.subarray(0, 12));
  decipher.setAuthTag(data.subarray(12, 28));
  return Buffer.concat([decipher.update(data.subarray(28)), decipher.final()]).toString('utf8');
}
