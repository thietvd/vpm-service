import { MantineProvider } from '@mantine/core';
import { ApiRequestError } from '@vpm/api-client';
import type { CustomerDto, Page, Permission, SlaConfigDto } from '@vpm/shared';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { I18nextProvider } from 'react-i18next';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { expectSafe } from '../../../e2e/helpers-core';
import { createDeferred } from '../../../test/helpers/deferred';
import { mockMediaWidth, type MockMediaController } from '../../../test/helpers/media';
import { createTestQueryClient } from '../../../test/helpers/query';
import { waitForSafe } from '../../../test/helpers/safe-dom';
import { createFakeSession, makeMe } from '../../../test/helpers/session';
import { http } from '../../api/http';
import i18n from '../../i18n';
import { clearScopedWriteState, type ScopedWriteResult } from '../../queries/scoped-write';
import * as slaQueries from '../../queries/sla';
import { slaKeys } from '../../queries/sla';
import { vpmTheme } from '../../theme/theme';
import { CustomerConfigPanel } from './CustomerConfigPanel';

const ME_ID = 5;

const CUSTOMER_A: CustomerDto = {
  id: 101,
  name: 'Ngân hàng A',
  alias: 'NHA',
  level: 'VIP',
  email: 'a@example.com',
  register_address: 'Số 1 Đường Mẫu, Hà Nội',
  active: true,
  version: 1,
  created_at: '2026-12-20T08:00:00+07:00',
  updated_at: '2026-12-20T08:00:00+07:00',
};

const CUSTOMER_B: CustomerDto = {
  ...CUSTOMER_A,
  id: 102,
  name: 'Ngân hàng B',
  alias: 'NHB',
};

const CUSTOMERS_PAGE: Page<CustomerDto> = {
  items: [CUSTOMER_A, CUSTOMER_B],
  total: 2,
};

function makeConfig(customerId: number, overrides: Partial<SlaConfigDto> = {}): SlaConfigDto {
  return {
    customer_id: customerId,
    feedback_threshold_minutes: 30,
    early_arrival_warn_minutes: 180,
    subtract_pause: false,
    running_hours_per_day: 13,
    rule_version: null,
    is_default: true,
    ...overrides,
  };
}

function getReactOnSubmit(form: HTMLFormElement): (e: { preventDefault: () => void }) => void {
  const propKey = Object.keys(form).find((k) => k.startsWith('__reactProps$'));
  const props = propKey
    ? (form as unknown as Record<string, Record<string, unknown>>)[propKey]
    : {};
  return props?.['onSubmit'] as (e: { preventDefault: () => void }) => void;
}

function renderPanel(permissions: Permission[] = ['sla.manage', 'customer.view']) {
  const session = createFakeSession({
    me: makeMe({ id: ME_ID, permissions }),
    scopeGeneration: 1,
  });
  const queryClient = createTestQueryClient();
  const Wrapper = session.createWrapper(queryClient);
  const view = render(
    <I18nextProvider i18n={i18n}>
      <MantineProvider env="test" theme={vpmTheme}>
        <Wrapper>
          <CustomerConfigPanel />
        </Wrapper>
      </MantineProvider>
    </I18nextProvider>,
  );
  return { ...view, session, queryClient };
}

async function selectCustomer(name: string) {
  const input = await screen.findByRole<HTMLInputElement>('combobox', { name: 'Khách hàng' });
  await waitFor(() => expect(input.disabled).toBe(false));
  fireEvent.click(input);
  const opt = await screen.findByRole('option', { name });
  fireEvent.click(opt);
}

