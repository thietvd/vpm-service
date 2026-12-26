import { randomBytes } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { expectSafe } from '../../web/e2e/helpers-core.js';
import {
  decryptBytes,
  decryptSecret,
  encryptBytes,
  encryptSecret,
  loadDataKeyRing,
} from '../src/common/crypto.js';
import { loadEnv } from '../src/config/env.js';

function makeKeyBase64(): string {
  return randomBytes(32).toString('base64');
}

describe('crypto (AES-256-GCM secret encryption per K8)', () => {
  let savedDataKeys: string | undefined;
  let savedDataKeyCurrent: string | undefined;
  let savedNodeEnv: string | undefined;

  beforeEach(() => {
    savedDataKeys = process.env['DATA_KEYS'];
    savedDataKeyCurrent = process.env['DATA_KEY_CURRENT'];
    savedNodeEnv = process.env['NODE_ENV'];
  });

  afterEach(() => {
    if (savedDataKeys === undefined) {
      delete process.env['DATA_KEYS'];
    } else {
      process.env['DATA_KEYS'] = savedDataKeys;
    }
    if (savedDataKeyCurrent === undefined) {
      delete process.env['DATA_KEY_CURRENT'];
    } else {
      process.env['DATA_KEY_CURRENT'] = savedDataKeyCurrent;
    }
    if (savedNodeEnv === undefined) {
      delete process.env['NODE_ENV'];
    } else {
      process.env['NODE_ENV'] = savedNodeEnv;
    }
  });

  it('encrypts and decrypts verbatim UTF-8 strings including leading quotes and spaces', () => {
    process.env['DATA_KEYS'] = `1:${makeKeyBase64()}`;
    process.env['DATA_KEY_CURRENT'] = '1';

    const samples = ["'abc ", 'P@ssw0rd!2026', 'Mật khẩu tiếng Việt 123', '   ', ''];
    for (const plain of samples) {
      const enc = encryptSecret(plain);
      expect(Buffer.isBuffer(enc)).toBe(true);
      expect(enc.length).toBeGreaterThanOrEqual(29);
      expect(enc[0]).toBe(1);
      expect(decryptSecret(enc) === plain).toBe(true);
    }
  });

  it('produces different ciphertexts for the same plaintext (random IV)', () => {
    process.env['DATA_KEYS'] = `1:${makeKeyBase64()}`;
    process.env['DATA_KEY_CURRENT'] = '1';

    const enc1 = encryptSecret('same-secret');
    const enc2 = encryptSecret('same-secret');
    expect(enc1.equals(enc2)).toBe(false);
    expect(decryptSecret(enc1) === 'same-secret').toBe(true);
    expect(decryptSecret(enc2) === 'same-secret').toBe(true);
  });

  it('throws when ciphertext is shorter than 29 bytes or any byte is tampered', () => {
    process.env['DATA_KEYS'] = `1:${makeKeyBase64()}`;
    process.env['DATA_KEY_CURRENT'] = '1';

    expect(() => decryptSecret(Buffer.alloc(28))).toThrow();
    expect(() => decryptSecret(Buffer.alloc(0))).toThrow();

    const enc = encryptSecret('tamper-test-secret');

    // Tamper 1 byte in auth tag (bytes 13..28)
    const badTag = Buffer.from(enc);
    badTag[20] = (badTag[20] ?? 0) ^ 0xff;
    expect(() => decryptSecret(badTag)).toThrow();

    // Tamper 1 byte in ciphertext (bytes 29..)
    const badCipher = Buffer.from(enc);
    badCipher[29] = (badCipher[29] ?? 0) ^ 0x01;
    expect(() => decryptSecret(badCipher)).toThrow();

    // Tamper keyId byte (byte 0)
    const badKeyId = Buffer.from(enc);
    badKeyId[0] = 99;
    expect(() => decryptSecret(badKeyId)).toThrow();
  });

  it('supports key rotation: ciphertext from key 1 decrypts after switching DATA_KEY_CURRENT=2', () => {
    const key1 = makeKeyBase64();
    const key2 = makeKeyBase64();
    process.env['DATA_KEYS'] = `1:${key1},2:${key2}`;
    process.env['DATA_KEY_CURRENT'] = '1';

    const encWithKey1 = encryptSecret('rotated-secret');
    expect(encWithKey1[0]).toBe(1);

    process.env['DATA_KEY_CURRENT'] = '2';
    const encWithKey2 = encryptSecret('rotated-secret-2');
    expect(encWithKey2[0]).toBe(2);

    // Key 1 ciphertext still decrypts cleanly after rotation
    expect(decryptSecret(encWithKey1) === 'rotated-secret').toBe(true);
    expect(decryptSecret(encWithKey2) === 'rotated-secret-2').toBe(true);
  });

  it('uses a single process-wide ephemeral key ring across loadEnv/loadDataKeyRing and default encrypt/decrypt', () => {
    delete process.env['DATA_KEYS'];
    delete process.env['DATA_KEY_CURRENT'];
    process.env['NODE_ENV'] = 'test';

    const ringFromLoader = loadDataKeyRing({}, false);
    const envRing = loadEnv({ NODE_ENV: 'test' });
    expect(ringFromLoader.currentKeyId).toBe(envRing.dataKeyCurrent);
    expect(ringFromLoader.keys.get(1)?.equals(envRing.dataKeys.get(1)!)).toBe(true);

    // Encrypt via loadDataKeyRing path, decrypt via default getDefaultKeyRing path
    const encFromLoader = encryptSecret('ephemeral-loader-to-default', ringFromLoader);
    expect(decryptSecret(encFromLoader) === 'ephemeral-loader-to-default').toBe(true);

    // Encrypt via default getDefaultKeyRing path, decrypt via loadEnv ring path
    const encFromDefault = encryptSecret('ephemeral-default-to-loader');
    expect(
      decryptSecret(encFromDefault, {
        keys: envRing.dataKeys,
        currentKeyId: envRing.dataKeyCurrent,
      }) === 'ephemeral-default-to-loader',
    ).toBe(true);
  });
});

