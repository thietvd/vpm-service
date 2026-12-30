import { parseOptions } from '@node-rs/argon2';
import { describe, expect, it } from 'vitest';
import { expectSafe } from '../../../web/e2e/helpers-core.js';
import {
  checkPasswordPolicy,
  generateTempPassword,
  hashPassword,
  verifyPassword,
  withArgon2Slot,
} from '../../src/modules/m1-platform/core/password.js';
import { expectSafeEqual } from '../../../web/test/helpers/safe-expect.js';

describe('password policy, Argon2id hashing and temp password generation', () => {
  it('enforces length 12..128 in Unicode characters after NFC normalization', () => {
    expect(checkPasswordPolicy('12345678901', 'user1')).toBe('TOO_SHORT');
    expect(checkPasswordPolicy('MậtKhẩuĐúng!', 'user1')).toBeNull();
    expect(checkPasswordPolicy('a'.repeat(128), 'user1')).toBeNull();
    expect(checkPasswordPolicy('a'.repeat(129), 'user1')).toBe('TOO_LONG');

    // 11 NFD Vietnamese characters have 33 code points before NFC, but 11 after NFC -> TOO_SHORT
    const elevenNfd = 'ấ'.normalize('NFD').repeat(11);
    expect(elevenNfd.length).toBeGreaterThan(12);
    expect(checkPasswordPolicy(elevenNfd, 'user1')).toBe('TOO_SHORT');

    // 128 NFD Vietnamese characters have 384 code points before NFC, but 128 after NFC -> valid
    const maxNfd = 'ấ'.normalize('NFD').repeat(128);
    expect(maxNfd.length).toBeGreaterThan(128);
    expect(checkPasswordPolicy(maxNfd, 'user1')).toBeNull();

    // 11 surrogate-pair emojis have UTF-16 .length === 22, but 11 Unicode code points -> TOO_SHORT
    const elevenEmojis = '🔑'.repeat(11);
    expect(elevenEmojis.length).toBe(22);
    expect(checkPasswordPolicy(elevenEmojis, 'user1')).toBe('TOO_SHORT');
    expect(checkPasswordPolicy('🔑'.repeat(12), 'user1')).toBeNull();
  });

  it('rejects passwords matching username case-insensitively and across NFC/NFD', () => {
    expect(checkPasswordPolicy('Admin.Example', 'admin.example')).toBe('SAME_AS_USERNAME');
    expect(checkPasswordPolicy('Admin.Example', '  ADMIN.EXAMPLE  ')).toBe('SAME_AS_USERNAME');
    expect(
      checkPasswordPolicy('Nguyễn.QuảnTrị'.normalize('NFD'), 'nguyễn.quảntrị'.normalize('NFC')),
    ).toBe('SAME_AS_USERNAME');
  });

  it('hashes with Argon2id (m=19456, t=2, p=1) and verifies across NFC/NFD', async () => {
    const plainNfc = 'MậtKhẩuViệtNam#2026'.normalize('NFC');
    const plainNfd = 'MậtKhẩuViệtNam#2026'.normalize('NFD');
    expectSafe(plainNfc !== plainNfd, 'NFC and NFD test passwords must differ before hashing');

    const h1 = await hashPassword(plainNfc);
    const h2 = await hashPassword(plainNfc);
    expectSafe(h1 !== h2, 'hashPassword must produce distinct Argon2id hashes per call');
    expect(h1.startsWith('$argon2id$')).toBe(true);

    const parsed = parseOptions(h1);
    expect(parsed.memoryCost).toBe(19456);
    expect(parsed.timeCost).toBe(2);
    expect(parsed.parallelism).toBe(1);
    expect(parsed.saltLen).toBeGreaterThanOrEqual(16);

    expect(await verifyPassword(h1, plainNfc)).toBe(true);
    expect(await verifyPassword(h1, plainNfd)).toBe(true);
    expect(await verifyPassword(h1, 'MậtKhẩuSai#2026')).toBe(false);
    expect(await verifyPassword('not-a-valid-phc-hash', plainNfc)).toBe(false);
  });

  it('caps concurrent Argon2 slot execution strictly at 4 and queues excess callers in FIFO order (K5)', async () => {
    let active = 0;
    let maxObservedActive = 0;
    const startOrder: number[] = [];
    const releaseFirstBatch: Array<() => void> = [];

    const tasks = Array.from({ length: 10 }, (_, idx) =>
      withArgon2Slot(async () => {
        active += 1;
        if (active > maxObservedActive) {
          maxObservedActive = active;
        }
        startOrder.push(idx);
        await new Promise<void>((resolve) => {
          releaseFirstBatch.push(resolve);
        });
        active -= 1;
        return idx;
      }),
    );

    // Yield microtasks so the first wave enters the semaphore
    await Promise.resolve();
    expect(active).toBe(4);
    expect(maxObservedActive).toBe(4);
    expectSafeEqual(
      startOrder,
      [0, 1, 2, 3],
      'startOrder must match the expected value (value withheld)',
    );

    // Release tasks one by one and confirm concurrency never exceeds 4
    while (releaseFirstBatch.length > 0) {
      const nextRelease = releaseFirstBatch.shift();
      nextRelease?.();
      await Promise.resolve();
      await Promise.resolve();
      expect(active).toBeLessThanOrEqual(4);
    }

    const results = await Promise.all(tasks);
    expect(maxObservedActive).toBe(4);
    expectSafeEqual(
      startOrder,
      [0, 1, 2, 3, 4, 5, 6, 7, 8, 9],
      'startOrder must match the expected value (value withheld)',
    );
    expectSafeEqual(
      results,
      [0, 1, 2, 3, 4, 5, 6, 7, 8, 9],
      'results must match the expected value (value withheld)',
    );

    const inputs = Array.from({ length: 8 }, (_, idx) => `ConcurrentPw#${idx}_Valid!`);
    const hashes = await Promise.all(inputs.map((pw) => hashPassword(pw)));
    expectSafe(hashes.length === 8, 'concurrent hashPassword batch must return 8 hashes');
    const verifications = await Promise.all(
      hashes.map((h, idx) => verifyPassword(h, inputs[idx] ?? '')),
    );
    expectSafeEqual(
      verifications,
      [true, true, true, true, true, true, true, true],
      'verifications must match the expected value (value withheld)',
    );
  });

  it('never exceeds 4 concurrent Argon2 slots across 20 tasks even when new tasks barge in on release', async () => {
    let active = 0;
    let maxObservedActive = 0;
    const releases: Array<() => void> = [];

    const runSlot = (id: number) =>
      withArgon2Slot(async () => {
        active += 1;
        if (active > maxObservedActive) {
          maxObservedActive = active;
        }
        await new Promise<void>((resolve) => {
          releases.push(resolve);
        });
        active -= 1;
        return id;
      });

    const tasks: Array<Promise<number>> = [];
    for (let i = 0; i < 16; i += 1) {
      tasks.push(runSlot(i));
    }

    await Promise.resolve();
    expect(active).toBe(4);

    // Barge 4 extra tasks right as slots release (between finally and queued waiter resume)
    let bargeId = 16;
    while (releases.length > 0 || bargeId < 20) {
      const release = releases.shift();
      if (release) {
        release();
        if (bargeId < 20) {
          const nextId = bargeId;
          bargeId += 1;
          void Promise.resolve().then(() =>
            Promise.resolve().then(() => {
              tasks.push(runSlot(nextId));
            }),
          );
        }
      }
      await new Promise<void>((resolve) => setImmediate(resolve));
    }

    const results = await Promise.all(tasks);
    expect(results.length).toBe(20);
    expect(maxObservedActive).toBe(4);
  });

  it('generates 16-character Base58 temporary passwords that pass password policy', () => {
    const base58Re = /^[1-9A-HJ-NP-Za-km-z]{16}$/;
    const samples = new Set<string>();
    for (let i = 0; i < 30; i += 1) {
      const temp = generateTempPassword();
      expectSafe(temp.length === 16, 'generated temp password must be 16 characters long');
      expectSafe(base58Re.test(temp), 'generated temp password must match Base58 charset');
      expect(checkPasswordPolicy(temp, 'admin.example')).toBeNull();
      samples.add(temp);
    }
    expect(samples.size).toBe(30);
  });
});
