import type { AuditLogDto, ListAuditQuery, Page } from '@vpm/shared';
import { describe, expect, it, vi } from 'vitest';
import { expectSafe } from '../../../apps/web/e2e/helpers-core.js';
import { expectSafeEqual } from '../../../apps/web/test/helpers/safe-expect.js';
import { ApiRequestError, createHttp, listAudit } from '../src/index.js';

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

function inputToUrl(input: string | URL | Request): string {
  if (typeof input === 'string') {
    return input;
  }
  return input instanceof URL ? input.href : input.url;
}

describe('audit endpoints (@vpm/api-client)', () => {
  it('listAudit calls GET /audit with query params, preserves 0 and leading zeros, omits undefined, and forwards AbortSignal', async () => {
    const calls: Array<{ url: string; init: RequestInit | undefined }> = [];
    const payload: Page<AuditLogDto> = {
      total: 2,
      items: [
        {
          id: 102,
          entity: 'user',
          entity_id: '0042',
          field: 'username',
          old_value: '***',
          new_value: 'normal.user',
          user_id: 7,
          at: '2026-12-19T09:30:00+07:00',
          source: 'WEB',
        },
        {
          id: 101,
          entity: 'equipment',
          entity_id: '55',
          field: null,
          old_value: null,
          new_value: null,
          user_id: null,
          at: '2026-12-19T08:00:00+07:00',
          source: 'SYSTEM',
        },
      ],
    };

    const fetchMock = vi.fn<typeof fetch>((input, init) => {
      calls.push({ url: inputToUrl(input), init });
      return Promise.resolve(jsonResponse(payload));
    });

    const http = createHttp({ baseUrl: 'http://localhost/api/v1', fetchImpl: fetchMock });
    const controller = new AbortController();
    const query: Partial<ListAuditQuery> = {
      entity: 'user',
      entity_id: '0042',
      user_id: 0,
      from: '2026-12-01',
      to: undefined,
      page: 2,
      page_size: 50,
    };

    const res = await listAudit(http, query, controller.signal);

    expectSafeEqual(res, payload, 'Phản hồi GET /audit phải khớp dữ liệu kỳ vọng');
    expectSafe(res.items[0]?.old_value === '***', 'Giá trị old_value phải giữ nguyên dấu che');
    expectSafe(res.items[1]?.old_value === null, 'Giá trị old_value rỗng phải là null');
    expect(res.items[1]?.user_id).toBeNull();
    expect(calls).toHaveLength(1);

    const parsed = new URL(calls[0]!.url);
    expect(parsed.pathname).toBe('/api/v1/audit');
    expect(parsed.searchParams.get('entity')).toBe('user');
    expect(parsed.searchParams.get('entity_id')).toBe('0042');
    expect(parsed.searchParams.get('user_id')).toBe('0');
    expect(parsed.searchParams.get('from')).toBe('2026-12-01');
    expect(parsed.searchParams.has('to')).toBe(false);
    expect(parsed.searchParams.get('page')).toBe('2');
    expect(parsed.searchParams.get('page_size')).toBe('50');
    expect(calls[0]?.init?.method).toBe('GET');
    expect(calls[0]?.init?.credentials).toBe('include');
    expect(calls[0]?.init?.signal).toBe(controller.signal);

    await listAudit(http);
    expect(calls[1]?.url).toBe('http://localhost/api/v1/audit');
  });

  it('listAudit surfaces 422 AUDIT_RANGE_INVALID with field details and 403 FORBIDDEN', async () => {
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        jsonResponse(
          {
            code: 'AUDIT_RANGE_INVALID',
            message: 'from must be less than or equal to to',
            details: { field: 'to' },
          },
          422,
        ),
      )
      .mockResolvedValueOnce(
        jsonResponse({ code: 'FORBIDDEN', message: 'Insufficient permissions' }, 403),
      );

    const http = createHttp({ baseUrl: 'http://localhost/api/v1', fetchImpl: fetchMock });

    await expect(listAudit(http, { from: '2026-12-19', to: '2026-12-01' })).rejects.toMatchObject({
      status: 422,
      code: 'AUDIT_RANGE_INVALID',
      details: { field: 'to' },
    });

    let caught: unknown;
    try {
      await listAudit(http);
    } catch (err) {
      caught = err;
    }
    expect(caught).toBeInstanceOf(ApiRequestError);
    expect((caught as ApiRequestError).status).toBe(403);
    expect((caught as ApiRequestError).code).toBe('FORBIDDEN');
  });
});
