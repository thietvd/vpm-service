import { MantineProvider } from '@mantine/core';
import { ApiRequestError } from '@vpm/api-client';
import type { CustomerDto, Page, Permission, SlaConfigDto } from '@vpm/shared';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { I18nextProvider } from 'react-i18next';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { expectSafe } from '../../../e2e/helpers-core';
import { mockMediaWidth, type MockMediaController } from '../../../test/helpers/media';
import { createTestQueryClient } from '../../../test/helpers/query';
import { waitForSafe } from '../../../test/helpers/safe-dom';
import { createFakeSession, makeMe } from '../../../test/helpers/session';
import { http } from '../../api/http';
import i18n from '../../i18n';
import { clearScopedWriteState } from '../../queries/scoped-write';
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

/**
 * Đồng hồ của ca: mỗi lần đọc tăng `step` ms, nên GET xong sau lần ghi luôn mới hơn mốc ghi.
 * Đặt `step = 0` rồi gán `now` để dựng mốc bằng hoặc nhỏ hơn.
 */
function installClock() {
  const clock = { now: Date.parse('2026-12-23T08:00:00+07:00'), step: 1 };
  vi.spyOn(Date, 'now').mockImplementation(() => (clock.now += clock.step));
  return clock;
}

async function selectCustomer(name: string) {
  const input = await screen.findByRole<HTMLInputElement>('combobox', { name: 'Khách hàng' });
  await waitFor(() => expect(input.disabled).toBe(false));
  fireEvent.click(input);
  const opt = await screen.findByRole('option', { name });
  fireEvent.click(opt);
}

