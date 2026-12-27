import { isDeepStrictEqual } from 'node:util';
import type { UpdateEmailTemplateInput } from '@vpm/shared';
import { describe, expect, it, vi } from 'vitest';
import { expectSafe } from '../../../apps/web/e2e/helpers-core.js';
import {
  createHttp,
  getEmailTemplate,
  listEmailTemplates,
  reprocessTemplateEmails,
  setEmailTemplateMode,
  updateEmailTemplate,
  type Http,
} from '../src/index.js';

interface SentRequest {
  path: string;
  method: string | undefined;
  body: unknown;
  signal: AbortSignal | null | undefined;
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
    const { pathname, search } = new URL(inputToUrl(input));
    sent.push({
      path: `${pathname}${search}`,
      method: init?.method,
      body: typeof init?.body === 'string' ? (JSON.parse(init.body) as unknown) : null,
      signal: init?.signal,
    });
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

const UPDATE: UpdateEmailTemplateInput = {
  base_version: 3,
  name: 'Sample template',
  senders: ['sender@example.com'],
  columns: {
    terminal_no: 'C1',
    atm_name: 'C2',
    reference_no: 'C3',
    contacts: 'C4',
    step: 'C5',
    fault_start_time: 'C6',
    fault_description: 'C7',
    tower: 'C8',
    address: 'C9',
  },
  require_dmarc_pass: true,
  repeat_window_hours: 24,
};

describe('email template endpoints (@vpm/api-client)', () => {
  it('reads the list and one template, and forwards the signal', async () => {
    const { http, sent } = setup([]);
    const { signal } = new AbortController();

    await listEmailTemplates(http, signal);
    await getEmailTemplate(http, 12, signal);

    expect(sent.map(({ method, path }) => `${method} ${path}`)).toEqual([
      'GET /api/v1/emails/templates',
      'GET /api/v1/emails/templates/12',
    ]);
    expect(sent.every((request) => request.signal === signal)).toBe(true);
  });

  it('sends the three commands with the whole input as the body', async () => {
    const { http, sent } = setup({ queued: 4 });

    await updateEmailTemplate(http, 12, UPDATE);
    await setEmailTemplateMode(http, 12, { base_version: 3, mode: 'OFF' });
    const result = await reprocessTemplateEmails(http, 12, {
      from: '2026-12-01',
      to: '2026-12-27',
    });

    expect(sent.map(({ method, path }) => `${method} ${path}`)).toEqual([
      'PUT /api/v1/emails/templates/12',
      'PUT /api/v1/emails/templates/12/mode',
      'POST /api/v1/emails/templates/12/reprocess',
    ]);
    const bodies = sent.map(({ body }) => body);
    expectSafe(isDeepStrictEqual(bodies[0], UPDATE), 'Thân lưu mẫu phải đúng');
    expectSafe(
      isDeepStrictEqual(bodies[1], { base_version: 3, mode: 'OFF' }),
      'Thân đổi chế độ phải đúng',
    );
    expectSafe(
      isDeepStrictEqual(bodies[2], { from: '2026-12-01', to: '2026-12-27' }),
      'Thân chạy lại thư phải đúng',
    );
    expect(result.queued).toBe(4);
  });
});
