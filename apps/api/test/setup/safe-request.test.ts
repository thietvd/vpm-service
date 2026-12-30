import http from 'node:http';
import type { AddressInfo } from 'node:net';
import util from 'node:util';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { expectSafe } from '../../../web/e2e/helpers-core.js';

const EXPECTED_MESSAGE = 'request failed (response withheld)';
const BODY_SENTINEL = 'SYNTH_BODY_MARKER_9481';
const HEADER_SENTINEL = 'SYNTH_HEADER_MARKER_7732';
const COOKIE_SENTINEL = 'SYNTH_COOKIE_MARKER_5519';

function assertSanitizedError(
  caught: unknown,
  opts?: { expectedStatus?: number; expectedCode?: string },
): void {
  expectSafe(caught instanceof Error, 'rejected value must be an Error instance');
  const err = caught as Error & Record<string, unknown>;
  expectSafe(
    err.message === EXPECTED_MESSAGE,
    'error message must match exact fixed withheld message',
  );
  expectSafe(err.cause === undefined && !('cause' in err), 'error must not carry cause');
  expectSafe(
    !('rawResponse' in err || 'headers' in err || 'response' in err || 'text' in err),
    'error must not retain rawResponse, headers, response, or text',
  );
  const inspected = util.inspect(err, { depth: null, showHidden: true });
  expectSafe(
    !inspected.includes(BODY_SENTINEL) &&
      !inspected.includes(HEADER_SENTINEL) &&
      !inspected.includes(COOKIE_SENTINEL),
    'inspected error must not contain body, header, or cookie sentinels',
  );
  if (opts?.expectedStatus !== undefined) {
    expect(err['status']).toBe(opts.expectedStatus);
  } else {
    expect('status' in err).toBe(false);
  }
  if (opts?.expectedCode !== undefined) {
    expect(err['code']).toBe(opts.expectedCode);
  } else {
    expect('code' in err).toBe(false);
  }
}

