import { randomBytes, randomInt } from 'node:crypto';
import { hash, verify, type Algorithm, type Options } from '@node-rs/argon2';
import type { PasswordPolicyReason } from '@vpm/shared';

const MIN_PASSWORD_CHARS = 12;
const MAX_PASSWORD_CHARS = 128;
const MAX_CONCURRENT_ARGON2 = 4;
const TEMP_PASSWORD_LENGTH = 16;
const BASE58_ALPHABET = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';

const ARGON2_ID = 2 as Algorithm;

const ARGON2_OPTIONS: Options = {
  algorithm: ARGON2_ID,
  memoryCost: 19456,
  timeCost: 2,
  parallelism: 1,
};

let activeArgon2Count = 0;
const argon2WaitQueue: Array<() => void> = [];

export async function withArgon2Slot<T>(fn: () => Promise<T>): Promise<T> {
  if (activeArgon2Count >= MAX_CONCURRENT_ARGON2) {
    await new Promise<void>((resolve) => {
      argon2WaitQueue.push(resolve);
    });
  } else {
    activeArgon2Count += 1;
  }
  try {
    return await fn();
  } finally {
    const next = argon2WaitQueue.shift();
    if (next !== undefined) {
      next();
    } else {
      activeArgon2Count -= 1;
    }
  }
}

export function checkPasswordPolicy(pw: string, username: string): PasswordPolicyReason | null {
  const normalizedPw = pw.normalize('NFC');
  const charCount = [...normalizedPw].length;
  if (charCount < MIN_PASSWORD_CHARS) {
    return 'TOO_SHORT';
  }
  if (charCount > MAX_PASSWORD_CHARS) {
    return 'TOO_LONG';
  }
  const normalizedUsername = username.normalize('NFC').trim();
  if (
    normalizedUsername.length > 0 &&
    normalizedPw.toLowerCase() === normalizedUsername.toLowerCase()
  ) {
    return 'SAME_AS_USERNAME';
  }
  return null;
}

export async function hashPassword(plain: string): Promise<string> {
  const normalized = plain.normalize('NFC');
  return withArgon2Slot(() => hash(normalized, ARGON2_OPTIONS));
}

export async function verifyPassword(hashed: string, plain: string): Promise<boolean> {
  const normalized = plain.normalize('NFC');
  return withArgon2Slot(async () => {
    try {
      return await verify(hashed, normalized);
    } catch {
      return false;
    }
  });
}

let dummyHashPromise: Promise<string> | undefined;

export function getDummyPasswordHash(): Promise<string> {
  dummyHashPromise ??= hashPassword(randomBytes(24).toString('base64url')).catch((err: unknown) => {
    dummyHashPromise = undefined;
    throw err;
  });
  return dummyHashPromise;
}

export function generateTempPassword(): string {
  let out = '';
  for (let i = 0; i < TEMP_PASSWORD_LENGTH; i += 1) {
    const idx = randomInt(0, BASE58_ALPHABET.length);
    out += BASE58_ALPHABET[idx] ?? '';
  }
  return out;
}
