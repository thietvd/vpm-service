import type { ListEmailMessagesQuery, UpdateEmailManualInput } from '@vpm/shared';
import { describe, expect, it, vi } from 'vitest';
import {
  createHttp,
  getEmailHealth,
  getEmailMessage,
  getEmailQueueAlert,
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

/** A failed `toEqual` prints both sides, and these hold what people wrote or searched for. */
function expectSame(actual: unknown, expected: unknown, message: string): void {
  let isSame = true;
  try {
    expect(actual).toEqual(expected);
  } catch {
    isSame = false;
  }
  expect(isSame, message).toBe(true);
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

    expectSame(
      sent.map(({ url }) => url.pathname),
      Array(3).fill('/api/v1/emails'),
      'each request goes to the list',
    );
    expectSame(
      sent.map(({ url }) => Object.fromEntries(url.searchParams)),
      [
        {
          state: 'HANG_DOI_TAY',
          reason: 'KHONG_KHOP_MAU',
          lifecycle: 'TMS_KHONG_KHOP',
          customer_id: '7',
          q: 'Máy & trạm',
          received_from: '2026-12-01',
          received_to: '2026-12-27',
          page: '2',
          page_size: '50',
        },
        { state: 'LOI' },
        {},
      ],
      'each request sends exactly its filters',
    );
    expect(sent[0]!.init?.method).toBe('GET');
    expect(sent[0]!.init?.signal).toBe(controller.signal);
  });

  it('getEmailMessage and getEmailSource read one mail and forward the signal', async () => {
    const { http, sent } = setup({});
    const controller = new AbortController();

    await getEmailMessage(http, 12, controller.signal);
    await getEmailSource(http, 12, controller.signal);

    expectSame(
      sent.map(({ url }) => url.href),
      ['http://localhost/api/v1/emails/12', 'http://localhost/api/v1/emails/12/source'],
      'each request goes to its own URL',
    );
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

    expectSame(
      sent.map(({ url }) => url.pathname),
      Array(3).fill('/api/v1/emails/queue'),
      'each request goes to the queue',
    );
    expectSame(
      sent.map(({ url }) => Object.fromEntries(url.searchParams)),
      [
        { handled: 'true', reason: 'NHIEU_THIET_BI', q: 'Máy & trạm', page: '2', page_size: '50' },
        { handled: 'false' },
        {},
      ],
      'each request sends exactly its filters',
    );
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

    expectSame(await updateEmailManual(http, 12, manual), { email: null }, 'returns the answer');
    await ignoreEmail(http, 12, ignore);
    await reprocessEmail(http, 12);

    expectSame(
      sent.map(({ url, init }) => [init?.method, url.href]),
      [
        ['PUT', 'http://localhost/api/v1/emails/12/manual'],
        ['POST', 'http://localhost/api/v1/emails/12/ignore'],
        ['POST', 'http://localhost/api/v1/emails/12/reprocess'],
      ],
      'each command goes to its own URL',
    );
    expectSame(
      sent.map(({ init }) => init?.body),
      [JSON.stringify(manual), JSON.stringify(ignore), undefined],
      'each command sends exactly its body',
    );
  });

  it('getEmailHealth reads GET /emails/health and forwards the signal', async () => {
    const sampleConnection = {
      status: 'NOT_CONFIGURED' as const,
      last_success_at: null,
      last_error: null,
      last_error_at: null,
      failure_count: 0,
    };
    const { http, sent } = setup({ connection: sampleConnection });
    const controller = new AbortController();

    const health = await getEmailHealth(http, controller.signal);
    await getEmailHealth(http);

    expect(health.connection).toEqual(sampleConnection);
    expect(sent.map(({ url, init }) => `${init?.method} ${url.href}`)).toEqual([
      'GET http://localhost/api/v1/emails/health',
      'GET http://localhost/api/v1/emails/health',
    ]);
    expect(sent[0]!.init?.signal).toBe(controller.signal);
  });

  it('getEmailQueueAlert reads GET /emails/queue/alert and forwards the signal', async () => {
    const sampleAlert = {
      waiting: 3,
      over_count: false,
      longest_wait_ms: 900_000,
      over_wait: false,
      max_waiting: 10,
      wait_minutes: 15,
    };
    const { http, sent } = setup(sampleAlert);
    const controller = new AbortController();

    const alert = await getEmailQueueAlert(http, controller.signal);
    await getEmailQueueAlert(http);

    expect(alert).toEqual(sampleAlert);
    expect(sent.map(({ url, init }) => `${init?.method} ${url.href}`)).toEqual([
      'GET http://localhost/api/v1/emails/queue/alert',
      'GET http://localhost/api/v1/emails/queue/alert',
    ]);
    expect(sent[0]!.init?.signal).toBe(controller.signal);
  });
});
