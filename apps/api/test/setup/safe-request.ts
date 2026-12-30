import request from 'supertest';

const SAFE_REQUEST_INSTALLED = Symbol.for('vpm.api.test.safeSupertestThenInstalled');
const SAFE_REQUEST_PROMISE = Symbol.for('vpm.api.test.safeSupertestPromise');

const SAFE_ERROR_MESSAGE = 'request failed (response withheld)';
const SAFE_ERRNO_RE = /^E[A-Z]+$/;

interface SafeRequestError extends Error {
  code?: string;
  status?: number;
}

interface PatchableTestInstance {
  [SAFE_REQUEST_PROMISE]?: Promise<request.Response>;
}

interface PatchableTestPrototype {
  then: (
    this: PatchableTestInstance,
    onFulfilled?: ((value: request.Response) => unknown) | null,
    onRejected?: ((reason: unknown) => unknown) | null,
  ) => Promise<unknown>;
  [SAFE_REQUEST_INSTALLED]?: boolean;
}

function sanitizeSupertestError(err: unknown): SafeRequestError {
  const safeErr: SafeRequestError = new Error(SAFE_ERROR_MESSAGE);
  if (typeof err === 'object' && err !== null) {
    const record = err as Record<string, unknown>;
    if (typeof record['code'] === 'string' && SAFE_ERRNO_RE.test(record['code'])) {
      safeErr.code = record['code'];
    }
    if (typeof record['status'] === 'number' && Number.isFinite(record['status'])) {
      safeErr.status = record['status'];
    }
  }
  return safeErr;
}

export function installSafeSupertest(): void {
  const proto = request.Test.prototype as unknown as PatchableTestPrototype;
  if (proto[SAFE_REQUEST_INSTALLED] === true) {
    return;
  }

  const originalThen = proto.then;
  proto.then = function safeThen(
    this: PatchableTestInstance,
    onFulfilled?: ((value: request.Response) => unknown) | null,
    onRejected?: ((reason: unknown) => unknown) | null,
  ): Promise<unknown> {
    let safePromise = this[SAFE_REQUEST_PROMISE];
    if (!safePromise) {
      safePromise = Promise.resolve(
        originalThen.call(this, undefined, (err: unknown) => {
          throw sanitizeSupertestError(err);
        }),
      ) as Promise<request.Response>;
      this[SAFE_REQUEST_PROMISE] = safePromise;
    }
    return safePromise.then(onFulfilled, onRejected);
  };

  Object.defineProperty(proto, SAFE_REQUEST_INSTALLED, {
    value: true,
    configurable: false,
    enumerable: false,
    writable: false,
  });
}

installSafeSupertest();
