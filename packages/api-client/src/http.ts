import type { ApiErrorBody } from '@vpm/shared';
import { ApiRequestError } from './errors.js';

export type HttpMethod = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';

export type QueryValue = string | number | boolean | readonly (string | number)[] | undefined;

export interface RequestOptions {
  query?: Record<string, QueryValue>;
  /** `FormData` thì gửi nguyên, còn lại gửi JSON. */
  body?: unknown;
  signal?: AbortSignal;
  idempotencyKey?: string;
  authProbe?: boolean;
  /** Mặc định `json`. Lỗi luôn đọc theo JSON, kể cả khi tải tệp. */
  responseType?: 'json' | 'blob';
}

export interface Http {
  request<T>(method: HttpMethod, path: string, opts?: RequestOptions): Promise<T>;
  setCsrfToken(t: string | null): void;
  onUnauthorized(cb: () => void): () => void;
  onForbidden(cb: (error: ApiRequestError) => void): () => void;
}

export interface CreateHttpOptions {
  baseUrl: string;
  fetchImpl?: typeof fetch;
  isUserActive?: () => boolean;
}

const WRITE_METHODS = new Set<HttpMethod>(['POST', 'PUT', 'PATCH', 'DELETE']);
const FORBIDDEN_NOTIFY_CODES = new Set<string>(['FORBIDDEN', 'PASSWORD_CHANGE_REQUIRED']);

function buildUrl(baseUrl: string, path: string, query?: Record<string, QueryValue>): string {
  const normalizedBase = baseUrl.replace(/\/+$/, '');
  const normalizedPath = path.startsWith('/') ? path : `/${path}`;
  let url = `${normalizedBase}${normalizedPath}`;

  if (query) {
    const params = new URLSearchParams();
    for (const [key, value] of Object.entries(query)) {
      if (value === undefined) {
        continue;
      }
      if (Array.isArray(value)) {
        for (const item of value) {
          params.append(key, String(item));
        }
      } else {
        params.append(key, String(value));
      }
    }
    const qs = params.toString();
    if (qs.length > 0) {
      url += `?${qs}`;
    }
  }

  return url;
}

function isApiErrorBody(value: unknown): value is ApiErrorBody {
  if (typeof value !== 'object' || value === null) {
    return false;
  }
  const obj = value as Record<string, unknown>;
  return typeof obj['code'] === 'string' && typeof obj['message'] === 'string';
}

export function createHttp(opts: CreateHttpOptions): Http {
  const fetchFn =
    opts.fetchImpl ?? ((...args: Parameters<typeof fetch>) => globalThis.fetch(...args));
  let csrfToken: string | null = null;
  let sessionGeneration = 0;
  const unauthorizedListeners = new Set<() => void>();
  const forbiddenListeners = new Set<(error: ApiRequestError) => void>();

  return {
    setCsrfToken(token: string | null): void {
      csrfToken = token;
      sessionGeneration += 1;
    },

    onUnauthorized(cb: () => void): () => void {
      unauthorizedListeners.add(cb);
      return () => {
        unauthorizedListeners.delete(cb);
      };
    },

    onForbidden(cb: (error: ApiRequestError) => void): () => void {
      forbiddenListeners.add(cb);
      return () => {
        forbiddenListeners.delete(cb);
      };
    },

    async request<T>(method: HttpMethod, path: string, reqOpts?: RequestOptions): Promise<T> {
      const requestGeneration = sessionGeneration;
      const normalizedPath = path.startsWith('/') ? path : `/${path}`;
      const isPublicLogin = method === 'POST' && normalizedPath === '/auth/login';
      const url = buildUrl(opts.baseUrl, normalizedPath, reqOpts?.query);
      const headers = new Headers();
      const formData = reqOpts?.body instanceof FormData ? reqOpts.body : null;

      // FormData thì trình duyệt tự đặt Content-Type kèm boundary.
      if (reqOpts?.body !== undefined && formData === null) {
        headers.set('Content-Type', 'application/json');
      }
      if (reqOpts?.idempotencyKey !== undefined) {
        headers.set('Idempotency-Key', reqOpts.idempotencyKey);
      }
      if (WRITE_METHODS.has(method) && csrfToken !== null && !isPublicLogin) {
        headers.set('X-CSRF-Token', csrfToken);
      }
      if (method === 'GET' && opts.isUserActive?.() === false) {
        headers.set('X-VPM-Background', '1');
      }

      const init: RequestInit = {
        method,
        credentials: 'include',
        headers,
      };
      if (formData !== null) {
        init.body = formData;
      } else if (reqOpts?.body !== undefined) {
        init.body = JSON.stringify(reqOpts.body);
      }
      if (reqOpts?.signal !== undefined) {
        init.signal = reqOpts.signal;
      }

      const response = await fetchFn(url, init);

      if (
        response.status === 401 &&
        !reqOpts?.authProbe &&
        requestGeneration === sessionGeneration
      ) {
        for (const listener of [...unauthorizedListeners]) {
          listener();
        }
      }

      if (!response.ok) {
        let parsed: unknown;
        try {
          parsed = await response.json();
        } catch {
          parsed = null;
        }
        const apiError = isApiErrorBody(parsed)
          ? new ApiRequestError(response.status, parsed.code, parsed.message, parsed.details)
          : new ApiRequestError(
              response.status,
              'INTERNAL_ERROR',
              response.statusText || 'Internal error',
            );

        if (
          apiError.status === 403 &&
          FORBIDDEN_NOTIFY_CODES.has(apiError.code) &&
          !reqOpts?.authProbe &&
          requestGeneration === sessionGeneration
        ) {
          for (const listener of [...forbiddenListeners]) {
            listener(apiError);
          }
        }

        throw apiError;
      }

      if (response.status === 204) {
        return undefined as T;
      }

      if (reqOpts?.responseType === 'blob') {
        return (await response.blob()) as T;
      }

      return (await response.json()) as T;
    },
  };
}
