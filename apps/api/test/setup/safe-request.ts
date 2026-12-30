import request from 'supertest';

const SAFE_REQUEST_INSTALLED = Symbol.for('vpm.api.test.safeSupertestThenInstalled');

const SAFE_ERROR_MESSAGE = 'request failed (response withheld)';
const SAFE_ERRNO_RE = /^E[A-Z]+$/;

interface SafeRequestError extends Error {
  code?: string;
  status?: number;
}

interface PatchableTestPrototype {
  then: (
    this: unknown,
    onFulfilled?: ((value: request.Response) => unknown) | null,
    onRejected?: ((reason: unknown) => unknown) | null,
  ) => Promise<unknown>;
  [SAFE_REQUEST_INSTALLED]?: boolean;
}

/** A SuperAgent error holds the response body and headers; only `code` and `status` survive. */
function sanitizeSupertestError(err: unknown): SafeRequestError {
  const safeErr: SafeRequestError = new Error(SAFE_ERROR_MESSAGE);
  const record = Object(err) as Record<string, unknown>;
  if (typeof record['code'] === 'string' && SAFE_ERRNO_RE.test(record['code'])) {
    safeErr.code = record['code'];
  }
  if (typeof record['status'] === 'number') {
    safeErr.status = record['status'];
  }
  return safeErr;
}

export function installSafeSupertest(): void {
  const proto = request.Test.prototype as unknown as PatchableTestPrototype;
  if (proto[SAFE_REQUEST_INSTALLED] === true) {
    return;
  }

  const originalThen = proto.then;
  // `await`, `.catch` and `Promise.all` all go through `then`. SuperAgent caches the promise
  // behind it, so calling the original again never sends the request twice.
  proto.then = function safeThen(
    this: unknown,
    onFulfilled?: ((value: request.Response) => unknown) | null,
    onRejected?: ((reason: unknown) => unknown) | null,
  ): Promise<unknown> {
    return originalThen
      .call(this, undefined, (err: unknown) => {
        throw sanitizeSupertestError(err);
      })
      .then(onFulfilled, onRejected);
  };

  Object.defineProperty(proto, SAFE_REQUEST_INSTALLED, {
    value: true,
    configurable: false,
    enumerable: false,
    writable: false,
  });
}

installSafeSupertest();
