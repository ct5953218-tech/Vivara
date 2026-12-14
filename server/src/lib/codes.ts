// Gift codes and activation codes.
//
// Gift code: 16 characters = 1 version + 10 random serial + 5 signature.
//   signature = first 5 base-31 digits of HMAC-SHA256(key[version], version + serial)
// The signing key lives only on the server. A wrong signature means the code was
// invented or mistyped; either way it is not a genuine Vivara gift.
//
// Activation code: 8 random characters, hidden in the sealed package, single use,
// stored only as an HMAC hash.

import { createHmac, randomInt, timingSafeEqual } from 'node:crypto';
import type { CodeKey } from '../config.js';

/** 31 characters with no look-alikes: no 0/O, 1/I, L. */
export const ALPHABET = '23456789ABCDEFGHJKMNPQRSTUVWXYZ';
const BASE = BigInt(ALPHABET.length);

export const GIFT_CODE_LENGTH = 16;
const SERIAL_LENGTH = 10;
const SIGNATURE_LENGTH = 5;
export const ACTIVATION_CODE_LENGTH = 8;

function randomChars(n: number): string {
  let out = '';
  for (let i = 0; i < n; i++) out += ALPHABET[randomInt(ALPHABET.length)];
  return out;
}

/** Uppercases and drops spaces and dashes, so typed codes match printed ones. */
export function normalizeCode(input: string): string {
  return input.toUpperCase().replace(/[\s-]/g, '');
}

function isInAlphabet(code: string): boolean {
  for (const ch of code) if (!ALPHABET.includes(ch)) return false;
  return true;
}

function signature(secret: string, body: string): string {
  const digest = createHmac('sha256', secret).update(body).digest();
  let n = digest.readBigUInt64BE(0);
  let out = '';
  for (let i = 0; i < SIGNATURE_LENGTH; i++) {
    out = ALPHABET[Number(n % BASE)] + out;
    n /= BASE;
  }
  return out;
}

export function createGiftCode(signingKey: CodeKey): string {
  const body = signingKey.version + randomChars(SERIAL_LENGTH);
  return body + signature(signingKey.secret, body);
}

/** True when the code is well formed and signed with one of our keys. */
export function verifyGiftCode(code: string, keys: CodeKey[]): boolean {
  if (code.length !== GIFT_CODE_LENGTH || !isInAlphabet(code)) return false;
  const key = keys.find((k) => k.version === code[0]);
  if (!key) return false;
  const body = code.slice(0, 1 + SERIAL_LENGTH);
  const expected = Buffer.from(signature(key.secret, body));
  const given = Buffer.from(code.slice(1 + SERIAL_LENGTH));
  return timingSafeEqual(expected, given);
}

/** Printed backup form: A7K3-M9Q2-XVT4-HP8R. */
export function formatGiftCode(code: string): string {
  return code.match(/.{1,4}/g)!.join('-');
}

export function createActivationCode(): string {
  return randomChars(ACTIVATION_CODE_LENGTH);
}

export function formatActivationCode(code: string): string {
  return `${code.slice(0, 4)}-${code.slice(4)}`;
}

export function isActivationCodeShape(code: string): boolean {
  return code.length === ACTIVATION_CODE_LENGTH && isInAlphabet(code);
}

export function hashActivationCode(code: string, pepper: string): string {
  return createHmac('sha256', pepper).update(code).digest('hex');
}
