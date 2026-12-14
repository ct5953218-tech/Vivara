import { describe, expect, it } from 'vitest';
import { groupCid, isValidCid, maskCid } from '../src/lib/cid.js';
import {
  ALPHABET,
  createActivationCode,
  createGiftCode,
  formatGiftCode,
  normalizeCode,
  verifyGiftCode,
} from '../src/lib/codes.js';
import { decrypt, encrypt, signSession, verifySession } from '../src/lib/crypto.js';
import { isLocked, todayIn } from '../src/lib/time.js';

const keyA = { version: 'A', secret: 'secret-for-tests-aaaaaaaaaaaaaaaaaaaa' };
const keyB = { version: 'B', secret: 'secret-for-tests-bbbbbbbbbbbbbbbbbbbb' };

describe('gift codes', () => {
  it('has 31 characters with no look-alikes', () => {
    expect(ALPHABET).toHaveLength(31);
    for (const ch of '01ILO') expect(ALPHABET).not.toContain(ch);
  });

  it('creates 16-character codes that verify', () => {
    for (let i = 0; i < 200; i++) {
      const code = createGiftCode(keyA);
      expect(code).toHaveLength(16);
      expect(code[0]).toBe('A');
      expect(verifyGiftCode(code, [keyA])).toBe(true);
    }
  });

  it('rejects invented, altered and mistyped codes', () => {
    const code = createGiftCode(keyA);
    const altered = code.slice(0, 5) + (code[5] === '2' ? '3' : '2') + code.slice(6);
    expect(verifyGiftCode(altered, [keyA])).toBe(false);
    let forgedPassed = 0;
    for (let i = 0; i < 2000; i++) {
      const forged = 'A' + Array.from({ length: 15 }, () => ALPHABET[Math.floor(Math.random() * 31)]).join('');
      if (verifyGiftCode(forged, [keyA])) forgedPassed++;
    }
    expect(forgedPassed).toBe(0);
    expect(verifyGiftCode(code.slice(0, 15), [keyA])).toBe(false);
  });

  it('verifies only with the right key, and keeps old versions working after rotation', () => {
    const oldCode = createGiftCode(keyA);
    const newCode = createGiftCode(keyB);
    expect(verifyGiftCode(oldCode, [keyB])).toBe(false);
    expect(verifyGiftCode(oldCode, [keyB, keyA])).toBe(true);
    expect(verifyGiftCode(newCode, [keyB, keyA])).toBe(true);
  });

  it('accepts the typed backup form', () => {
    const code = createGiftCode(keyA);
    const printed = formatGiftCode(code);
    expect(printed).toMatch(/^.{4}-.{4}-.{4}-.{4}$/);
    expect(verifyGiftCode(normalizeCode(printed.toLowerCase()), [keyA])).toBe(true);
    expect(normalizeCode(' a7k3 m9q2 ')).toBe('A7K3M9Q2');
  });

  it('creates 8-character activation codes', () => {
    const code = createActivationCode();
    expect(code).toHaveLength(8);
    for (const ch of code) expect(ALPHABET).toContain(ch);
  });
});

describe('CID', () => {
  it('validates digits against the allowed lengths', () => {
    expect(isValidCid('012345678901', [12])).toBe(true);
    expect(isValidCid('12345678901', [12])).toBe(false);
    expect(isValidCid('12345678901a', [12])).toBe(false);
    expect(isValidCid('12345678901234', [12, 14])).toBe(true);
  });

  it('masks and groups for display', () => {
    expect(maskCid('482109375562')).toBe('4821 •••• 5562');
    expect(groupCid('482109375562')).toBe('4821 0937 5562');
  });
});

describe('time-locks', () => {
  it('uses the configured time zone for today', () => {
    const instant = new Date('2027-03-01T22:30:00Z');
    expect(todayIn('UTC', instant)).toBe('2027-03-01');
    expect(todayIn('Asia/Tokyo', instant)).toBe('2027-03-02');
  });

  it('unlocks at the start of the unlock date', () => {
    expect(isLocked('2027-03-02', '2027-03-01')).toBe(true);
    expect(isLocked('2027-03-02', '2027-03-02')).toBe(false);
    expect(isLocked(null, '2027-03-01')).toBe(false);
  });
});

describe('crypto helpers', () => {
  it('signs and checks sessions, rejecting tampering and expiry', () => {
    const token = signSession({ accountId: 1, deviceId: 2, exp: 2000 }, 's');
    expect(verifySession(token, 's', 1000)).toEqual({ accountId: 1, deviceId: 2, exp: 2000 });
    expect(verifySession(token, 'other', 1000)).toBeNull();
    expect(verifySession(token, 's', 3000)).toBeNull();
    expect(verifySession(token.replace(/^./, 'x'), 's', 1000)).toBeNull();
  });

  it('round-trips encrypted exports', () => {
    const data = encrypt('a,b,c\n1,2,3', 'k');
    expect(decrypt(data, 'k')).toBe('a,b,c\n1,2,3');
    expect(() => decrypt(data, 'wrong')).toThrow();
  });
});
