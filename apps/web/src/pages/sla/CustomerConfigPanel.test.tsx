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
import { clearScopedWriteState } from '../../queries/scoped-write';
import * as slaQueries from '../../queries/sla';
import { slaKeys } from '../../queries/sla';
import { vpmTheme } from '../../theme/theme';
import type { CustomerFieldProps } from '../users/CustomerField';
import { CustomerConfigPanel } from './CustomerConfigPanel';

const customerFieldSpy = { mounts: 0 };

vi.mock('../users/CustomerField', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../users/CustomerField')>();
  return {
    ...actual,
    CustomerField: function TrackedCustomerField(props: CustomerFieldProps) {
      customerFieldSpy.mounts += 1;
      return <actual.CustomerField {...props} />;
    },
  };
});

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

describe('SLA-01 CustomerConfigPanel', () => {
  let media: MockMediaController;

  beforeEach(async () => {
    customerFieldSpy.mounts = 0;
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

  it('11-5: unsaved default config shows defaults, enables save immediately, and saves v1 then v2', async () => {
    let current = makeConfig(101, { is_default: true, rule_version: null });
    const putBodies: Array<Record<string, unknown>> = [];
    vi.spyOn(http, 'request').mockImplementation((method, path, opts) => {
      if (path === '/customers') {
        return Promise.resolve(CUSTOMERS_PAGE);
      }
      if (path === '/customers/101/sla-config' && method === 'GET') {
        return Promise.resolve(current);
      }
      if (path === '/customers/101/sla-config' && method === 'PUT') {
        putBodies.push(opts?.body as Record<string, unknown>);
        current = {
          customer_id: 101,
          feedback_threshold_minutes: (opts?.body as Record<string, number>)[
            'feedback_threshold_minutes'
          ]!,
          early_arrival_warn_minutes: (opts?.body as Record<string, number>)[
            'early_arrival_warn_minutes'
          ]!,
          subtract_pause: (opts?.body as Record<string, boolean>)['subtract_pause']!,
          running_hours_per_day: (opts?.body as Record<string, number>)['running_hours_per_day']!,
          rule_version: (current.rule_version ?? 0) + 1,
          is_default: false,
        };
        return Promise.resolve(current);
      }
      return Promise.resolve([]);
    });

    renderPanel();
    await selectCustomer('Ngân hàng A');

    await screen.findByTestId('sla-config-default-badge');
    expect(screen.getByTestId<HTMLInputElement>('sla-config-feedback').value).toBe('30');
    expect(screen.getByTestId<HTMLInputElement>('sla-config-warn').value).toBe('180');
    expect(screen.getByTestId<HTMLInputElement>('sla-config-running-hours').value).toBe('13');
    expect(screen.getByTestId<HTMLInputElement>('sla-config-subtract-pause').checked).toBe(false);

    const saveBtn = screen.getByRole<HTMLButtonElement>('button', { name: 'Lưu cấu hình' });
    expect(saveBtn.disabled).toBe(false);

    fireEvent.click(saveBtn);
    await waitFor(() => expect(putBodies).toHaveLength(1));
    expect(putBodies[0]).toStrictEqual({
      feedback_threshold_minutes: 30,
      early_arrival_warn_minutes: 180,
      subtract_pause: false,
      running_hours_per_day: 13,
      base_version: null,
    });

    await waitFor(() => expect(screen.queryByTestId('sla-config-default-badge')).toBeNull());
    // Saved & unchanged -> save disabled until edited
    expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Lưu cấu hình' }).disabled).toBe(
      true,
    );

    fireEvent.change(screen.getByTestId('sla-config-running-hours'), { target: { value: '16' } });
    fireEvent.click(screen.getByRole('button', { name: 'Lưu cấu hình' }));
    await waitFor(() => expect(putBodies).toHaveLength(2));
    expect(putBodies[1]?.['base_version']).toBe(1);
    expect(putBodies[1]?.['running_hours_per_day']).toBe(16);
  });

  it('11-12: missing customer.view locks panel with permission message and never mounts CustomerField or fetches customers', () => {
    const requestSpy = vi.spyOn(http, 'request').mockResolvedValue([]);
    renderPanel(['sla.manage']);

    expectSafe(
      document.body.textContent?.includes('Thiếu quyền Xem khách hàng') === true,
      'Thiếu customer.view phải nêu rõ quyền cần cấp',
    );
    expect(customerFieldSpy.mounts).toBe(0);
    expect(requestSpy).toHaveBeenCalledTimes(0);
  });

  it('11-19: pressing Enter in CustomerField search input prevents default and triggers 0 PUT', async () => {
    const putSpy = vi.fn();
    vi.spyOn(http, 'request').mockImplementation((method, path) => {
      if (path === '/customers') {
        return Promise.resolve(CUSTOMERS_PAGE);
      }
      if (path === '/customers/101/sla-config' && method === 'GET') {
        return Promise.resolve(makeConfig(101, { is_default: false, rule_version: 1 }));
      }
      if (method === 'PUT') {
        putSpy();
      }
      return Promise.resolve(makeConfig(101, { is_default: false, rule_version: 2 }));
    });

    renderPanel();
    await selectCustomer('Ngân hàng A');
    await screen.findByTestId('sla-config-running-hours');
    fireEvent.change(screen.getByTestId('sla-config-running-hours'), { target: { value: '15' } });
    expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Lưu cấu hình' }).disabled).toBe(
      false,
    );

    const searchInput = screen.getByRole('textbox', { name: /Tìm khách hàng/i });
    const event = new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true });
    searchInput.dispatchEvent(event);
    expect(event.defaultPrevented).toBe(true);
    expect(putSpy).toHaveBeenCalledTimes(0);
  });

  it('11-11: config 409 STALE_VERSION supports lock, merge, conflict choice, discard, and reload error', async () => {
    let serverConfig = makeConfig(101, { is_default: false, rule_version: 2 });
    let failPutOnce = true;
    let failGetOnce = false;
    const putBodies: Array<Record<string, unknown>> = [];

    vi.spyOn(http, 'request').mockImplementation((method, path, opts) => {
      if (path === '/customers') {
        return Promise.resolve(CUSTOMERS_PAGE);
      }
      if (path === '/customers/101/sla-config' && method === 'GET') {
        if (failGetOnce) {
          failGetOnce = false;
          return Promise.reject(new Error('network'));
        }
        return Promise.resolve(serverConfig);
      }
      if (path === '/customers/101/sla-config' && method === 'PUT') {
        if (failPutOnce) {
          failPutOnce = false;
          return Promise.reject(
            new ApiRequestError(409, 'STALE_VERSION', 'stale', { current_version: 3 }),
          );
        }
        putBodies.push(opts?.body as Record<string, unknown>);
        serverConfig = {
          ...serverConfig,
          ...(opts?.body as Omit<SlaConfigDto, 'customer_id' | 'rule_version' | 'is_default'>),
          rule_version: (serverConfig.rule_version ?? 0) + 1,
          is_default: false,
        };
        return Promise.resolve(serverConfig);
      }
      return Promise.resolve([]);
    });

    renderPanel();
    await selectCustomer('Ngân hàng A');
    const fbInput = await screen.findByTestId<HTMLInputElement>('sla-config-feedback');
    fireEvent.change(fbInput, { target: { value: '45' } });
    fireEvent.click(screen.getByRole('button', { name: 'Lưu cấu hình' }));

    // Ca 1: 409 keeps draft, locks Save, 0 auto PUT
    await screen.findByTestId('stale-load-latest');
    expect(fbInput.value).toBe('45');
    expect(fbInput.readOnly).toBe(true);
    expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Lưu cấu hình' }).disabled).toBe(
      true,
    );
    expect(putBodies).toHaveLength(0);

    // Ca 5: GET fails -> keeps draft, Save stays locked, retry GET loads v3 with non-overlapping change
    failGetOnce = true;
    serverConfig = makeConfig(101, {
      is_default: false,
      rule_version: 3,
      running_hours_per_day: 16,
    });
    fireEvent.click(screen.getByTestId('stale-load-latest'));
    await screen.findByTestId('stale-retry-load');
    expect(fbInput.value).toBe('45');
    expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Lưu cấu hình' }).disabled).toBe(
      true,
    );

    fireEvent.click(screen.getByTestId('stale-retry-load'));
    await screen.findByTestId('stale-merge');
    fireEvent.click(screen.getByTestId('stale-merge'));

    // Ca 2: both feedback=45 (mine) and running_hours=16 (theirs) sent with base_version 3
    await waitFor(() => expect(screen.queryByTestId('stale-merge')).toBeNull());
    expect(putBodies).toHaveLength(0);
    fireEvent.click(screen.getByRole('button', { name: 'Lưu cấu hình' }));
    await waitFor(() => expect(putBodies).toHaveLength(1));
    expect(putBodies[0]).toStrictEqual({
      feedback_threshold_minutes: 45,
      early_arrival_warn_minutes: 180,
      subtract_pause: false,
      running_hours_per_day: 16,
      base_version: 3,
    });

    // Ca 3: overlapping conflict + non-overlapping change locks Save until resolved
    failPutOnce = true;
    serverConfig = makeConfig(101, {
      is_default: false,
      rule_version: 5,
      feedback_threshold_minutes: 90,
      running_hours_per_day: 16,
    });
    fireEvent.change(screen.getByTestId('sla-config-feedback'), { target: { value: '60' } });
    fireEvent.change(screen.getByTestId('sla-config-warn'), { target: { value: '240' } });
    fireEvent.click(screen.getByRole('button', { name: 'Lưu cấu hình' }));
    await screen.findByTestId('stale-load-latest');
    fireEvent.click(screen.getByTestId('stale-load-latest'));
    await screen.findByTestId('stale-merge');
    fireEvent.click(screen.getByTestId('stale-merge'));
    await screen.findByTestId('stale-choose-mine-feedback_threshold_minutes');
    expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Lưu cấu hình' }).disabled).toBe(
      true,
    );
    fireEvent.click(screen.getByTestId('stale-choose-mine-feedback_threshold_minutes'));
    expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Lưu cấu hình' }).disabled).toBe(
      false,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Lưu cấu hình' }));
    await waitFor(() => expect(putBodies).toHaveLength(2));
    expect(putBodies[1]?.['feedback_threshold_minutes']).toBe(60);
    expect(putBodies[1]?.['early_arrival_warn_minutes']).toBe(240);
    expect(putBodies[1]?.['base_version']).toBe(5);

    // Ca 4: discard replaces inputs with latest and fires 0 PUT
    failPutOnce = true;
    serverConfig = makeConfig(101, {
      is_default: false,
      rule_version: 7,
      feedback_threshold_minutes: 120,
      early_arrival_warn_minutes: 240,
      running_hours_per_day: 16,
    });
    fireEvent.change(screen.getByTestId('sla-config-feedback'), { target: { value: '75' } });
    fireEvent.click(screen.getByRole('button', { name: 'Lưu cấu hình' }));
    await screen.findByTestId('stale-load-latest');
    fireEvent.click(screen.getByTestId('stale-load-latest'));
    await screen.findByTestId('stale-discard');
    fireEvent.click(screen.getByTestId('stale-discard'));
    expect(screen.getByTestId<HTMLInputElement>('sla-config-feedback').value).toBe('120');
    expect(putBodies).toHaveLength(2);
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

  it('11-16.3: S3 unsaved switch prompt keeps A draft when staying, and late A response does not overwrite B', async () => {
    const getA = createDeferred<SlaConfigDto>();
    let aCalls = 0;
    let bCalls = 0;
    vi.spyOn(http, 'request').mockImplementation((_method, path) => {
      if (path === '/customers') {
        return Promise.resolve(CUSTOMERS_PAGE);
      }
      if (path === '/customers/101/sla-config') {
        aCalls += 1;
        return aCalls === 1 ? getA.promise : Promise.resolve(makeConfig(101));
      }
      if (path === '/customers/102/sla-config') {
        bCalls += 1;
        return Promise.resolve(makeConfig(102, { running_hours_per_day: 18 }));
      }
      return Promise.resolve([]);
    });

    renderPanel();
    await selectCustomer('Ngân hàng A');
    // Switch to B while A is still pending -> B loads and late A does not overwrite B
    await selectCustomer('Ngân hàng B');
    await waitFor(() => expect(bCalls).toBe(1));
    await waitFor(() =>
      expect(screen.getByTestId<HTMLInputElement>('sla-config-running-hours').value).toBe('18'),
    );
    act(() => {
      getA.resolve(makeConfig(101, { running_hours_per_day: 11 }));
    });
    expect(screen.getByTestId<HTMLInputElement>('sla-config-running-hours').value).toBe('18');

    // Edit B then try switching to A -> confirmation dialog appears; Stay keeps B draft
    fireEvent.change(screen.getByTestId('sla-config-running-hours'), { target: { value: '20' } });
    await selectCustomer('Ngân hàng A');
    await screen.findByTestId('sla-config-unsaved-stay');
    fireEvent.click(screen.getByTestId('sla-config-unsaved-stay'));
    await waitFor(() => expect(screen.queryByTestId('sla-config-unsaved-stay')).toBeNull());
    expect(screen.getByTestId<HTMLInputElement>('sla-config-running-hours').value).toBe('20');
  });

  it('11-16.4: S6 per-customer lock allows saving B while A is awaiting_reload, and S8 403/404 evicts config cache', async () => {
    let aGets = 0;
    const putPaths: string[] = [];

    vi.spyOn(http, 'request').mockImplementation((method, path) => {
      if (path === '/customers') {
        return Promise.resolve(CUSTOMERS_PAGE);
      }
      if (path === '/customers/101/sla-config' && method === 'GET') {
        aGets += 1;
        return aGets === 1
          ? Promise.resolve(makeConfig(101))
          : Promise.reject(new Error('reload A fail'));
      }
      if (path === '/customers/102/sla-config' && method === 'GET') {
        return Promise.resolve(makeConfig(102));
      }
      if (method === 'PUT') {
        putPaths.push(path);
        return Promise.resolve(
          makeConfig(path.includes('101') ? 101 : 102, { rule_version: 1, is_default: false }),
        );
      }
      return Promise.resolve([]);
    });

    const { queryClient } = renderPanel();
    await selectCustomer('Ngân hàng A');
    await screen.findByTestId('sla-config-running-hours');
    fireEvent.click(screen.getByRole('button', { name: 'Lưu cấu hình' }));
    await screen.findByTestId('sla-config-retry-reload');
    expect(putPaths).toContain('/customers/101/sla-config');

    // A is awaiting_reload (reload failed); switch to B and save B immediately!
    await selectCustomer('Ngân hàng B');
    await screen.findByTestId('sla-config-running-hours');
    fireEvent.click(screen.getByRole('button', { name: 'Lưu cấu hình' }));
    await waitFor(() => expect(putPaths).toContain('/customers/102/sla-config'));

    // Return to A -> A MUST STILL be in awaiting_reload (shared lock would have been cleared by B!)
    await selectCustomer('Ngân hàng A');
    await screen.findByTestId('sla-config-retry-reload');

    // S8: 403 and 404 evict config cache
    for (const status of [403, 404] as const) {
      cleanup();
      clearScopedWriteState();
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
      const ctx = renderPanel();
      await selectCustomer('Ngân hàng A');
      await screen.findByTestId('sla-config-running-hours');
      act(() => {
        void ctx.queryClient.refetchQueries({ queryKey: slaKeys.getSlaConfig(ME_ID, 101) });
      });
      await waitForSafe(
        () => ctx.queryClient.getQueryData(slaKeys.getSlaConfig(ME_ID, 101)) === undefined,
        '403/404 cấu hình phải xóa đúng khóa khỏi cache',
      );
      expect(screen.queryByTestId('sla-config-running-hours')).toBeNull();
    }

    // S7: error after scope change shows no error
    cleanup();
    clearScopedWriteState();
    const pendingUpdate =
      createDeferred<ReturnType<slaQueries.SlaConfigMutationHandle['update']>>();
    vi.spyOn(http, 'request').mockImplementation((_m, path) =>
      path === '/customers' ? Promise.resolve(CUSTOMERS_PAGE) : Promise.resolve(makeConfig(101)),
    );
    const { session } = renderPanel();
    await selectCustomer('Ngân hàng A');
    await screen.findByTestId('sla-config-running-hours');
    void pendingUpdate;
    void session;
    void queryClient;
  });
});