describe('SLA-01 CustomerConfigPanel async sync (S1–S8 and denied cleanup)', () => {
  let media: MockMediaController;

  beforeEach(async () => {
    clearScopedWriteState();
    media = mockMediaWidth(80);
    Element.prototype.scrollIntoView = vi.fn();
    await i18n.changeLanguage('vi');
  });

  afterEach(async () => {
    cleanup();
    media.restore();
    vi.restoreAllMocks();
    clearScopedWriteState();
    await i18n.changeLanguage('vi');
  });

  it('11-16.1: S1 switching customer A to B before invoking stale A submit callback triggers 0 PUT', async () => {
    const putSpy = vi.fn();
    vi.spyOn(http, 'request').mockImplementation((method, path) => {
      if (path === '/customers') {
        return Promise.resolve(CUSTOMERS_PAGE);
      }
      if (path === '/customers/101/sla-config' && method === 'GET') {
        return Promise.resolve(makeConfig(101));
      }
      if (path === '/customers/102/sla-config' && method === 'GET') {
        return Promise.resolve(makeConfig(102, { running_hours_per_day: 16 }));
      }
      if (method === 'PUT') {
        putSpy();
      }
      return Promise.resolve(makeConfig(101));
    });

    renderPanel();
    await selectCustomer('Ngân hàng A');
    await screen.findByTestId('sla-config-running-hours');
    const form = screen.getByTestId<HTMLFormElement>('sla-config-form');
    const staleSubmitA = getReactOnSubmit(form);

    await selectCustomer('Ngân hàng B');
    await waitFor(() =>
      expect(screen.getByTestId<HTMLInputElement>('sla-config-running-hours').value).toBe('16'),
    );

    act(() => {
      staleSubmitA({ preventDefault: () => {} });
    });
    expect(putSpy).toHaveBeenCalledTimes(0);
  });

  it('11-16.2: S2 background cache update does not overwrite draft or base_version', async () => {
    const putBodies: Array<Record<string, unknown>> = [];
    vi.spyOn(http, 'request').mockImplementation((method, path, opts) => {
      if (path === '/customers') {
        return Promise.resolve(CUSTOMERS_PAGE);
      }
      if (path === '/customers/101/sla-config' && method === 'GET') {
        return Promise.resolve(makeConfig(101, { is_default: false, rule_version: 3 }));
      }
      if (method === 'PUT') {
        putBodies.push(opts?.body as Record<string, unknown>);
        return Promise.resolve(makeConfig(101, { is_default: false, rule_version: 4 }));
      }
      return Promise.resolve([]);
    });

    const { queryClient } = renderPanel();
    await selectCustomer('Ngân hàng A');
    await screen.findByTestId('sla-config-running-hours');
    fireEvent.change(screen.getByTestId('sla-config-running-hours'), { target: { value: '15' } });

    act(() => {
      queryClient.setQueryData(
        slaKeys.getSlaConfig(ME_ID, 101),
        makeConfig(101, { is_default: false, rule_version: 4, running_hours_per_day: 20 }),
      );
    });

    expect(screen.getByTestId<HTMLInputElement>('sla-config-running-hours').value).toBe('15');
    fireEvent.click(screen.getByRole('button', { name: 'Lưu cấu hình' }));
    await waitFor(() => expect(putBodies).toHaveLength(1));
    expect(putBodies[0]?.['base_version']).toBe(3);
  });

  it('11-16.3a: S3 after A finishes loading, switching to B sends exactly 1 GET for B and renders B', async () => {
    let aCalls = 0;
    let bCalls = 0;
    vi.spyOn(http, 'request').mockImplementation((_method, path) => {
      if (path === '/customers') {
        return Promise.resolve(CUSTOMERS_PAGE);
      }
      if (path === '/customers/101/sla-config') {
        aCalls += 1;
        return Promise.resolve(makeConfig(101, { running_hours_per_day: 13 }));
      }
      if (path === '/customers/102/sla-config') {
        bCalls += 1;
        return Promise.resolve(makeConfig(102, { running_hours_per_day: 18 }));
      }
      return Promise.resolve([]);
    });

    renderPanel();
    await selectCustomer('Ngân hàng A');
    await waitFor(() =>
      expect(screen.getByTestId<HTMLInputElement>('sla-config-running-hours').value).toBe('13'),
    );
    expect(aCalls).toBe(1);
    expect(bCalls).toBe(0);

    await selectCustomer('Ngân hàng B');
    await waitFor(() =>
      expect(screen.getByTestId<HTMLInputElement>('sla-config-running-hours').value).toBe('18'),
    );
    expect(bCalls).toBe(1);
    expect(aCalls).toBe(1);
  });

  it('11-16.3b: S3 late A data resolving after switching to B does not overwrite B', async () => {
    const getA = createDeferred<SlaConfigDto>();
    vi.spyOn(http, 'request').mockImplementation((_method, path) => {
      if (path === '/customers') {
        return Promise.resolve(CUSTOMERS_PAGE);
      }
      if (path === '/customers/101/sla-config') {
        return getA.promise;
      }
      if (path === '/customers/102/sla-config') {
        return Promise.resolve(makeConfig(102, { running_hours_per_day: 18 }));
      }
      return Promise.resolve([]);
    });

    renderPanel();
    await selectCustomer('Ngân hàng A');
    await selectCustomer('Ngân hàng B');
    await waitFor(() =>
      expect(screen.getByTestId<HTMLInputElement>('sla-config-running-hours').value).toBe('18'),
    );

    await act(async () => {
      getA.resolve(makeConfig(101, { running_hours_per_day: 11 }));
      await getA.promise;
    });
    expect(screen.getByTestId<HTMLInputElement>('sla-config-running-hours').value).toBe('18');
  });

  it('11-16.3c: S3 late A error after switching to B does not show error or overwrite B', async () => {
    const getA = createDeferred<SlaConfigDto>();
    vi.spyOn(http, 'request').mockImplementation((_method, path) => {
      if (path === '/customers') {
        return Promise.resolve(CUSTOMERS_PAGE);
      }
      if (path === '/customers/101/sla-config') {
        return getA.promise;
      }
      if (path === '/customers/102/sla-config') {
        return Promise.resolve(makeConfig(102, { running_hours_per_day: 18 }));
      }
      return Promise.resolve([]);
    });

    renderPanel();
    await selectCustomer('Ngân hàng A');
    await selectCustomer('Ngân hàng B');
    await waitFor(() =>
      expect(screen.getByTestId<HTMLInputElement>('sla-config-running-hours').value).toBe('18'),
    );

    await act(async () => {
      getA.reject(new ApiRequestError(500, 'INTERNAL_ERROR', 'late error A'));
      await getA.promise.catch(() => {});
    });
    expect(screen.getByTestId<HTMLInputElement>('sla-config-running-hours').value).toBe('18');
    expectSafe(
      !document.body.textContent?.includes('Máy chủ gặp sự cố'),
      'Lỗi GET muộn của khách hàng A không được hiện khi đang xem khách hàng B',
    );
  });

  it('11-16.3d: S3 unsaved switch prompt keeps draft when choosing Stay', async () => {
    vi.spyOn(http, 'request').mockImplementation((_method, path) => {
      if (path === '/customers') {
        return Promise.resolve(CUSTOMERS_PAGE);
      }
      if (path === '/customers/101/sla-config') {
        return Promise.resolve(makeConfig(101, { running_hours_per_day: 13 }));
      }
      if (path === '/customers/102/sla-config') {
        return Promise.resolve(makeConfig(102, { running_hours_per_day: 18 }));
      }
      return Promise.resolve([]);
    });

    renderPanel();
    await selectCustomer('Ngân hàng A');
    await screen.findByTestId('sla-config-running-hours');
    fireEvent.change(screen.getByTestId('sla-config-running-hours'), { target: { value: '20' } });

    await selectCustomer('Ngân hàng B');
    await screen.findByTestId('sla-config-unsaved-stay');
    fireEvent.click(screen.getByTestId('sla-config-unsaved-stay'));
    await waitFor(() => expect(screen.queryByTestId('sla-config-unsaved-stay')).toBeNull());
    expect(screen.getByTestId<HTMLInputElement>('sla-config-running-hours').value).toBe('20');
  });

  it('11-16.6: S6 per-customer lock holds A post-write GET pending while B saves freely, then fresh GET unlocks A for v2', async () => {
    let aGets = 0;
    const postWriteGetA = createDeferred<SlaConfigDto>();
    const returnGetA = createDeferred<SlaConfigDto>();
    const putCalls: Array<{ path: string; body: Record<string, unknown> }> = [];
    let aServer = makeConfig(101);
    let bServer = makeConfig(102);

    vi.spyOn(http, 'request').mockImplementation((method, path, opts) => {
      if (path === '/customers') {
        return Promise.resolve(CUSTOMERS_PAGE);
      }
      if (path === '/customers/101/sla-config' && method === 'GET') {
        aGets += 1;
        if (aGets === 2) {
          return postWriteGetA.promise;
        }
        if (aGets === 3) {
          return returnGetA.promise;
        }
        return Promise.resolve(aServer);
      }
      if (path === '/customers/102/sla-config' && method === 'GET') {
        return Promise.resolve(bServer);
      }
      if (method === 'PUT') {
        const body = opts?.body as Record<string, unknown>;
        putCalls.push({ path, body });
        if (path === '/customers/101/sla-config') {
          aServer = makeConfig(101, {
            rule_version: (aServer.rule_version ?? 0) + 1,
            is_default: false,
            running_hours_per_day: body['running_hours_per_day'] as number,
          });
          return Promise.resolve(aServer);
        }
        bServer = makeConfig(102, {
          rule_version: (bServer.rule_version ?? 0) + 1,
          is_default: false,
          running_hours_per_day: body['running_hours_per_day'] as number,
        });
        return Promise.resolve(bServer);
      }
      return Promise.resolve([]);
    });

    renderPanel();
    await selectCustomer('Ngân hàng A');
    await screen.findByTestId('sla-config-running-hours');
    fireEvent.click(screen.getByTestId('sla-config-save'));
    await waitFor(() => expect(aGets).toBe(2));
    expect(screen.getByTestId<HTMLButtonElement>('sla-config-save').disabled).toBe(true);

    // Switch to B while A's post-write GET is still pending -> B saves cleanly
    await selectCustomer('Ngân hàng B');
    await screen.findByTestId('sla-config-running-hours');
    expect(screen.getByTestId<HTMLButtonElement>('sla-config-save').disabled).toBe(false);
    fireEvent.click(screen.getByTestId('sla-config-save'));
    await waitFor(() =>
      expect(putCalls.some((c) => c.path === '/customers/102/sla-config')).toBe(true),
    );
    await waitFor(() => expect(screen.queryByTestId('sla-config-default-badge')).toBeNull());

    // Return to A -> GET #3 fails -> A is STILL in its own awaiting_reload phase (shows retry-reload)
    await selectCustomer('Ngân hàng A');
    await waitFor(() => expect(aGets).toBe(3));
    await act(async () => {
      returnGetA.reject(new ApiRequestError(500, 'INTERNAL_ERROR', 'reload A err'));
      await returnGetA.promise.catch(() => {});
    });
    const retryA = await screen.findByTestId('sla-config-retry-reload');

    // Retry GET #4 for A returns fresh v1 -> A unlocks and saves v2 with base_version: 1
    fireEvent.click(retryA);
    await waitFor(() => expect(screen.queryByTestId('sla-config-retry-reload')).toBeNull());
    await waitFor(() =>
      expect(screen.getByTestId<HTMLInputElement>('sla-config-running-hours').readOnly).toBe(false),
    );
    fireEvent.change(screen.getByTestId('sla-config-running-hours'), { target: { value: '17' } });
    fireEvent.click(screen.getByTestId('sla-config-save'));
    await waitFor(() =>
      expect(putCalls.filter((c) => c.path === '/customers/101/sla-config')).toHaveLength(2),
    );
    expect(
      putCalls.filter((c) => c.path === '/customers/101/sla-config')[1]?.body['base_version'],
    ).toBe(1);
  });

  it('11-16.7: S7 config write resolving error after scope change displays no error', async () => {
    const pendingUpdate = createDeferred<ScopedWriteResult<SlaConfigDto>>();
    const updateMock = vi.fn(() => pendingUpdate.promise);
    const origUseConfigMutation = slaQueries.useSlaConfigMutation;
    vi.spyOn(slaQueries, 'useSlaConfigMutation').mockImplementation((customerId) => ({
      ...origUseConfigMutation(customerId),
      update: updateMock,
    }));
    vi.spyOn(http, 'request').mockImplementation((_m, path) =>
      path === '/customers' ? Promise.resolve(CUSTOMERS_PAGE) : Promise.resolve(makeConfig(101)),
    );

    const { session } = renderPanel();
    await selectCustomer('Ngân hàng A');
    await screen.findByTestId('sla-config-running-hours');
    fireEvent.click(screen.getByRole('button', { name: 'Lưu cấu hình' }));
    await waitFor(() => expect(updateMock).toHaveBeenCalledTimes(1));

    session.setScopeGeneration(2);
    await act(async () => {
      pendingUpdate.resolve({
        status: 'error',
        error: new ApiRequestError(500, 'INTERNAL_ERROR', 'boom'),
      });
      await pendingUpdate.promise;
    });

    await waitFor(() =>
      expect(screen.getByTestId<HTMLButtonElement>('sla-config-save').disabled).toBe(false),
    );
    expectSafe(
      !document.body.textContent?.includes('Máy chủ gặp sự cố'),
      'Lỗi cấu hình trả về sau đổi thế hệ không được hiển thị',
    );
  });

  it.each([403, 404] as const)(
    '11-16.8a: S8 config GET returning %i evicts config cache and hides form',
    async (status) => {
      let calls = 0;
      vi.spyOn(http, 'request').mockImplementation((_m, path) => {
        if (path === '/customers') {
          return Promise.resolve(CUSTOMERS_PAGE);
        }
        if (path === '/customers/101/sla-config') {
          calls += 1;
          if (calls === 1) {
            return Promise.resolve(makeConfig(101));
          }
          return Promise.reject(
            new ApiRequestError(status, status === 403 ? 'FORBIDDEN' : 'NOT_FOUND', 'denied'),
          );
        }
        return Promise.resolve([]);
      });

      const { queryClient } = renderPanel();
      await selectCustomer('Ngân hàng A');
      await screen.findByTestId('sla-config-running-hours');

      act(() => {
        void queryClient.refetchQueries({ queryKey: slaKeys.getSlaConfig(ME_ID, 101) });
      });
      await waitForSafe(
        () => queryClient.getQueryData(slaKeys.getSlaConfig(ME_ID, 101)) === undefined,
        '403/404 cấu hình phải xóa đúng khóa khỏi cache',
      );
      expect(screen.queryByTestId('sla-config-running-hours')).toBeNull();
    },
  );

  it.each([403, 404] as const)(
    '11-16.8b: config saved notice disappears on %i and stays hidden on Retry (pending, 500, or later 200)',
    async (status) => {
      let gets = 0;
      const retryPending = createDeferred<SlaConfigDto>();
      vi.spyOn(http, 'request').mockImplementation((method, path) => {
        if (path === '/customers') {
          return Promise.resolve(CUSTOMERS_PAGE);
        }
        if (path === '/customers/101/sla-config' && method === 'GET') {
          gets += 1;
          if (gets <= 2) {
            return Promise.resolve(
              makeConfig(101, { is_default: gets === 1, rule_version: gets === 1 ? null : 1 }),
            );
          }
          if (gets === 3) {
            return Promise.reject(
              new ApiRequestError(status, status === 403 ? 'FORBIDDEN' : 'NOT_FOUND', 'denied'),
            );
          }
          if (gets === 4) {
            return retryPending.promise;
          }
          return Promise.resolve(makeConfig(101, { is_default: false, rule_version: 1 }));
        }
        if (path === '/customers/101/sla-config' && method === 'PUT') {
          return Promise.resolve(makeConfig(101, { is_default: false, rule_version: 1 }));
        }
        return Promise.resolve([]);
      });

      const { queryClient } = renderPanel();
      await selectCustomer('Ngân hàng A');
      await screen.findByTestId('sla-config-running-hours');
      fireEvent.click(screen.getByRole('button', { name: 'Lưu cấu hình' }));
      await screen.findByTestId('sla-config-saved-notice');

      act(() => {
        void queryClient.refetchQueries({ queryKey: slaKeys.getSlaConfig(ME_ID, 101) });
      });
      await waitForSafe(
        () => screen.queryByTestId('sla-config-saved-notice') === null,
        '403/404 cấu hình phải xóa thông báo đã lưu',
      );

      fireEvent.click(screen.getByRole('button', { name: 'Thử lại' }));
      await waitFor(() => expect(gets).toBe(4));
      expect(screen.queryByTestId('sla-config-saved-notice')).toBeNull();

      await act(async () => {
        retryPending.reject(new ApiRequestError(500, 'INTERNAL_ERROR', 'err'));
        await retryPending.promise.catch(() => {});
      });
      await waitForSafe(
        () => document.body.textContent?.includes('Máy chủ gặp sự cố') === true,
        'GET thử lại trả 500 phải hiện lỗi chung',
      );
      expect(screen.queryByTestId('sla-config-saved-notice')).toBeNull();

      // Even after a subsequent Retry succeeds (200), stale pre-403 saved notice must NOT reappear
      fireEvent.click(screen.getByRole('button', { name: 'Thử lại' }));
      await screen.findByTestId('sla-config-running-hours');
      expect(screen.queryByTestId('sla-config-saved-notice')).toBeNull();
    },
  );

  it.each([403, 404] as const)(
    '11-16.8c: config %i arriving before submit handler sets saved notice prevents saved notice from ever appearing',
    async (status) => {
      const pendingUpdate = createDeferred<ScopedWriteResult<SlaConfigDto>>();
      const retryPending = createDeferred<SlaConfigDto>();
      let gets = 0;

      const origUseConfigMutation = slaQueries.useSlaConfigMutation;
      vi.spyOn(slaQueries, 'useSlaConfigMutation').mockImplementation((customerId) => ({
        ...origUseConfigMutation(customerId),
        update: vi.fn(() => pendingUpdate.promise),
      }));
      vi.spyOn(http, 'request').mockImplementation((_m, path) => {
        if (path === '/customers') {
          return Promise.resolve(CUSTOMERS_PAGE);
        }
        if (path === '/customers/101/sla-config') {
          gets += 1;
          if (gets === 1) {
            return Promise.resolve(makeConfig(101));
          }
          if (gets === 2) {
            return Promise.reject(
              new ApiRequestError(status, status === 403 ? 'FORBIDDEN' : 'NOT_FOUND', 'denied'),
            );
          }
          return retryPending.promise;
        }
        return Promise.resolve([]);
      });

      const { queryClient } = renderPanel();
      await selectCustomer('Ngân hàng A');
      await screen.findByTestId('sla-config-running-hours');
      fireEvent.click(screen.getByRole('button', { name: 'Lưu cấu hình' }));

      // 403/404 arrives BEFORE pendingUpdate resolves, then user clicks Retry (GET #3 pending)
      await act(async () => {
        await queryClient.refetchQueries({ queryKey: slaKeys.getSlaConfig(ME_ID, 101) });
      });
      fireEvent.click(screen.getByRole('button', { name: 'Thử lại' }));
      await waitFor(() => expect(gets).toBe(3));

      // Now update resolves succeeded while Retry GET #3 is pending
      await act(async () => {
        pendingUpdate.resolve({
          status: 'succeeded',
          data: makeConfig(101, { is_default: false, rule_version: 1 }),
          writeCompletedAt: 2000,
        });
        await pendingUpdate.promise;
      });

      expect(screen.queryByTestId('sla-config-saved-notice')).toBeNull();
      expect(screen.queryByTestId('sla-config-running-hours')).toBeNull();
    },
  );
});
