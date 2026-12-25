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

function renderPanel(
  permissions: Permission[] = ['sla.manage', 'customer.view'],
  queryClient = createTestQueryClient(),
) {
  const session = createFakeSession({
    me: makeMe({ id: ME_ID, permissions }),
    scopeGeneration: 1,
  });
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

describe('SLA-01 CustomerConfigPanel draftSeq lifecycle (B-01, B-05, R-02..R-06, R-15)', () => {
  let media: MockMediaController;
  let clock: ReturnType<typeof installClock>;

  beforeEach(async () => {
    clearScopedWriteState();
    clock = installClock();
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

  it('B-01: A -> keep submit callback -> switch to B -> switch back to A -> invoking old A callback triggers 0 PUT', async () => {
    const putSpy = vi.fn();
    vi.spyOn(http, 'request').mockImplementation((method, path) => {
      if (path === '/customers') return Promise.resolve(CUSTOMERS_PAGE);
      if (path === '/customers/101/sla-config' && method === 'GET') {
        return Promise.resolve(makeConfig(101, { running_hours_per_day: 13 }));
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
    const oldSubmitA = getReactOnSubmit(screen.getByTestId<HTMLFormElement>('sla-config-form'));

    await selectCustomer('Ngân hàng B');
    await waitFor(() =>
      expect(screen.getByTestId<HTMLInputElement>('sla-config-running-hours').value).toBe('16'),
    );
    await selectCustomer('Ngân hàng A');
    await waitFor(() =>
      expect(screen.getByTestId<HTMLInputElement>('sla-config-running-hours').value).toBe('13'),
    );

    act(() => {
      oldSubmitA({ preventDefault: () => {} });
    });
    expect(putSpy).toHaveBeenCalledTimes(0);
  });

  it('B-05a: S1 config cache invalidated with refetchType none before invoking saved callback triggers 0 PUT', async () => {
    const putSpy = vi.fn();
    vi.spyOn(http, 'request').mockImplementation((method, path) => {
      if (path === '/customers') return Promise.resolve(CUSTOMERS_PAGE);
      if (path === '/customers/101/sla-config' && method === 'GET') {
        return Promise.resolve(makeConfig(101));
      }
      if (method === 'PUT') putSpy();
      return Promise.resolve(makeConfig(101));
    });

    const { queryClient } = renderPanel();
    await selectCustomer('Ngân hàng A');
    await screen.findByTestId('sla-config-running-hours');
    const submitFn = getReactOnSubmit(screen.getByTestId<HTMLFormElement>('sla-config-form'));

    await act(async () => {
      await queryClient.invalidateQueries({
        queryKey: slaKeys.getSlaConfig(ME_ID, 101),
        refetchType: 'none',
      });
    });
    act(() => {
      submitFn({ preventDefault: () => {} });
    });
    expect(putSpy).toHaveBeenCalledTimes(0);
  });

  it('B-05b: S1 config GET refetching before invoking saved callback triggers 0 PUT', async () => {
    const putSpy = vi.fn();
    const refetchDef = createDeferred<SlaConfigDto>();
    let gets = 0;
    vi.spyOn(http, 'request').mockImplementation((method, path) => {
      if (path === '/customers') return Promise.resolve(CUSTOMERS_PAGE);
      if (path === '/customers/101/sla-config' && method === 'GET') {
        gets += 1;
        return gets === 1 ? Promise.resolve(makeConfig(101)) : refetchDef.promise;
      }
      if (method === 'PUT') putSpy();
      return Promise.resolve(makeConfig(101));
    });

    const { queryClient } = renderPanel();
    await selectCustomer('Ngân hàng A');
    await screen.findByTestId('sla-config-running-hours');
    const submitFn = getReactOnSubmit(screen.getByTestId<HTMLFormElement>('sla-config-form'));

    act(() => {
      void queryClient.refetchQueries({ queryKey: slaKeys.getSlaConfig(ME_ID, 101) });
    });
    act(() => {
      submitFn({ preventDefault: () => {} });
    });
    expect(putSpy).toHaveBeenCalledTimes(0);
  });

  it('B-05c: S1 config GET error before invoking saved callback triggers 0 PUT', async () => {
    const putSpy = vi.fn();
    const refetchDef = createDeferred<SlaConfigDto>();
    let gets = 0;
    vi.spyOn(http, 'request').mockImplementation((method, path) => {
      if (path === '/customers') return Promise.resolve(CUSTOMERS_PAGE);
      if (path === '/customers/101/sla-config' && method === 'GET') {
        gets += 1;
        return gets === 1 ? Promise.resolve(makeConfig(101)) : refetchDef.promise;
      }
      if (method === 'PUT') putSpy();
      return Promise.resolve(makeConfig(101));
    });

    const { queryClient } = renderPanel();
    await selectCustomer('Ngân hàng A');
    await screen.findByTestId('sla-config-running-hours');
    const submitFn = getReactOnSubmit(screen.getByTestId<HTMLFormElement>('sla-config-form'));

    let refetchPromise: Promise<void>;
    act(() => {
      refetchPromise = queryClient.refetchQueries({ queryKey: slaKeys.getSlaConfig(ME_ID, 101) });
    });
    await act(async () => {
      refetchDef.reject(new ApiRequestError(500, 'INTERNAL_ERROR', 'err'));
      await refetchPromise!.catch(() => {});
    });
    act(() => {
      submitFn({ preventDefault: () => {} });
    });
    expect(putSpy).toHaveBeenCalledTimes(0);
  });

  it('R-04: switching customer while only 1 conflict field is unresolved prompts unsaved dialog and Stay preserves mine/theirs/choices', async () => {
    let serverA = makeConfig(101, {
      is_default: false,
      rule_version: 2,
      feedback_threshold_minutes: 30,
    });
    let firstPut = true;
    vi.spyOn(http, 'request').mockImplementation((method, path) => {
      if (path === '/customers') return Promise.resolve(CUSTOMERS_PAGE);
      if (path === '/customers/101/sla-config' && method === 'GET') return Promise.resolve(serverA);
      if (path === '/customers/102/sla-config' && method === 'GET') {
        return Promise.resolve(makeConfig(102, { running_hours_per_day: 20 }));
      }
      if (method === 'PUT' && firstPut) {
        firstPut = false;
        serverA = makeConfig(101, {
          is_default: false,
          rule_version: 3,
          feedback_threshold_minutes: 90,
        });
        return Promise.reject(new ApiRequestError(409, 'STALE_VERSION', 'stale'));
      }
      return Promise.resolve(serverA);
    });

    renderPanel();
    await selectCustomer('Ngân hàng A');
    // Edit ONLY 1 field -> server edits same field -> after Merge, draft === base (isDirty === false!)
    fireEvent.change(await screen.findByTestId('sla-config-feedback'), { target: { value: '60' } });
    fireEvent.click(screen.getByTestId('sla-config-save'));
    await screen.findByTestId('stale-load-latest');
    fireEvent.click(screen.getByTestId('stale-load-latest'));
    await screen.findByTestId('stale-merge');
    fireEvent.click(screen.getByTestId('stale-merge'));
    await screen.findByTestId('stale-choose-mine-feedback_threshold_minutes');

    // Attempt switching to B -> MUST prompt even though draft === base
    await selectCustomer('Ngân hàng B');
    await waitForSafe(
      () => screen.queryByTestId('sla-config-unsaved-stay') !== null,
      'Còn ô xung đột chưa chọn thì phải hỏi trước khi đổi khách hàng',
    );
    fireEvent.click(screen.getByTestId('sla-config-unsaved-stay'));
    await waitFor(() => expect(screen.queryByTestId('sla-config-unsaved-stay')).toBeNull());

    // Stay keeps conflict panel, mine=60, theirs=90, and allows choosing mine
    const panel = screen.getByTestId('stale-version-panel');
    expectSafe(
      panel.textContent?.includes('60') === true && panel.textContent?.includes('90') === true,
      'Ở lại phải giữ nguyên giá trị của tôi và bản mới đang xung đột',
    );
    fireEvent.click(screen.getByTestId('stale-choose-mine-feedback_threshold_minutes'));
    expect(screen.getByTestId<HTMLInputElement>('sla-config-feedback').value).toBe('60');
  });

  it.each([403, 404] as const)(
    'R-05a: GET A returning %i while unsaved switch modal is open closes modal and clears draft and stale state',
    async (status) => {
      let gets = 0;
      vi.spyOn(http, 'request').mockImplementation((_m, path) => {
        if (path === '/customers') return Promise.resolve(CUSTOMERS_PAGE);
        if (path === '/customers/101/sla-config') {
          gets += 1;
          if (gets === 1) return Promise.resolve(makeConfig(101));
          return Promise.reject(
            new ApiRequestError(status, status === 403 ? 'FORBIDDEN' : 'NOT_FOUND', 'denied'),
          );
        }
        return Promise.resolve([]);
      });

      const { queryClient } = renderPanel();
      await selectCustomer('Ngân hàng A');
      fireEvent.change(await screen.findByTestId('sla-config-running-hours'), {
        target: { value: '19' },
      });
      await selectCustomer('Ngân hàng B');
      await screen.findByTestId('sla-config-unsaved-stay');

      await act(async () => {
        await queryClient.refetchQueries({ queryKey: slaKeys.getSlaConfig(ME_ID, 101) });
      });

      await waitForSafe(
        () => screen.queryByTestId('sla-config-unsaved-stay') === null,
        '403/404 phải đóng hộp hỏi bỏ nháp',
      );
      expect(screen.queryByTestId('sla-config-running-hours')).toBeNull();
    },
  );

  it.each([
    [403, '409'],
    [404, '409'],
    [403, '500'],
    [404, '500'],
    [403, 'succeeded'],
    [404, 'succeeded'],
  ] as const)(
    'R-05b: PUT A pending -> GET A %i -> Retry gets 200 -> old PUT returning %s shows no error, conflict, or saved notice',
    async (status, outcome) => {
      const pendingUpdate = createDeferred<ScopedWriteResult<SlaConfigDto>>();
      const origUseConfig = slaQueries.useSlaConfigMutation;
      vi.spyOn(slaQueries, 'useSlaConfigMutation').mockImplementation((cid) => ({
        ...origUseConfig(cid),
        update: vi.fn(() => pendingUpdate.promise),
      }));

      let gets = 0;
      vi.spyOn(http, 'request').mockImplementation((_m, path) => {
        if (path === '/customers') return Promise.resolve(CUSTOMERS_PAGE);
        if (path === '/customers/101/sla-config') {
          gets += 1;
          if (gets === 2) {
            return Promise.reject(
              new ApiRequestError(status, status === 403 ? 'FORBIDDEN' : 'NOT_FOUND', 'denied'),
            );
          }
          return Promise.resolve(makeConfig(101, { running_hours_per_day: 13 }));
        }
        return Promise.resolve([]);
      });

      const { queryClient } = renderPanel();
      await selectCustomer('Ngân hàng A');
      await screen.findByTestId('sla-config-running-hours');
      fireEvent.click(screen.getByTestId('sla-config-save'));

      // GET #2 returns 403/404 -> Retry GET #3 returns 200 (rebuilds form with new draftSeq)
      await act(async () => {
        await queryClient.refetchQueries({ queryKey: slaKeys.getSlaConfig(ME_ID, 101) });
      });
      fireEvent.click(await screen.findByRole('button', { name: 'Thử lại' }));
      await screen.findByTestId('sla-config-running-hours');

      // Now old PUT resolves
      await act(async () => {
        if (outcome === '409') {
          pendingUpdate.resolve({
            status: 'error',
            error: new ApiRequestError(409, 'STALE_VERSION', 'stale'),
          });
        } else if (outcome === '500') {
          pendingUpdate.resolve({
            status: 'error',
            error: new ApiRequestError(500, 'INTERNAL_ERROR', 'boom'),
          });
        } else {
          pendingUpdate.resolve({
            status: 'succeeded',
            data: makeConfig(101, {
              is_default: false,
              rule_version: 1,
              running_hours_per_day: 22,
            }),
            writeCompletedAt: 2000,
          });
        }
        await pendingUpdate.promise;
      });

      expect(screen.queryByTestId('stale-version-panel')).toBeNull();
      expect(screen.queryByTestId('sla-config-saved-notice')).toBeNull();
      expectSafe(
        !document.body.textContent?.includes('Máy chủ gặp sự cố'),
        'Lỗi của PUT cũ không được hiện trên biểu mẫu mới dựng lại',
      );
      expect(screen.getByTestId<HTMLInputElement>('sla-config-running-hours').value).toBe('13');
    },
  );

  it('R-06: post-write GET returning v1 with fresh timestamp syncs pre-write default form to v1 and next save sends base_version 1', async () => {
    const putDeferred = createDeferred<SlaConfigDto>();
    const putBodies: Array<Record<string, unknown>> = [];
    let gets = 0;
    const defaultDto = makeConfig(101, { is_default: true, rule_version: null });
    const v1Dto = makeConfig(101, { is_default: false, rule_version: 1 });
    const v2Dto = makeConfig(101, {
      is_default: false,
      rule_version: 2,
      running_hours_per_day: 16,
    });

    vi.spyOn(http, 'request').mockImplementation((method, path, opts) => {
      if (path === '/customers') return Promise.resolve(CUSTOMERS_PAGE);
      if (path === '/customers/101/sla-config' && method === 'GET') {
        gets += 1;
        if (gets === 1) return Promise.resolve(defaultDto);
        if (gets === 2) return Promise.reject(new ApiRequestError(403, 'FORBIDDEN', 'denied'));
        if (gets === 3) return Promise.resolve(defaultDto);
        if (gets === 4) return Promise.resolve(v1Dto);
        return Promise.resolve(v2Dto);
      }
      if (path === '/customers/101/sla-config' && method === 'PUT') {
        putBodies.push(opts?.body as Record<string, unknown>);
        if (putBodies.length === 1) return putDeferred.promise;
        return Promise.resolve(v2Dto);
      }
      return Promise.resolve([]);
    });

    const { queryClient } = renderPanel();
    await selectCustomer('Ngân hàng A');
    await screen.findByTestId('sla-config-default-badge');
    fireEvent.click(screen.getByTestId('sla-config-save'));
    await waitFor(() => expect(putBodies).toHaveLength(1));

    // 403 arrives -> Retry GET #3 rebuilds form from pre-write defaultDto (new draftSeq)
    await act(async () => {
      await queryClient.refetchQueries({ queryKey: slaKeys.getSlaConfig(ME_ID, 101) });
    });
    fireEvent.click(await screen.findByRole('button', { name: 'Thử lại' }));
    await screen.findByTestId('sla-config-default-badge');

    // Old PUT succeeds -> runScopedWrite enters awaiting_reload & triggers GET #4 returning v1Dto
    await act(async () => {
      putDeferred.resolve(v1Dto);
      await putDeferred.promise;
    });

    // Form must sync to v1Dto: default badge gone, version 1 shown, next save sends base_version: 1
    await waitForSafe(
      () => screen.queryByTestId('sla-config-default-badge') === null,
      'GET mới sau ghi phải đồng bộ biểu mẫu sang v1',
    );
    await screen.findByTestId('sla-config-version');

    fireEvent.change(screen.getByTestId('sla-config-running-hours'), { target: { value: '16' } });
    fireEvent.click(screen.getByTestId('sla-config-save'));
    await waitFor(() => expect(putBodies).toHaveLength(2));
    expect(putBodies[1]?.['base_version']).toBe(1);
  });

  it('R-02: cancelled load-latest GET after config 409 keeps draft, locks Save, and shows retry', async () => {
    const cancelledGet = createDeferred<SlaConfigDto>();
    let gets = 0;
    const baseV2 = makeConfig(101, { is_default: false, rule_version: 2 });
    const freshV3 = makeConfig(101, {
      is_default: false,
      rule_version: 3,
      running_hours_per_day: 17,
    });

    vi.spyOn(http, 'request').mockImplementation((method, path) => {
      if (path === '/customers') return Promise.resolve(CUSTOMERS_PAGE);
      if (path === '/customers/101/sla-config' && method === 'GET') {
        gets += 1;
        if (gets === 1) return Promise.resolve(baseV2);
        if (gets === 2) return cancelledGet.promise;
        return Promise.resolve(freshV3);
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
    fireEvent.click(screen.getByTestId('sla-config-save'));

    await screen.findByTestId('stale-load-latest');
    expect(queryClient.getQueryState(slaKeys.getSlaConfig(ME_ID, 101))?.isInvalidated).toBe(true);

    fireEvent.click(screen.getByTestId('stale-load-latest'));
    await waitFor(() => expect(gets).toBe(2));
    await act(async () => {
      await queryClient.cancelQueries({ queryKey: ['sla'] });
    });

    await waitForSafe(
      () =>
        screen.queryByTestId('stale-merge') !== null ||
        screen.queryByTestId('stale-retry-load') !== null,
      'Lần tải bản mới phải kết thúc',
    );
    expectSafe(
      screen.queryByTestId('stale-merge') === null,
      'GET bị hủy thì không được nhận bản khôi phục từ cache làm bản mới',
    );
    expect(fbInput.value).toBe('45');
    expect(screen.getByTestId<HTMLButtonElement>('sla-config-save').disabled).toBe(true);

    fireEvent.click(screen.getByTestId('stale-retry-load'));
    await screen.findByTestId('stale-merge');
  });

  it('R-03: after choosing config conflicts, unavailable source locks Save and shows Reload; choice buttons disabled while saving', async () => {
    let gets = 0;
    let puts = 0;
    const pendingSecondPut = createDeferred<SlaConfigDto>();
    const baseV2 = makeConfig(101, { is_default: false, rule_version: 2 });
    const latestV3 = makeConfig(101, {
      is_default: false,
      rule_version: 3,
      feedback_threshold_minutes: 90,
    });
    const bgV4 = makeConfig(101, {
      is_default: false,
      rule_version: 4,
      feedback_threshold_minutes: 120,
    });
    const sentBodies: Array<Record<string, unknown>> = [];

    vi.spyOn(http, 'request').mockImplementation((method, path, opts) => {
      if (path === '/customers') return Promise.resolve(CUSTOMERS_PAGE);
      if (path === '/customers/101/sla-config' && method === 'GET') {
        gets += 1;
        if (gets === 1) return Promise.resolve(baseV2);
        if (gets === 2) return Promise.resolve(latestV3);
        if (gets === 3) return Promise.reject(new ApiRequestError(500, 'INTERNAL_ERROR', 'bg err'));
        return Promise.resolve(bgV4);
      }
      if (method === 'PUT') {
        puts += 1;
        if (puts === 1) return Promise.reject(new ApiRequestError(409, 'STALE_VERSION', 'stale'));
        sentBodies.push(opts?.body as Record<string, unknown>);
        return pendingSecondPut.promise;
      }
      return Promise.resolve([]);
    });

    const { queryClient } = renderPanel();
    await selectCustomer('Ngân hàng A');
    fireEvent.change(await screen.findByTestId('sla-config-feedback'), { target: { value: '60' } });
    fireEvent.click(screen.getByTestId('sla-config-save'));
    await screen.findByTestId('stale-load-latest');
    fireEvent.click(screen.getByTestId('stale-load-latest'));
    await screen.findByTestId('stale-merge');
    fireEvent.click(screen.getByTestId('stale-merge'));

    fireEvent.click(await screen.findByTestId('stale-choose-mine-feedback_threshold_minutes'));
    expect(screen.getByTestId<HTMLButtonElement>('sla-config-save').disabled).toBe(false);

    // Background GET #3 fails 500 -> Save locks & Reload appears
    await act(async () => {
      await queryClient.refetchQueries({ queryKey: slaKeys.getSlaConfig(ME_ID, 101) });
    });
    expect(screen.getByTestId<HTMLButtonElement>('sla-config-save').disabled).toBe(true);
    fireEvent.click(await screen.findByTestId('sla-config-retry-base'));
    await waitFor(() =>
      expect(screen.getByTestId<HTMLButtonElement>('sla-config-save').disabled).toBe(false),
    );

    // Click Save -> PUT pending -> choice buttons disabled, base stays v3 (S2!)
    fireEvent.click(screen.getByTestId('sla-config-save'));
    await waitFor(() => expect(sentBodies).toHaveLength(1));
    expect(sentBodies[0]?.['base_version']).toBe(3);
    expect(
      screen.getByTestId<HTMLButtonElement>('stale-choose-theirs-feedback_threshold_minutes')
        .disabled,
    ).toBe(true);
  });

  it.each([
    ['bằng', 0],
    ['nhỏ hơn', -1],
  ] as const)(
    'R-15: GET cấu hình sau ghi xong với mốc %s mốc ghi thì vẫn khóa, có nút Tải lại và 0 PUT thêm',
    async (_label, delta) => {
      let gets = 0;
      let puts = 0;
      const secondGet = createDeferred<SlaConfigDto>();
      const savedV1 = makeConfig(101, { is_default: false, rule_version: 1 });
      vi.spyOn(http, 'request').mockImplementation((method, path) => {
        if (path === '/customers') return Promise.resolve(CUSTOMERS_PAGE);
        if (method === 'PUT') {
          puts += 1;
          return Promise.resolve(savedV1);
        }
        gets += 1;
        if (gets === 1) return Promise.resolve(makeConfig(101));
        return gets === 2 ? secondGet.promise : Promise.resolve(savedV1);
      });

      const { queryClient } = renderPanel();
      await selectCustomer('Ngân hàng A');
      await screen.findByTestId('sla-config-running-hours');

      // Đứng đồng hồ: mốc ghi đúng bằng writeAt.
      const writeAt = clock.now + 1000;
      clock.step = 0;
      clock.now = writeAt;
      fireEvent.click(screen.getByTestId('sla-config-save'));
      await waitFor(() => expect(gets).toBe(2));

      clock.now = writeAt + delta;
      await act(async () => {
        secondGet.resolve(makeConfig(101));
        await secondGet.promise;
      });
      const state = queryClient.getQueryState(slaKeys.getSlaConfig(ME_ID, 101));
      expectSafe(
        state?.fetchStatus === 'idle' &&
          !state.isInvalidated &&
          state.dataUpdatedAt === writeAt + delta,
        'GET sau ghi phải xong với đúng mốc đã đặt',
      );
      await waitForSafe(
        () => screen.queryByTestId('sla-config-retry-reload') !== null,
        'Mốc chưa vượt mốc ghi phải có nút Tải lại',
      );

      clock.now = writeAt + 1;
      fireEvent.click(screen.getByTestId('sla-config-retry-reload'));
      await waitForSafe(
        () => screen.queryByTestId('sla-config-version') !== null,
        'GET mới hơn mốc ghi thì hiện lại biểu mẫu theo bản đã lưu',
      );
      expect(gets).toBe(3);
      expect(puts).toBe(1);
    },
  );
});