describe('SLA-01 CustomerConfigPanel (11-5, 11-12, 11-19, 11-11)', () => {
  let media: MockMediaController;

  beforeEach(async () => {
    customerFieldSpy.mounts = 0;
    clearScopedWriteState();
    installClock();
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
        const b = opts?.body as Record<string, unknown>;
        current = {
          customer_id: 101,
          feedback_threshold_minutes: b['feedback_threshold_minutes'] as number,
          early_arrival_warn_minutes: b['early_arrival_warn_minutes'] as number,
          subtract_pause: b['subtract_pause'] as boolean,
          running_hours_per_day: b['running_hours_per_day'] as number,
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
    await waitForSafe(() => putBodies.length === 1, 'Bấm Lưu phải gửi đúng số PUT mong đợi');
    expect(putBodies[0]).toStrictEqual({
      feedback_threshold_minutes: 30,
      early_arrival_warn_minutes: 180,
      subtract_pause: false,
      running_hours_per_day: 13,
      base_version: null,
    });

    await waitFor(() => expect(screen.queryByTestId('sla-config-default-badge')).toBeNull());
    expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Lưu cấu hình' }).disabled).toBe(
      true,
    );

    fireEvent.change(screen.getByTestId('sla-config-running-hours'), { target: { value: '16' } });
    fireEvent.click(screen.getByRole('button', { name: 'Lưu cấu hình' }));
    await waitForSafe(() => putBodies.length === 2, 'Bấm Lưu phải gửi đúng số PUT mong đợi');
    expect(putBodies[1]?.['base_version']).toBe(1);
    expect(putBodies[1]?.['running_hours_per_day']).toBe(16);
  });

  it('11-12: missing customer.view locks panel with permission message in vi/en and never mounts CustomerField or fetches customers', async () => {
    const requestSpy = vi.spyOn(http, 'request').mockResolvedValue([]);
    renderPanel(['sla.manage']);

    expectSafe(
      document.body.textContent?.includes('Thiếu quyền Xem khách hàng') === true,
      'Thiếu customer.view phải nêu rõ quyền cần cấp tiếng Việt',
    );
    expect(customerFieldSpy.mounts).toBe(0);
    expect(requestSpy).toHaveBeenCalledTimes(0);

    await act(async () => {
      await i18n.changeLanguage('en');
    });
    expectSafe(
      document.body.textContent?.includes('Missing permission View customers') === true,
      'Thiếu customer.view phải nêu rõ quyền cần cấp tiếng Anh',
    );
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

  it('11-11.1: config 409 STALE_VERSION keeps draft, locks Save, and fires 0 auto PUT after loading latest', async () => {
    let putCount = 0;
    let gets = 0;
    vi.spyOn(http, 'request').mockImplementation((method, path) => {
      if (path === '/customers') {
        return Promise.resolve(CUSTOMERS_PAGE);
      }
      if (path === '/customers/101/sla-config' && method === 'GET') {
        gets += 1;
        return Promise.resolve(
          makeConfig(101, {
            is_default: false,
            rule_version: gets === 1 ? 2 : 3,
            running_hours_per_day: gets === 1 ? 13 : 16,
          }),
        );
      }
      if (method === 'PUT') {
        putCount += 1;
        return Promise.reject(
          new ApiRequestError(409, 'STALE_VERSION', 'stale', { current_version: 3 }),
        );
      }
      return Promise.resolve([]);
    });

    renderPanel();
    await selectCustomer('Ngân hàng A');
    const fbInput = await screen.findByTestId<HTMLInputElement>('sla-config-feedback');
    fireEvent.change(fbInput, { target: { value: '45' } });
    fireEvent.click(screen.getByRole('button', { name: 'Lưu cấu hình' }));

    await screen.findByTestId('stale-load-latest');
    expect(fbInput.value).toBe('45');
    expect(fbInput.readOnly).toBe(true);
    expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Lưu cấu hình' }).disabled).toBe(
      true,
    );
    expect(putCount).toBe(1);

    fireEvent.click(screen.getByTestId('stale-load-latest'));
    await screen.findByTestId('stale-merge');
    expect(putCount).toBe(1);
    expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Lưu cấu hình' }).disabled).toBe(
      true,
    );
  });

  it('11-11.2: config merge with non-overlapping change sends both changes with new base_version', async () => {
    let serverConfig = makeConfig(101, { is_default: false, rule_version: 2 });
    let failFirstPut = true;
    const putBodies: Array<Record<string, unknown>> = [];

    vi.spyOn(http, 'request').mockImplementation((method, path, opts) => {
      if (path === '/customers') {
        return Promise.resolve(CUSTOMERS_PAGE);
      }
      if (path === '/customers/101/sla-config' && method === 'GET') {
        return Promise.resolve(serverConfig);
      }
      if (method === 'PUT') {
        if (failFirstPut) {
          failFirstPut = false;
          serverConfig = makeConfig(101, {
            is_default: false,
            rule_version: 3,
            running_hours_per_day: 16,
          });
          return Promise.reject(new ApiRequestError(409, 'STALE_VERSION', 'stale'));
        }
        putBodies.push(opts?.body as Record<string, unknown>);
        return Promise.resolve(
          makeConfig(101, {
            is_default: false,
            rule_version: 4,
            feedback_threshold_minutes: 45,
            running_hours_per_day: 16,
          }),
        );
      }
      return Promise.resolve([]);
    });

    renderPanel();
    await selectCustomer('Ngân hàng A');
    fireEvent.change(await screen.findByTestId('sla-config-feedback'), { target: { value: '45' } });
    fireEvent.click(screen.getByRole('button', { name: 'Lưu cấu hình' }));
    await screen.findByTestId('stale-load-latest');
    fireEvent.click(screen.getByTestId('stale-load-latest'));
    await screen.findByTestId('stale-merge');
    fireEvent.click(screen.getByTestId('stale-merge'));

    await waitFor(() => expect(screen.queryByTestId('stale-merge')).toBeNull());
    expect(putBodies).toHaveLength(0);
    fireEvent.click(screen.getByRole('button', { name: 'Lưu cấu hình' }));
    await waitForSafe(() => putBodies.length === 1, 'Bấm Lưu phải gửi đúng số PUT mong đợi');
    expect(putBodies[0]).toStrictEqual({
      feedback_threshold_minutes: 45,
      early_arrival_warn_minutes: 180,
      subtract_pause: false,
      running_hours_per_day: 16,
      base_version: 3,
    });
  });

  it('11-11.3: config overlapping conflicts lock Save until ALL resolved; mine vs theirs yields exact bodies', async () => {
    let serverConfig = makeConfig(101, { is_default: false, rule_version: 2 });
    let failFirstPut = true;
    const putBodies: Array<Record<string, unknown>> = [];

    vi.spyOn(http, 'request').mockImplementation((method, path, opts) => {
      if (path === '/customers') {
        return Promise.resolve(CUSTOMERS_PAGE);
      }
      if (path === '/customers/101/sla-config' && method === 'GET') {
        return Promise.resolve(serverConfig);
      }
      if (method === 'PUT') {
        if (failFirstPut) {
          failFirstPut = false;
          serverConfig = makeConfig(101, {
            is_default: false,
            rule_version: 5,
            feedback_threshold_minutes: 90,
            running_hours_per_day: 18,
          });
          return Promise.reject(new ApiRequestError(409, 'STALE_VERSION', 'stale'));
        }
        putBodies.push(opts?.body as Record<string, unknown>);
        serverConfig = makeConfig(101, {
          is_default: false,
          rule_version: 6,
          feedback_threshold_minutes: (opts?.body as Record<string, unknown>)[
            'feedback_threshold_minutes'
          ] as number,
          early_arrival_warn_minutes: (opts?.body as Record<string, unknown>)[
            'early_arrival_warn_minutes'
          ] as number,
          running_hours_per_day: (opts?.body as Record<string, unknown>)[
            'running_hours_per_day'
          ] as number,
        });
        return Promise.resolve(serverConfig);
      }
      return Promise.resolve([]);
    });

    const first = renderPanel();
    await selectCustomer('Ngân hàng A');
    fireEvent.change(await screen.findByTestId('sla-config-feedback'), { target: { value: '60' } });
    fireEvent.change(screen.getByTestId('sla-config-running-hours'), { target: { value: '15' } });
    fireEvent.change(screen.getByTestId('sla-config-warn'), { target: { value: '240' } });
    fireEvent.click(screen.getByRole('button', { name: 'Lưu cấu hình' }));
    await screen.findByTestId('stale-load-latest');
    fireEvent.click(screen.getByTestId('stale-load-latest'));
    await screen.findByTestId('stale-merge');
    fireEvent.click(screen.getByTestId('stale-merge'));

    await screen.findByTestId('stale-choose-mine-feedback_threshold_minutes');
    await screen.findByTestId('stale-choose-mine-running_hours_per_day');
    expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Lưu cấu hình' }).disabled).toBe(
      true,
    );

    // Selecting 1 of 2 keeps Save disabled
    fireEvent.click(screen.getByTestId('stale-choose-mine-feedback_threshold_minutes'));
    expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Lưu cấu hình' }).disabled).toBe(
      true,
    );

    // Selecting 2nd unlocks Save -> submit mine
    fireEvent.click(screen.getByTestId('stale-choose-mine-running_hours_per_day'));
    expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Lưu cấu hình' }).disabled).toBe(
      false,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Lưu cấu hình' }));
    await waitForSafe(() => putBodies.length === 1, 'Bấm Lưu phải gửi đúng số PUT mong đợi');
    expect(putBodies[0]).toStrictEqual({
      feedback_threshold_minutes: 60,
      early_arrival_warn_minutes: 240,
      subtract_pause: false,
      running_hours_per_day: 15,
      base_version: 5,
    });
    first.unmount();

    // Second pass: choose theirs for both conflicts while keeping non-conflicting warn=240
    serverConfig = makeConfig(101, { is_default: false, rule_version: 2 });
    failFirstPut = true;
    clearScopedWriteState();
    renderPanel();
    await selectCustomer('Ngân hàng A');
    fireEvent.change(await screen.findByTestId('sla-config-feedback'), { target: { value: '60' } });
    fireEvent.change(screen.getByTestId('sla-config-running-hours'), { target: { value: '15' } });
    fireEvent.change(screen.getByTestId('sla-config-warn'), { target: { value: '240' } });
    fireEvent.click(screen.getByRole('button', { name: 'Lưu cấu hình' }));
    await screen.findByTestId('stale-load-latest');
    fireEvent.click(screen.getByTestId('stale-load-latest'));
    await screen.findByTestId('stale-merge');
    fireEvent.click(screen.getByTestId('stale-merge'));

    fireEvent.click(await screen.findByTestId('stale-choose-theirs-feedback_threshold_minutes'));
    fireEvent.click(screen.getByTestId('stale-choose-theirs-running_hours_per_day'));
    fireEvent.click(screen.getByRole('button', { name: 'Lưu cấu hình' }));
    await waitForSafe(() => putBodies.length === 2, 'Bấm Lưu phải gửi đúng số PUT mong đợi');
    expect(putBodies[1]).toStrictEqual({
      feedback_threshold_minutes: 90,
      early_arrival_warn_minutes: 240,
      subtract_pause: false,
      running_hours_per_day: 18,
      base_version: 5,
    });
  });

  it('11-11.4: config discard replaces inputs with latest and fires 0 PUT', async () => {
    let serverConfig = makeConfig(101, { is_default: false, rule_version: 2 });
    let putCount = 0;

    vi.spyOn(http, 'request').mockImplementation((method, path) => {
      if (path === '/customers') {
        return Promise.resolve(CUSTOMERS_PAGE);
      }
      if (path === '/customers/101/sla-config' && method === 'GET') {
        return Promise.resolve(serverConfig);
      }
      if (method === 'PUT') {
        putCount += 1;
        serverConfig = makeConfig(101, {
          is_default: false,
          rule_version: 7,
          feedback_threshold_minutes: 120,
        });
        return Promise.reject(new ApiRequestError(409, 'STALE_VERSION', 'stale'));
      }
      return Promise.resolve([]);
    });

    renderPanel();
    await selectCustomer('Ngân hàng A');
    fireEvent.change(await screen.findByTestId('sla-config-feedback'), { target: { value: '75' } });
    fireEvent.click(screen.getByRole('button', { name: 'Lưu cấu hình' }));
    await screen.findByTestId('stale-load-latest');
    fireEvent.click(screen.getByTestId('stale-load-latest'));
    await screen.findByTestId('stale-discard');
    fireEvent.click(screen.getByTestId('stale-discard'));

    expect(screen.getByTestId<HTMLInputElement>('sla-config-feedback').value).toBe('120');
    expect(putCount).toBe(1);
  });

  it('11-11.5: config GET failure after 409 keeps draft, locks Save, and retry GET recovers', async () => {
    let gets = 0;
    vi.spyOn(http, 'request').mockImplementation((method, path) => {
      if (path === '/customers') {
        return Promise.resolve(CUSTOMERS_PAGE);
      }
      if (path === '/customers/101/sla-config' && method === 'GET') {
        gets += 1;
        if (gets === 1) {
          return Promise.resolve(makeConfig(101, { is_default: false, rule_version: 2 }));
        }
        if (gets === 2) {
          return Promise.reject(new Error('network'));
        }
        return Promise.resolve(makeConfig(101, { is_default: false, rule_version: 3 }));
      }
      if (method === 'PUT') {
        return Promise.reject(new ApiRequestError(409, 'STALE_VERSION', 'stale'));
      }
      return Promise.resolve([]);
    });

    const { queryClient } = renderPanel();
    await selectCustomer('Ngân hàng A');
    const fbInput = await screen.findByTestId<HTMLInputElement>('sla-config-feedback');
    fireEvent.change(fbInput, { target: { value: '45' } });
    fireEvent.click(screen.getByRole('button', { name: 'Lưu cấu hình' }));
    await screen.findByTestId('stale-load-latest');

    fireEvent.click(screen.getByTestId('stale-load-latest'));
    await screen.findByTestId('stale-retry-load');
    expect(fbInput.value).toBe('45');
    expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Lưu cấu hình' }).disabled).toBe(
      true,
    );

    // Nguồn ổn định trở lại nhờ GET nền, nhưng người dùng chưa tải bản mới: vẫn khóa Lưu.
    await act(async () => {
      await queryClient.refetchQueries({ queryKey: slaKeys.getSlaConfig(ME_ID, 101) });
    });
    const state = queryClient.getQueryState(slaKeys.getSlaConfig(ME_ID, 101));
    expectSafe(
      state?.status === 'success' && state.fetchStatus === 'idle' && !state.isInvalidated,
      'Nguồn phải ổn định trở lại',
    );
    expectSafe(
      screen.queryByTestId('stale-retry-load') !== null,
      'Khối xung đột phải còn ở pha tải lỗi',
    );
    expect(screen.getByTestId<HTMLButtonElement>('sla-config-save').disabled).toBe(true);
    expect(fbInput.value).toBe('45');

    fireEvent.click(screen.getByTestId('stale-retry-load'));
    await screen.findByTestId('stale-merge');
    expect(gets).toBe(4);
  });

  it.each([
    {
      name: 'đường dẫn lạ 400',
      error: new ApiRequestError(400, 'VALIDATION_FAILED', 'raw cfg 400', {
        issues: [{ path: ['unknown_cfg_field'], message: 'raw cfg issue' }],
      }),
      vi: 'Dữ liệu nhập chưa hợp lệ',
      en: 'invalid',
      forbidden: ['raw cfg 400', 'raw cfg issue', 'unknown_cfg_field', 'VALIDATION_FAILED'],
    },
    {
      name: '404',
      error: new ApiRequestError(404, 'NOT_FOUND', 'raw cfg 404'),
      vi: 'Không tìm thấy dữ liệu yêu cầu',
      en: 'not found',
      forbidden: ['raw cfg 404', 'NOT_FOUND'],
    },
    {
      name: '429 LOCK_TIMEOUT',
      error: new ApiRequestError(429, 'RATE_LIMITED', 'raw cfg 429', {
        reason: 'LOCK_TIMEOUT',
        current_version: 88888,
      }),
      vi: 'Hệ thống đang bận xử lý dữ liệu liên quan',
      en: 'related data',
      forbidden: ['raw cfg 429', '88888', 'RATE_LIMITED', 'LOCK_TIMEOUT'],
    },
  ])(
    '11-13.3: PUT cấu hình lỗi $name hiện câu dịch chung vi/en, không lộ dữ liệu thô, giữ nháp và lưu lại được',
    async ({ error, vi: viText, en: enText, forbidden }) => {
      let puts = 0;
      vi.spyOn(http, 'request').mockImplementation((method, path) => {
        if (path === '/customers') {
          return Promise.resolve(CUSTOMERS_PAGE);
        }
        if (method === 'PUT') {
          puts += 1;
          return Promise.reject(error);
        }
        return Promise.resolve(makeConfig(101, { is_default: false, rule_version: 2 }));
      });
      const pageShows = (text: string) => document.body.textContent?.includes(text) === true;
      const saveButton = () => screen.getByTestId<HTMLButtonElement>('sla-config-save');

      renderPanel();
      await selectCustomer('Ngân hàng A');
      const fbInput = await screen.findByTestId<HTMLInputElement>('sla-config-feedback');
      fireEvent.change(fbInput, { target: { value: '55' } });
      fireEvent.click(saveButton());

      await waitForSafe(
        () => pageShows(viText),
        'Lỗi PUT cấu hình phải hiện câu dịch chung tiếng Việt',
      );
      expectSafe(
        !forbidden.some(pageShows),
        'Tiếng Việt không được lộ message, mã lỗi hay phiên bản',
      );
      expect(fbInput.value).toBe('55');
      expect(saveButton().disabled).toBe(false);

      await act(async () => {
        await i18n.changeLanguage('en');
      });
      expectSafe(pageShows(enText), 'Lỗi PUT cấu hình phải đổi sang tiếng Anh');
      expectSafe(
        !forbidden.some(pageShows),
        'Tiếng Anh không được lộ message, mã lỗi hay phiên bản',
      );

      fireEvent.click(saveButton());
      await waitForSafe(() => puts === 2, 'Bấm Lưu lại phải gửi thêm một PUT');
    },
  );
});
