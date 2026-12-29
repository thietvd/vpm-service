import type {
  EmailReviewSummaryQuery,
  ListEmailReviewsQuery,
  SaveEmailReviewInput,
} from '@vpm/shared';
import { describe, expect, it, vi } from 'vitest';
import {
  createHttp,
  getEmailReviewSummary,
  listEmailReviews,
  saveEmailReview,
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

describe('email review endpoints (@vpm/api-client)', () => {
  it('listEmailReviews sends every filter to GET /emails/reviews, omits undefined, and forwards signal', async () => {
    const { http, sent } = setup({ total: 0, items: [] });
    const controller = new AbortController();
    const query: Partial<ListEmailReviewsQuery> = {
      line: 'CRS',
      from: '2026-12-01',
      to: '2026-12-09',
      status: 'STALE',
      page: 2,
      page_size: 10,
    };

    const page = await listEmailReviews(http, query, controller.signal);
    await listEmailReviews(http, { line: 'VTM', status: undefined });
    await listEmailReviews(http);

    expectSame(page, { total: 0, items: [] }, 'returns the page');
    expectSame(
      sent.map(({ url }) => url.pathname),
      Array(3).fill('/api/v1/emails/reviews'),
      'each request goes to /emails/reviews',
    );
    expectSame(
      sent.map(({ url }) => Object.fromEntries(url.searchParams)),
      [
        {
          line: 'CRS',
          from: '2026-12-01',
          to: '2026-12-09',
          status: 'STALE',
          page: '2',
          page_size: '10',
        },
        { line: 'VTM' },
        {},
      ],
      'each request sends only defined filters',
    );
    expect(sent.map(({ init }) => init?.method)).toEqual(['GET', 'GET', 'GET']);
    expect(sent[0]!.init?.signal).toBe(controller.signal);
  });

  it('getEmailReviewSummary sends filters to GET /emails/reviews/summary, omits undefined, and forwards signal', async () => {
    const { http, sent } = setup({ total: 0 });
    const controller = new AbortController();
    const query: Partial<EmailReviewSummaryQuery> = {
      line: 'CDM',
      from: '2026-12-01',
      to: '2026-12-09',
    };

    const summary = await getEmailReviewSummary(http, query, controller.signal);
    await getEmailReviewSummary(http, { line: 'CRS', from: undefined });
    await getEmailReviewSummary(http);

    expectSame(summary, { total: 0 }, 'returns the summary');
    expectSame(
      sent.map(({ url }) => url.pathname),
      Array(3).fill('/api/v1/emails/reviews/summary'),
      'each request goes to /emails/reviews/summary',
    );
    expectSame(
      sent.map(({ url }) => Object.fromEntries(url.searchParams)),
      [
        { line: 'CDM', from: '2026-12-01', to: '2026-12-09' },
        { line: 'CRS' },
        {},
      ],
      'each request sends only defined filters',
    );
    expect(sent.map(({ init }) => init?.method)).toEqual(['GET', 'GET', 'GET']);
    expect(sent[0]!.init?.signal).toBe(controller.signal);
  });

  it('saveEmailReview sends PUT /emails/:id/review with the exact body and returns the item', async () => {
    const responseBody = { reading_hash: 'a'.repeat(64) };
    const { http, sent } = setup(responseBody);
    const input: SaveEmailReviewInput = {
      base_version: 2,
      reading_hash: 'b'.repeat(64),
      correct: {
        reference_no: true,
        equipment: true,
        fault_start_time: true,
        fault_description: true,
        tower: false,
        contact: true,
        lifecycle: true,
      },
      note: 'Ghi chú kiểm tay',
    };

    const saved = await saveEmailReview(http, 42, input);

    expectSame(saved, responseBody, 'returns the saved item');
    expectSame(
      sent.map(({ url, init }) => [init?.method, url.href]),
      [['PUT', 'http://localhost/api/v1/emails/42/review']],
      'uses PUT /emails/:id/review',
    );
    expectSame(sent[0]!.init?.body, JSON.stringify(input), 'sends the exact JSON body');
  });
});