// Bản mã sinh bằng encryptSecret TRƯỚC khi thêm bản nhận byte (Task 03). Khóa thử tự dựng: byte 0..31.
const LEGACY_PAYLOAD_HEX =
  '0797f4fbc0b5109424dc426aec62494a1b3f265d339896da60fd2aa2fe182b9fcf04b3d37dbf1e14' +
  '6882b87c257a66bcf229918e5d4edd8257324a8498ac7b5c6db36be38bb021';
const LEGACY_PLAIN = 'Ban ma cu truoc Task 03 – tiếng Việt';

function ringOf(currentKeyId: number, ...entries: [number, Buffer][]) {
  return { keys: new Map(entries), currentKeyId };
}

function throwsError(fn: () => unknown): boolean {
  try {
    fn();
  } catch {
    return true;
  }
  return false;
}

describe('crypto byte API', () => {
  it('T03-01 mã hóa rồi giải mã ra đúng byte, kể cả byte không phải UTF-8 và buffer rỗng', () => {
    const ring = ringOf(1, [1, randomBytes(32)]);
    for (const plain of [Buffer.from([0, 255, 128, 13, 10]), Buffer.alloc(0)]) {
      const payload = encryptBytes(plain, ring);
      expectSafe(payload.length === 29 + plain.length, 'T03-01: sai độ dài bản mã');
      expectSafe(payload[0] === 1, 'T03-01: byte đầu phải là keyId');
      expectSafe(decryptBytes(payload, ring).equals(plain), 'T03-01: giải mã sai byte');
    }
  });

  it('T03-02 [Hồi quy] bản mã sinh trước khi sửa vẫn đọc được', () => {
    const ring = ringOf(7, [7, Buffer.from(Array.from({ length: 32 }, (_, i) => i))]);
    const payload = Buffer.from(LEGACY_PAYLOAD_HEX, 'hex');
    expectSafe(decryptSecret(payload, ring) === LEGACY_PLAIN, 'T03-02: decryptSecret đọc sai');
    expectSafe(
      decryptBytes(payload, ring).equals(Buffer.from(LEGACY_PLAIN, 'utf8')),
      'T03-02: decryptBytes đọc sai',
    );
  });

  it('T03-03 sửa một byte ở iv, tag, dữ liệu hoặc keyId lạ thì decryptBytes ném lỗi', () => {
    const ring = ringOf(1, [1, randomBytes(32)]);
    const payload = encryptBytes(Buffer.from('noi dung thu nghiem'), ring);
    const cases: [number, number][] = [
      [1, payload[1]! ^ 0x01], // iv
      [13, payload[13]! ^ 0x01], // tag
      [29, payload[29]! ^ 0x01], // dữ liệu
      [0, 99], // keyId không có trong bộ khóa
    ];
    for (const [index, value] of cases) {
      const bad = Buffer.from(payload);
      bad[index] = value;
      expectSafe(
        throwsError(() => decryptBytes(bad, ring)),
        'T03-03: phải ném lỗi khi sửa một byte',
      );
    }
  });

  it('T03-04 đổi khóa hiện tại sang 2 vẫn giải được bản mã của khóa 1', () => {
    const key1 = randomBytes(32);
    const key2 = randomBytes(32);
    const plain = Buffer.from([1, 2, 3, 250]);
    const payload = encryptBytes(plain, ringOf(1, [1, key1], [2, key2]));
    const rotated = ringOf(2, [1, key1], [2, key2]);
    expectSafe(encryptBytes(plain, rotated)[0] === 2, 'T03-04: bản mã mới phải dùng khóa 2');
    expectSafe(decryptBytes(payload, rotated).equals(plain), 'T03-04: không giải được khóa cũ');
  });
});