describe('safe-request Supertest setup', () => {
  let server: http.Server;
  let requestCount = 0;

  beforeAll(async () => {
    // The client asks for `Connection: close`. If the server then destroys the socket, Windows
    // may reset it before the client has read the reply, so the server answers `keep-alive`
    // and lets the client close.
    server = http.createServer((req, res) => {
      requestCount += 1;
      if (req.url === '/broken-json') {
        res.writeHead(200, {
          'Content-Type': 'application/json',
          Connection: 'keep-alive',
          'X-Test-Trace': HEADER_SENTINEL,
          'Set-Cookie': `vpm_session=${COOKIE_SENTINEL}; HttpOnly; Path=/`,
        });
        res.end(`{"secret":"${BODY_SENTINEL}"`);
        return;
      }
      if (req.url === '/secret-json') {
        res.writeHead(200, { 'Content-Type': 'application/json', Connection: 'keep-alive' });
        res.end(JSON.stringify({ secret: BODY_SENTINEL }));
        return;
      }
      if (req.url === '/drop') {
        req.socket.destroy(new Error('drop'));
        return;
      }
      if (req.url === '/ok') {
        res.writeHead(200, {
          'Content-Type': 'application/json',
          Connection: 'keep-alive',
          'X-Ok-Flag': 'yes',
        });
        res.end(JSON.stringify({ ok: true, item: 'alpha' }));
        return;
      }
      res.writeHead(404).end();
    });

    await new Promise<void>((resolve) => {
      server.listen(0, '127.0.0.1', () => resolve());
    });
    const addr = server.address() as AddressInfo | null;
    expect(addr?.port).toBeGreaterThan(0);
  });

  beforeEach(() => {
    requestCount = 0;
  });

  afterAll(async () => {
    server.closeAllConnections();
    await new Promise<void>((resolve, reject) => {
      server.close((err) => (err ? reject(err) : resolve()));
    });
  });

  it('sanitizes truncated JSON errors via await without leaking body, header, cookie, or cause', async () => {
    let caught: unknown;
    try {
      await request(server).get('/broken-json');
    } catch (err) {
      caught = err;
    }

    assertSanitizedError(caught, { expectedStatus: 200 });
    expect(requestCount).toBe(1);
  });

  it('sanitizes errors via .catch() without sending twice', async () => {
    const caughtViaCatch = await request(server)
      .get('/broken-json')
      .catch((err: unknown) => err);
    assertSanitizedError(caughtViaCatch, { expectedStatus: 200 });
    expect(requestCount).toBe(1);
  });

  it('sanitizes errors via Promise.all without sending twice', async () => {
    let caughtViaAll: unknown;
    try {
      await Promise.all([request(server).get('/broken-json')]);
    } catch (err) {
      caughtViaAll = err;
    }
    assertSanitizedError(caughtViaAll, { expectedStatus: 200 });
    expect(requestCount).toBe(1);
  });

  it('sanitizes errors when .then() is called twice on the same request without sending twice', async () => {
    const reqTwice = request(server).get('/broken-json');
    const [err1, err2] = await Promise.all([
      reqTwice.then(
        () => null,
        (err: unknown) => err,
      ),
      reqTwice.then(
        () => null,
        (err: unknown) => err,
      ),
    ]);
    assertSanitizedError(err1, { expectedStatus: 200 });
    assertSanitizedError(err2, { expectedStatus: 200 });
    expect(requestCount).toBe(1);
  });

  it('sanitizes errors via request.agent() without sending twice', async () => {
    let caughtViaAgent: unknown;
    try {
      await request.agent(server).get('/broken-json');
    } catch (err) {
      caughtViaAgent = err;
    }
    assertSanitizedError(caughtViaAgent, { expectedStatus: 200 });
    expect(requestCount).toBe(1);
  });

  it('sanitizes a failed .expect() body assertion that would print the response', async () => {
    const caught: unknown = await request(server)
      .get('/secret-json')
      .expect({ secret: 'other' })
      .then(
        () => null,
        (err: unknown) => err,
      );
    assertSanitizedError(caught);
    expect(requestCount).toBe(1);
  });

  it.each([
    ['text after the errno', { code: `EPIPE ${BODY_SENTINEL}` }],
    ['text before the errno', { code: `${BODY_SENTINEL} EPIPE` }],
    ['non-string code', { code: ['EPIPE'] }],
    ['non-number status', { status: BODY_SENTINEL }],
  ])('drops an unsafe code or status: %#', async (_kind, extra) => {
    const caught: unknown = await request(server)
      .get('/ok')
      .expect(() => Object.assign(new Error(BODY_SENTINEL), extra))
      .then(
        () => null,
        (err: unknown) => err,
      );
    assertSanitizedError(caught);
  });

  it('returns intact response on success and sends exactly one request even if .then() is called twice', async () => {
    const res = await request(server).get('/ok');
    expect(res.status).toBe(200);
    expect(res.headers['x-ok-flag']).toBe('yes');
    expect(res.body).toEqual({ ok: true, item: 'alpha' });
    expect(requestCount).toBe(1);

    requestCount = 0;
    const okReq = request(server).get('/ok');
    const [res1, res2] = await Promise.all([okReq.then((r) => r), okReq.then((r) => r)]);
    expect(res1.status).toBe(200);
    expect(res2.status).toBe(200);
    expect(res1.body).toEqual({ ok: true, item: 'alpha' });
    expect(res2.body).toEqual({ ok: true, item: 'alpha' });
    expect(requestCount).toBe(1);
  });

  it('retains errno code on connection drop while keeping fixed message and no cause', async () => {
    let caught: unknown;
    try {
      await request(server).get('/drop');
    } catch (err) {
      caught = err;
    }

    assertSanitizedError(caught, { expectedCode: 'ECONNRESET' });
    expect(requestCount).toBe(1);
  });

  it('installs the prototype patch only once even when setup is loaded again', async () => {
    const beforeThen: unknown = Object.getOwnPropertyDescriptor(
      request.Test.prototype,
      'then',
    )?.value;
    expect(typeof beforeThen).toBe('function');
    const mod = await import('./safe-request.js');
    mod.installSafeSupertest();
    const afterThen: unknown = Object.getOwnPropertyDescriptor(
      request.Test.prototype,
      'then',
    )?.value;
    expect(afterThen).toBe(beforeThen);
  });
});
