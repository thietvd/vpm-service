import type { CreateCalendarBody, UpdateCalendarBody } from '@vpm/api-client';
import type {
  CreateSlaLevelInput,
  SlaConfigDto,
  SlaLevelDto,
  UpdateHolidaysInput,
  UpdateSlaConfigInput,
  UpdateSlaLevelInput,
  WorkCalendarDto,
} from '@vpm/shared';
import { act, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { expectSafe } from '../../e2e/helpers-core';
import { expectK7Invalidated, expectK7Untouched, seedK7Cache } from '../../test/helpers/k7';
import { createTestQueryClient } from '../../test/helpers/query';
import '../../test/helpers/safe-dom';
import { createFakeSession, makeMe } from '../../test/helpers/session';
import { http } from '../api/http';
import * as scopedWrites from './scoped-write';
import { clearScopedWriteState } from './scoped-write';
import {
  slaConfigLockId,
  slaKeys,
  useCalendarMutations,
  useGetSlaConfig,
  useListCalendars,
  useListSlaLevels,
  useSlaConfigMutation,
  useSlaLevelMutations,
} from './sla';

// Kỳ vọng viết thẳng, không nhập hằng của sản phẩm.
const EXPECTED_LEVEL_LOCK_ID = 'sla-levels';
const EXPECTED_CALENDAR_LOCK_ID = 'sla-calendars';
const EXPECTED_CANCEL_KEYS = [['sla']];
const EXPECTED_LEVEL_INVALIDATION_KEYS = [['sla'], ['equipment'], ['audit']];
const EXPECTED_OTHER_INVALIDATION_KEYS = [['sla'], ['audit']];
const ME_ID = 5;

const SAMPLE_LEVEL: SlaLevelDto = {
  id: 10,
  name: 'Mức A',
  active: true,
  commitments: { without_part: null, with_part: null },
  created_at: '2026-12-20T08:00:00+07:00',
  updated_at: '2026-12-20T08:00:00+07:00',
};

const SAMPLE_CONFIG: SlaConfigDto = {
  customer_id: 22,
  feedback_threshold_minutes: 30,
  early_arrival_warn_minutes: 180,
  subtract_pause: false,
  running_hours_per_day: 13,
  rule_version: 1,
  is_default: false,
};

const SAMPLE_CALENDAR: WorkCalendarDto = {
  id: 41,
  customer_id: 22,
  station_id: null,
  weekday_start: '08:30',
  weekday_end: '18:00',
  saturday_start: null,
  saturday_end: null,
  sunday_start: null,
  sunday_end: null,
  timezone: '+07:00',
  version: 1,
  effective_from: '2026-12-20T08:00:00+07:00',
  holidays: [],
  can_edit: true,
  created_at: '2026-12-20T08:00:00+07:00',
  updated_at: '2026-12-20T08:00:00+07:00',
};

const CREATE_LEVEL_INPUT: CreateSlaLevelInput = { name: 'Mức Mới', active: true };
const UPDATE_LEVEL_INPUT: UpdateSlaLevelInput = { name: 'Mức Sửa' };
const UPDATE_CONFIG_INPUT: UpdateSlaConfigInput = {
  feedback_threshold_minutes: 30,
  early_arrival_warn_minutes: 180,
  subtract_pause: false,
  running_hours_per_day: 13,
  base_version: null,
};
const CREATE_CALENDAR_INPUT: CreateCalendarBody = {
  customer_id: 22,
  station_id: null,
  weekday_start: '08:30',
  weekday_end: '18:00',
  saturday_start: null,
  saturday_end: null,
  sunday_start: null,
  sunday_end: null,
};
const UPDATE_CALENDAR_INPUT: UpdateCalendarBody = {
  weekday_start: '08:00',
  weekday_end: '17:30',
  saturday_start: null,
  saturday_end: null,
  sunday_start: null,
  sunday_end: null,
  base_version: 1,
};
const UPDATE_HOLIDAYS_INPUT: UpdateHolidaysInput = {
  calendar_id: 41,
  base_version: 1,
  holidays: [{ date: '2027-01-01', name: 'Tết Dương lịch' }],
};

function sameKeys(
  actual: readonly (readonly unknown[])[],
  expected: readonly (readonly unknown[])[],
): boolean {
  return JSON.stringify(actual) === JSON.stringify(expected);
}

function setupAllMutations(permissions: string[] = ['sla.manage'], scopeGeneration = 4) {
  const refreshSession = vi.fn(() => Promise.resolve(makeMe({ id: ME_ID })));
  const session = createFakeSession({
    me: makeMe({ id: ME_ID, permissions }),
    scopeGeneration,
    refreshSession,
  });
  const queryClient = createTestQueryClient();
  const hook = renderHook(
    () => ({
      levels: useSlaLevelMutations(),
      config: useSlaConfigMutation(22),
      calendars: useCalendarMutations(),
    }),
    { wrapper: session.createWrapper(queryClient) },
  );
  return { session, queryClient, hook, refreshSession };
}

describe('queries/sla (Task 11 — 11-W1)', () => {
  beforeEach(() => {
    clearScopedWriteState();
  });

  afterEach(() => {
    vi.restoreAllMocks();
    clearScopedWriteState();
  });

  it('11-W1: read hooks require sla.manage, skip null customerId, and use exact K7 keys', async () => {
    const requestSpy = vi.spyOn(http, 'request').mockImplementation((_method, path) => {
      if (path === '/sla/levels') {
        return Promise.resolve([SAMPLE_LEVEL]);
      }
      if (path === '/sla/calendars') {
        return Promise.resolve([SAMPLE_CALENDAR]);
      }
      return Promise.resolve(SAMPLE_CONFIG);
    });

    const useReads = (customerId: number | null) => {
      useListSlaLevels();
      useGetSlaConfig(customerId);
      useListCalendars();
    };

    const denied = createFakeSession({ me: makeMe({ id: ME_ID, permissions: ['customer.view'] }) });
    const deniedHook = renderHook(() => useReads(22), {
      wrapper: denied.createWrapper(createTestQueryClient()),
    });
    expect(requestSpy).toHaveBeenCalledTimes(0);
    deniedHook.unmount();

    const allowed = createFakeSession({ me: makeMe({ id: ME_ID, permissions: ['sla.manage'] }) });
    const queryClient = createTestQueryClient();
    const hook = renderHook<void, { customerId: number | null }>(
      ({ customerId }) => useReads(customerId),
      {
        wrapper: allowed.createWrapper(queryClient),
        initialProps: { customerId: null },
      },
    );

    await waitFor(() => expect(requestSpy).toHaveBeenCalledTimes(2));
    hook.rerender({ customerId: 22 });
    await waitFor(() => {
      expectSafe(
        queryClient.getQueryState(['sla', 'listSlaLevels', ME_ID])?.status === 'success' &&
          queryClient.getQueryState(['sla', 'getSlaConfig', ME_ID, 22])?.status === 'success' &&
          queryClient.getQueryState(['sla', 'listCalendars', ME_ID])?.status === 'success',
        'Ba nguồn đọc SLA phải ghi đúng khóa cache K7',
      );
    });

    expectSafe(
      sameKeys(
        [
          slaKeys.listSlaLevels(ME_ID),
          slaKeys.getSlaConfig(ME_ID, 22),
          slaKeys.listCalendars(ME_ID),
        ],
        [
          ['sla', 'listSlaLevels', 5],
          ['sla', 'getSlaConfig', 5, 22],
          ['sla', 'listCalendars', 5],
        ],
      ),
      'Hàm dựng khóa slaKeys phải khớp hợp đồng',
    );
  });

  it('11-W1: every write passes exact lockId, permission ready, expectedScope, cancelKeys, invalidateKeys, and refreshSession never', async () => {
    const coreSpy = vi.spyOn(scopedWrites, 'runScopedWrite');
    vi.spyOn(http, 'request').mockImplementation((_method, path) => {
      if (path.startsWith('/sla/levels')) {
        return Promise.resolve(SAMPLE_LEVEL);
      }
      if (path.includes('/sla-config')) {
        return Promise.resolve(SAMPLE_CONFIG);
      }
      return Promise.resolve(SAMPLE_CALENDAR);
    });

    const cases = [
      {
        name: 'level.create',
        lockId: EXPECTED_LEVEL_LOCK_ID,
        invalidateKeys: EXPECTED_LEVEL_INVALIDATION_KEYS,
        run: (h: ReturnType<typeof setupAllMutations>['hook']['result']['current']) =>
          h.levels.create({ input: CREATE_LEVEL_INPUT, expectedScope: 4 }),
      },
      {
        name: 'level.update',
        lockId: EXPECTED_LEVEL_LOCK_ID,
        invalidateKeys: EXPECTED_LEVEL_INVALIDATION_KEYS,
        run: (h: ReturnType<typeof setupAllMutations>['hook']['result']['current']) =>
          h.levels.update({ id: 10, input: UPDATE_LEVEL_INPUT, expectedScope: 4 }),
      },
      {
        name: 'config.update',
        lockId: 'sla-config:22',
        invalidateKeys: EXPECTED_OTHER_INVALIDATION_KEYS,
        run: (h: ReturnType<typeof setupAllMutations>['hook']['result']['current']) =>
          h.config.update({ customerId: 22, input: UPDATE_CONFIG_INPUT, expectedScope: 4 }),
      },
      {
        name: 'calendar.create',
        lockId: EXPECTED_CALENDAR_LOCK_ID,
        invalidateKeys: EXPECTED_OTHER_INVALIDATION_KEYS,
        run: (h: ReturnType<typeof setupAllMutations>['hook']['result']['current']) =>
          h.calendars.create({ input: CREATE_CALENDAR_INPUT, expectedScope: 4 }),
      },
      {
        name: 'calendar.update',
        lockId: EXPECTED_CALENDAR_LOCK_ID,
        invalidateKeys: EXPECTED_OTHER_INVALIDATION_KEYS,
        run: (h: ReturnType<typeof setupAllMutations>['hook']['result']['current']) =>
          h.calendars.update({ id: 41, input: UPDATE_CALENDAR_INPUT, expectedScope: 4 }),
      },
      {
        name: 'calendar.updateHolidays',
        lockId: EXPECTED_CALENDAR_LOCK_ID,
        invalidateKeys: EXPECTED_OTHER_INVALIDATION_KEYS,
        run: (h: ReturnType<typeof setupAllMutations>['hook']['result']['current']) =>
          h.calendars.updateHolidays({ input: UPDATE_HOLIDAYS_INPUT, expectedScope: 4 }),
      },
    ] as const;

    for (const c of cases) {
      for (const permitted of [true, false]) {
        clearScopedWriteState();
        coreSpy.mockClear();
        const { hook, refreshSession } = setupAllMutations(
          permitted ? ['sla.manage'] : ['customer.view'],
        );
        await act(async () => {
          await c.run(hook.result.current);
        });
        expect(coreSpy).toHaveBeenCalledTimes(1);
        const opts = coreSpy.mock.calls[0]![1];
        expect(opts.ready).toBe(permitted);
        expect(opts.userId).toBe(ME_ID);
        expect(opts.expectedScope).toBe(4);
        expect(opts.lockId).toBe(c.lockId);
        expectSafe(sameKeys(opts.cancelKeys, EXPECTED_CANCEL_KEYS), 'Khóa hủy SLA phải đúng');
        expectSafe(
          sameKeys(opts.invalidateKeys, c.invalidateKeys),
          'Khóa làm mới SLA phải đúng (chỉ mức SLA làm mới equipment)',
        );
        expect(opts.refreshSession).toBe('never');
        expect(refreshSession).toHaveBeenCalledTimes(0);
        hook.unmount();
      }
    }
    expect(slaConfigLockId(22)).toBe('sla-config:22');
  });

  it('11-W1: only SLA level writes invalidate equipment; config and calendar writes leave equipment untouched', async () => {
    vi.spyOn(http, 'request').mockImplementation((_method, path) => {
      if (path.startsWith('/sla/levels')) {
        return Promise.resolve(SAMPLE_LEVEL);
      }
      if (path.includes('/sla-config')) {
        return Promise.resolve(SAMPLE_CONFIG);
      }
      return Promise.resolve(SAMPLE_CALENDAR);
    });

    // Level write invalidates sla, equipment, audit
    const levelCtx = setupAllMutations();
    const [stations1, candidates1, users1, user1, teams1, equipment1, sla1, audit1] = seedK7Cache(
      levelCtx.queryClient,
      ME_ID,
    );
    await act(async () => {
      const res = await levelCtx.hook.result.current.levels.update({
        id: 10,
        input: UPDATE_LEVEL_INPUT,
        expectedScope: 4,
      });
      expect(res.status).toBe('succeeded');
    });
    expectK7Invalidated(
      levelCtx.queryClient,
      [sla1!, equipment1!, audit1!],
      'Ghi mức SLA phải làm mới sla, equipment, audit',
    );
    expectK7Untouched(
      levelCtx.queryClient,
      [stations1!, candidates1!, users1!, user1!, teams1!],
      'Ghi mức SLA không được làm mới nhóm khác',
    );
    levelCtx.hook.unmount();

    // Config write invalidates sla and audit, NOT equipment
    clearScopedWriteState();
    const cfgCtx = setupAllMutations();
    const [stations2, candidates2, users2, user2, teams2, equipment2, sla2, audit2] = seedK7Cache(
      cfgCtx.queryClient,
      ME_ID,
    );
    await act(async () => {
      const res = await cfgCtx.hook.result.current.config.update({
        customerId: 22,
        input: UPDATE_CONFIG_INPUT,
        expectedScope: 4,
      });
      expect(res.status).toBe('succeeded');
    });
    expectK7Invalidated(
      cfgCtx.queryClient,
      [sla2!, audit2!],
      'Ghi cấu hình SLA phải làm mới sla và audit',
    );
    expectK7Untouched(
      cfgCtx.queryClient,
      [stations2!, candidates2!, users2!, user2!, teams2!, equipment2!],
      'Ghi cấu hình SLA không được làm mới equipment hay nhóm khác',
    );
    cfgCtx.hook.unmount();

    // Calendar write invalidates sla and audit, NOT equipment
    clearScopedWriteState();
    const calCtx = setupAllMutations();
    const [stations3, candidates3, users3, user3, teams3, equipment3, sla3, audit3] = seedK7Cache(
      calCtx.queryClient,
      ME_ID,
    );
    await act(async () => {
      const res = await calCtx.hook.result.current.calendars.update({
        id: 41,
        input: UPDATE_CALENDAR_INPUT,
        expectedScope: 4,
      });
      expect(res.status).toBe('succeeded');
    });
    expectK7Invalidated(
      calCtx.queryClient,
      [sla3!, audit3!],
      'Ghi lịch làm việc phải làm mới sla và audit',
    );
    expectK7Untouched(
      calCtx.queryClient,
      [stations3!, candidates3!, users3!, user3!, teams3!, equipment3!],
      'Ghi lịch làm việc không được làm mới equipment hay nhóm khác',
    );
    calCtx.hook.unmount();
  });

  it('11-W1: scope generation changing after core resolves returns stale without data on every write', async () => {
    const { hook, session } = setupAllMutations();
    const coreSpy = vi.spyOn(scopedWrites, 'runScopedWrite');
    const h = hook.result.current;

    const runs = [
      () => h.levels.create({ input: CREATE_LEVEL_INPUT, expectedScope: 4 }),
      () => h.levels.update({ id: 10, input: UPDATE_LEVEL_INPUT, expectedScope: 4 }),
      () => h.config.update({ customerId: 22, input: UPDATE_CONFIG_INPUT, expectedScope: 4 }),
      () => h.calendars.create({ input: CREATE_CALENDAR_INPUT, expectedScope: 4 }),
      () => h.calendars.update({ id: 41, input: UPDATE_CALENDAR_INPUT, expectedScope: 4 }),
      () => h.calendars.updateHolidays({ input: UPDATE_HOLIDAYS_INPUT, expectedScope: 4 }),
    ];

    for (const run of runs) {
      session.setScopeGeneration(4);
      coreSpy.mockImplementationOnce(() => {
        session.setScopeGeneration(5);
        return Promise.resolve({
          status: 'succeeded',
          data: {} as never,
          writeCompletedAt: 1,
        });
      });
      const result = await run();
      expectSafe(
        result.status === 'stale' && !('data' in result),
        'Đổi thế hệ sau lõi phải trả stale không kèm data',
      );
    }
  });
});
