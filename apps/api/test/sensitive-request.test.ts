import { describe, expect, it } from 'vitest';
import { awaitSensitiveRequest } from './helpers/writer-verification.js';

describe('awaitSensitiveRequest', () => {
  it('returns the response unchanged when the request succeeds', async () => {
    const res = { status: 200, body: { ok: true } };
    await expect(awaitSensitiveRequest('GET thing', Promise.resolve(res))).resolves.toBe(res);
  });

  it('replaces a SuperAgent-style error carrying the raw response with a label-only error', async () => {
    const leaky = Object.assign(new Error('Unexpected token in JSON at bios-secret-1'), {
      rawResponse: '{"bios_password":"bios-secret-1"',
      headers: { 'set-cookie': ['vpm_session=token-secret-1'] },
      response: { text: 'bios-secret-1' },
    });

    let caught: unknown;
    try {
      await awaitSensitiveRequest('GET bios-password', Promise.reject(leaky));
    } catch (err) {
      caught = err;
    }

    expect(caught instanceof Error).toBe(true);
    const err = caught as Error & Record<string, unknown>;
    expect(err.message === 'GET bios-password: request failed (response withheld)').toBe(true);
    expect(err.cause === undefined).toBe(true);
    expect('rawResponse' in err || 'headers' in err || 'response' in err).toBe(false);
    // Nothing from the original error survives anywhere on the new error, stack included.
    const everything = `${err.message}\n${err.stack ?? ''}\n${JSON.stringify(err)}`;
    expect(everything.includes('secret-1')).toBe(false);
  });
});
