import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';

const KEY_ID_BYTES = 1;
const IV_BYTES = 12;
const AUTH_TAG_BYTES = 16;
const MIN_CIPHERTEXT_BYTES = KEY_ID_BYTES + IV_BYTES + AUTH_TAG_BYTES;
/** How much longer the result of `encryptBytes` is than what went in. */
export const ENCRYPTION_OVERHEAD_BYTES = MIN_CIPHERTEXT_BYTES;
const KEY_BYTES = 32;
const KEY_ID_RE = /^(?:0|[1-9]\d*)$/;
const BASE64_32_BYTES_RE = /^[A-Za-z0-9+/]{43}=$/;

export interface DataKeyRing {
  readonly keys: ReadonlyMap<number, Buffer>;
  readonly currentKeyId: number;
}

let ephemeralFallbackRing: DataKeyRing | null = null;

function getOrCreateEphemeralKeyRing(): DataKeyRing {
  if (ephemeralFallbackRing === null) {
    ephemeralFallbackRing = {
      keys: new Map<number, Buffer>([[1, randomBytes(KEY_BYTES)]]),
      currentKeyId: 1,
    };
  }
  return ephemeralFallbackRing;
}

function readOptionalTrimmed(env: NodeJS.ProcessEnv, key: string): string | undefined {
  const raw = env[key];
  if (raw === undefined) {
    return undefined;
  }
  const trimmed = raw.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

export function parseDataKeys(raw: string): Map<number, Buffer> {
  const entries = raw.split(',');
  const keys = new Map<number, Buffer>();

  for (const entry of entries) {
    const trimmed = entry.trim();
    if (trimmed.length === 0) {
      throw new Error('Invalid environment variable: DATA_KEYS');
    }
    const colonIdx = trimmed.indexOf(':');
    if (colonIdx <= 0 || trimmed.indexOf(':', colonIdx + 1) !== -1) {
      throw new Error('Invalid environment variable: DATA_KEYS');
    }

    const idPart = trimmed.slice(0, colonIdx).trim();
    const b64Part = trimmed.slice(colonIdx + 1).trim();

    if (!KEY_ID_RE.test(idPart)) {
      throw new Error('Invalid environment variable: DATA_KEYS');
    }
    const keyId = Number(idPart);
    if (!Number.isSafeInteger(keyId) || keyId < 0 || keyId > 255 || keys.has(keyId)) {
      throw new Error('Invalid environment variable: DATA_KEYS');
    }

    if (!BASE64_32_BYTES_RE.test(b64Part)) {
      throw new Error('Invalid environment variable: DATA_KEYS');
    }
    const keyBuf = Buffer.from(b64Part, 'base64');
    if (keyBuf.length !== KEY_BYTES) {
      throw new Error('Invalid environment variable: DATA_KEYS');
    }

    keys.set(keyId, keyBuf);
  }

  if (keys.size === 0) {
    throw new Error('Invalid environment variable: DATA_KEYS');
  }

  return keys;
}

export function loadDataKeyRing(env: NodeJS.ProcessEnv, isProd: boolean): DataKeyRing {
  const rawKeys = readOptionalTrimmed(env, 'DATA_KEYS');
  const rawCurrent = readOptionalTrimmed(env, 'DATA_KEY_CURRENT');

  if (rawKeys === undefined && rawCurrent === undefined) {
    if (isProd) {
      throw new Error('Missing required environment variable: DATA_KEYS');
    }
    return getOrCreateEphemeralKeyRing();
  }

  if (rawKeys === undefined) {
    throw new Error('Missing required environment variable: DATA_KEYS');
  }

  const keys = parseDataKeys(rawKeys);

  if (rawCurrent === undefined) {
    throw new Error('Missing required environment variable: DATA_KEY_CURRENT');
  }

  if (!KEY_ID_RE.test(rawCurrent)) {
    throw new Error('Invalid environment variable: DATA_KEY_CURRENT');
  }
  const currentKeyId = Number(rawCurrent);
  if (!Number.isSafeInteger(currentKeyId) || currentKeyId < 0 || currentKeyId > 255) {
    throw new Error('Invalid environment variable: DATA_KEY_CURRENT');
  }
  if (!keys.has(currentKeyId)) {
    throw new Error('Invalid environment variable: DATA_KEY_CURRENT');
  }

  return { keys, currentKeyId };
}

function getDefaultKeyRing(): DataKeyRing {
  const rawKeys = readOptionalTrimmed(process.env, 'DATA_KEYS');
  const rawCurrent = readOptionalTrimmed(process.env, 'DATA_KEY_CURRENT');
  const isProd = (readOptionalTrimmed(process.env, 'NODE_ENV') ?? 'development') === 'production';

  if (rawKeys === undefined && rawCurrent === undefined) {
    if (isProd) {
      throw new Error('Missing required environment variable: DATA_KEYS');
    }
    return getOrCreateEphemeralKeyRing();
  }

  return loadDataKeyRing(process.env, isProd);
}

/**
 * Encrypts bytes with AES-256-GCM per K8.
 * Wire format: [keyId: 1 byte][iv: 12 bytes][authTag: 16 bytes][ciphertext], AAD = keyId.
 */
export function encryptBytes(plain: Buffer, ring?: DataKeyRing): Buffer {
  const activeRing = ring ?? getDefaultKeyRing();
  const key = activeRing.keys.get(activeRing.currentKeyId);
  if (!key || key.length !== KEY_BYTES) {
    throw new Error(`Invalid active data key: ${activeRing.currentKeyId}`);
  }

  const header = Buffer.from([activeRing.currentKeyId]);
  const iv = randomBytes(IV_BYTES);
  const cipher = createCipheriv('aes-256-gcm', key, iv, { authTagLength: AUTH_TAG_BYTES });
  cipher.setAAD(header);
  const encrypted = Buffer.concat([cipher.update(plain), cipher.final()]);
  const authTag = cipher.getAuthTag();

  return Buffer.concat([header, iv, authTag, encrypted]);
}

/** UTF-8 variant of `encryptBytes`, same wire format. */
export function encryptSecret(plain: string, ring?: DataKeyRing): Buffer {
  return encryptBytes(Buffer.from(plain, 'utf8'), ring);
}

/**
 * Decrypts a buffer produced by `encryptBytes` per K8.
 * Throws if the buffer is shorter than 29 bytes, keyId is unknown, or authTag fails verification.
 */
export function decryptBytes(buf: Buffer, ring?: DataKeyRing): Buffer {
  if (!Buffer.isBuffer(buf) || buf.length < MIN_CIPHERTEXT_BYTES) {
    throw new Error('Invalid ciphertext: buffer must be at least 29 bytes');
  }

  const activeRing = ring ?? getDefaultKeyRing();
  const keyId = buf[0]!;
  const key = activeRing.keys.get(keyId);
  if (!key || key.length !== KEY_BYTES) {
    throw new Error(`Unknown data key id: ${keyId}`);
  }

  const header = buf.subarray(0, KEY_ID_BYTES);
  const iv = buf.subarray(KEY_ID_BYTES, KEY_ID_BYTES + IV_BYTES);
  const authTag = buf.subarray(KEY_ID_BYTES + IV_BYTES, MIN_CIPHERTEXT_BYTES);
  const ciphertext = buf.subarray(MIN_CIPHERTEXT_BYTES);

  const decipher = createDecipheriv('aes-256-gcm', key, iv, { authTagLength: AUTH_TAG_BYTES });
  decipher.setAAD(header);
  decipher.setAuthTag(authTag);

  return Buffer.concat([decipher.update(ciphertext), decipher.final()]);
}

/** UTF-8 variant of `decryptBytes`. */
export function decryptSecret(buf: Buffer, ring?: DataKeyRing): string {
  return decryptBytes(buf, ring).toString('utf8');
}
