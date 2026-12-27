import type { ListEmailMessagesQuery, UpdateEmailManualInput } from '@vpm/shared';
import { describe, expect, it, vi } from 'vitest';
import {
  createHttp,
  getEmailMessage,
  getEmailSource,
  ignoreEmail,
  listEmailMessages,
  listEmailQueue,
  reprocessEmail,
  updateEmailManual,
  type Http,
} from '../src/index.js';

interface SentRequest {
  url: URL;
  init: RequestInit | undefined;
}

function inputToUrl(input: string | URL | Request): string {
  if (typeof input === 'string') {
    return input;
  }
  return input instanceof URL ? input.href : input.url;
}

function setup(body: unknown): { http: Http; sent: SentRequest[] } {
  const sent: SentRequest[] = [];
  const fetchMock = vi.fn<typeof fetch>((input, init) => {
    sent.push({ url: new URL(inputToUrl(input)), init });
    return Promise.resolve(
      new Response(JSON.stringify(body), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      }),
    );
  });
  return {
    http: createHttp({ baseUrl: 'http://localhost/api/v1', fetchImpl: fetchMock }),
    sent,
  };
}

describe('mailbox endpoints (@vpm/api-client)', () => {
  it('listEmailMessages sends every filter to GET /emails, omits undefined, and forwards the signal', async () => {
    const { http, sent } = setup({ total: 0, items: [] });
    const controller = new AbortController();
    const query: Partial<ListEmailMessagesQuery> = {
      state: 'HANG_DOI_TAY',
      reason: 'KHONG_KHOP_MAU',
      lifecycle: 'TMS_KHONG_KHOP',
      customer_id: 7,
      q: 'Máy & trạm',
      received_from: '2026-12-01',
      received_to: '2026-12-27',
      page: 2,
      page_size: 50,
    };

    await listEmailMessages(http, query, controller.signal);
    await listEmailMessages(http, { state: 'LOI', reason: undefined });
    await listEmailMessages(http);

    expect(sent.map(({ url }) => url.pathname)).toEqual([
      '/api/v1/emails',
      '/api/v1/emails',
      '/api/v1/emails',
    ]);
    expect(Object.fromEntries(sent[0]!.url.searchParams)).toEqual({
      state: 'HANG_DOI_TAY',
      reason: 'KHONG_KHOP_MAU',
      lifecycle: 'TMS_KHONG_KHOP',
      customer_id: '7',
      q: 'Máy & trạm',
      received_from: '2026-12-01',
      received_to: '2026-12-27',
      page: '2',
      page_size: '50',
    });
    expect(Object.fromEntries(sent[1]!.url.searchParams)).toEqual({ state: 'LOI' });
    expect(sent[2]!.url.search).toBe('');
    expect(sent[0]!.init?.method).toBe('GET');
    expect(sent[0]!.init?.signal).toBe(controller.signal);
  });

  it('getEmailMessage and getEmailSource read one mail and forward the signal', async () => {
    const { http, sent } = setup({});
    const controller = new AbortController();

    await getEmailMessage(http, 12, controller.signal);
    await getEmailSource(http, 12, controller.signal);

    expect(sent.map(({ url }) => url.href)).toEqual([
      'http://localhost/api/v1/emails/12',
      'http://localhost/api/v1/emails/12/source',
    ]);
    expect(sent.map(({ init }) => init?.method)).toEqual(['GET', 'GET']);
    expect(sent.every(({ init }) => init?.signal === controller.signal)).toBe(true);
  });

  it('listEmailQueue sends every filter to GET /emails/queue, keeps handled=false, and forwards the signal', async () => {
    const { http, sent } = setup({ total: 0, items: [] });
    const controller = new AbortController();
    await listEmailQueue(
      http,
      { handled: true, reason: 'NHIEU_THIET_BI', q: 'Máy & trạm', page: 2, page_size: 50 },
      controller.signal,
    );
    await listEmailQueue(http, { handled: false, reason: undefined });
    await listEmailQueue(http);

    expect(sent.map(({ url }) => url.pathname)).toEqual(Array(3).fill('/api/v1/emails/queue'));
    expect(sent.map(({ url }) => Object.fromEntries(url.searchParams))).toEqual([
      { handled: 'true', reason: 'NHIEU_THIET_BI', q: 'Máy & trạm', page: '2', page_size: '50' },
      { handled: 'false' },
      {},
    ]);
    expect(sent[0]!.init?.method).toBe('GET');
    expect(sent[0]!.init?.signal).toBe(controller.signal);
  });

  it('T06-02: the three commands send the right method, path and body', async () => {
    const { http, sent } = setup({ email: null });
    const manual: UpdateEmailManualInput = {
      base_version: 3,
      equipment_id: 9,
      reference_no: null,
      fault_start_time: '2026-12-21T09:00:00+07:00',
      fault_description: null,
      tower: 'LEFT',
      contact_name: null,
      contact_phone: null,
    };
    const ignore = { base_version: 3, note: 'Thư thử' };

    expect(await updateEmailManual(http, 12, manual)).toEqual({ email: null });
    await ignoreEmail(http, 12, ignore);
    await reprocessEmail(http, 12);

    expect(sent.map(({ url, init }) => [init?.method, url.href, init?.body])).toEqual([
      ['PUT', 'http://localhost/api/v1/emails/12/manual', JSON.stringify(manual)],
      ['POST', 'http://localhost/api/v1/emails/12/ignore', JSON.stringify(ignore)],
      ['POST', 'http://localhost/api/v1/emails/12/reprocess', undefined],
    ]);
  });
});
