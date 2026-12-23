import { MantineProvider } from '@mantine/core';
import { ApiRequestError } from '@vpm/api-client';
import type { SlaCommitmentDto, SlaLevelDto } from '@vpm/shared';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { I18nextProvider } from 'react-i18next';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { expectSafe } from '../../../e2e/helpers-core';
import { mockMediaWidth, type MockMediaController } from '../../../test/helpers/media';
import { createTestQueryClient } from '../../../test/helpers/query';
import { waitForSafe } from '../../../test/helpers/safe-dom';
import { createFakeSession, makeMe } from '../../../test/helpers/session';
import i18n from '../../i18n';
import { vpmTheme } from '../../theme/theme';
import {
  LevelFormModal,
  type LevelFormModalProps,
  type LevelFormSubmitPayload,
} from './LevelFormModal';

function makeCommitment(overrides: Partial<SlaCommitmentDto> = {}): SlaCommitmentDto {
  return {
    id: 1,
    sla_level_id: 10,
    with_part: false,
    response_hours: 1,
    handling_hours: 2,
    tat_hours: 4,
    early_arrival_warn_minutes: 30,
    version: 3,
    created_at: '2026-12-20T08:00:00+07:00',
    updated_at: '2026-12-20T08:00:00+07:00',
    ...overrides,
  };
}

function makeLevel(overrides: Partial<SlaLevelDto> = {}): SlaLevelDto {
  return {
    id: 10,
    name: 'Mức A',
    active: true,
    commitments: {
      without_part: makeCommitment({ id: 1, with_part: false, version: 3 }),
      with_part: makeCommitment({
        id: 2,
        with_part: true,
        response_hours: 2,
        handling_hours: 5,
        tat_hours: 8,
        early_arrival_warn_minutes: 60,
        version: 7,
      }),
    },
    created_at: '2026-12-20T08:00:00+07:00',
    updated_at: '2026-12-20T08:00:00+07:00',
    ...overrides,
  };
}

function renderModal(overrides: Partial<LevelFormModalProps> = {}) {
  const session = createFakeSession({ me: makeMe({ permissions: ['sla.manage'] }) });
  const queryClient = createTestQueryClient();
  const Wrapper = session.createWrapper(queryClient);
  const onSubmit = vi.fn<(payload: LevelFormSubmitPayload) => void>();
  const onClose = vi.fn();
  const onRetryBase = vi.fn();
  const onLoadLatest = vi.fn<() => Promise<SlaLevelDto | null>>(() =>
    Promise.resolve(overrides.settledLevel ?? makeLevel()),
  );

  const props: LevelFormModalProps = {
    target: { kind: 'edit', levelId: 10, openSeq: 1, scope: 1 },
    settledLevel: makeLevel(),
    baseStatus: 'ready',
    isSubmitting: false,
    submitError: null,
    staleDetectedSeq: 0,
    onLoadLatest,
    onRetryBase,
    onClose,
    onSubmit,
    ...overrides,
  };

  const view = render(
    <I18nextProvider i18n={i18n}>
      <MantineProvider env="test" theme={vpmTheme}>
        <Wrapper>
          <LevelFormModal {...props} />
        </Wrapper>
      </MantineProvider>
    </I18nextProvider>,
  );

  const rerenderProps = (next: Partial<LevelFormModalProps>) => {
    view.rerender(
      <I18nextProvider i18n={i18n}>
        <MantineProvider env="test" theme={vpmTheme}>
          <Wrapper>
            <LevelFormModal {...props} {...next} />
          </Wrapper>
        </MantineProvider>
      </I18nextProvider>,
    );
  };

  return { ...view, onSubmit, onClose, onRetryBase, onLoadLatest, rerenderProps };
}

describe('SLA-01 LevelFormModal', () => {
  let media: MockMediaController;

  beforeEach(async () => {
    media = mockMediaWidth(80);
    await i18n.changeLanguage('vi');
  });

  afterEach(async () => {
    cleanup();
    media.restore();
    vi.restoreAllMocks();
    await i18n.changeLanguage('vi');
  });

  it('11-2: edit modal maps without_part and with_part to their own branches and preserves unchanged branch', () => {
    const level = makeLevel();
    const { onSubmit } = renderModal({ settledLevel: level });

    const withoutResp = screen.getByTestId<HTMLInputElement>('sla-without_part-response_hours');
    const withResp = screen.getByTestId<HTMLInputElement>('sla-with_part-response_hours');
    expect(withoutResp.value).toBe('1');
    expect(withResp.value).toBe('2');

    fireEvent.change(screen.getByTestId('sla-without_part-tat_hours'), { target: { value: '6' } });
    fireEvent.click(screen.getByRole('button', { name: 'Lưu' }));

    expect(onSubmit).toHaveBeenCalledTimes(1);
    const payload = onSubmit.mock.calls[0]![0];
    expect(payload.kind).toBe('edit');
    if (payload.kind === 'edit') {
      expect(payload.input.commitments).toHaveLength(1);
      expect(payload.input.commitments?.[0]?.with_part).toBe(false);
      expect(payload.input.commitments?.[0]?.tat_hours).toBe(6);
      expect(payload.input.commitments?.[0]?.base_version).toBe(3);
    }

    cleanup();
    renderModal({ target: { kind: 'create', openSeq: 2, scope: 1 }, settledLevel: undefined });
    expect(screen.queryByTestId('sla-without_part-response_hours')).toBeNull();
    expect(screen.queryByTestId('sla-with_part-response_hours')).toBeNull();
  });

  it('11-3: save button is disabled when nothing changed and fires 0 submits', () => {
    const { onSubmit } = renderModal();
    const saveBtn = screen.getByRole<HTMLButtonElement>('button', { name: 'Lưu' });
    expect(saveBtn.disabled).toBe(true);
    fireEvent.click(saveBtn);
    expect(onSubmit).toHaveBeenCalledTimes(0);
  });

  it('11-4: 409 CONFLICT on name shows specific duplicate-name message in vi and en while preserving draft', async () => {
    const dupErr = new ApiRequestError(409, 'CONFLICT', 'Raw backend duplicate text', {
      field: 'name',
    });
    const { rerenderProps } = renderModal();
    const nameInput = screen.getByTestId<HTMLInputElement>('sla-level-name');
    fireEvent.change(nameInput, { target: { value: 'Mức Trùng' } });
    rerenderProps({ submitError: dupErr });

    expectSafe(
      document.body.textContent?.includes('Tên mức đã có.') === true,
      'Phải hiện câu trùng tên riêng tiếng Việt',
    );
    expectSafe(
      !document.body.textContent?.includes('Thao tác không phù hợp với trạng thái hiện tại.') &&
        !document.body.textContent?.includes('Raw backend duplicate text'),
      'Không dùng câu chung của CONFLICT hay message thô',
    );
    expect(nameInput.value).toBe('Mức Trùng');

    await act(async () => {
      await i18n.changeLanguage('en');
    });
    expectSafe(
      document.body.textContent?.includes('This SLA level name already exists.') === true,
      'Phải hiện câu trùng tên riêng tiếng Anh',
    );
  });

  it('11-11.1: commitment 409 STALE_VERSION keeps draft, locks Save, and fires 0 auto PUT even after loading latest', async () => {
    const base = makeLevel();
    const latest = makeLevel({
      commitments: {
        without_part: makeCommitment({
          id: 1,
          with_part: false,
          tat_hours: 9,
          version: 4,
        }),
        with_part: base.commitments.with_part,
      },
    });
    const { onSubmit, rerenderProps } = renderModal({
      settledLevel: base,
      onLoadLatest: vi.fn(() => Promise.resolve(latest)),
    });

    const respInput = screen.getByTestId<HTMLInputElement>('sla-without_part-response_hours');
    fireEvent.change(respInput, { target: { value: '1.5' } });
    rerenderProps({ staleDetectedSeq: 1 });

    expect(respInput.value).toBe('1.5');
    expect(respInput.readOnly).toBe(true);
    expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Lưu' }).disabled).toBe(true);
    expect(onSubmit).toHaveBeenCalledTimes(0);

    fireEvent.click(screen.getByTestId('stale-load-latest'));
    await screen.findByTestId('stale-merge');
    expect(onSubmit).toHaveBeenCalledTimes(0);
    expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Lưu' }).disabled).toBe(true);
  });

  it('11-11.2: commitment merge with non-overlapping change sends both edits with new base_version', async () => {
    const base = makeLevel();
    const latest = makeLevel({
      commitments: {
        without_part: makeCommitment({
          id: 1,
          with_part: false,
          response_hours: 1,
          handling_hours: 2,
          tat_hours: 9,
          early_arrival_warn_minutes: 30,
          version: 4,
        }),
        with_part: base.commitments.with_part,
      },
    });
    const { onSubmit, rerenderProps } = renderModal({
      settledLevel: base,
      onLoadLatest: vi.fn(() => Promise.resolve(latest)),
    });

    fireEvent.change(screen.getByTestId('sla-without_part-response_hours'), {
      target: { value: '1.5' },
    });
    rerenderProps({ staleDetectedSeq: 1 });
    fireEvent.click(screen.getByTestId('stale-load-latest'));
    await screen.findByTestId('stale-merge');
    fireEvent.click(screen.getByTestId('stale-merge'));

    await waitFor(() => expect(screen.queryByTestId('stale-merge')).toBeNull());
    expect(onSubmit).toHaveBeenCalledTimes(0);

    const saveBtn = screen.getByRole<HTMLButtonElement>('button', { name: 'Lưu' });
    expect(saveBtn.disabled).toBe(false);
    fireEvent.click(saveBtn);
    expect(onSubmit).toHaveBeenCalledTimes(1);
    const mergedPayload = onSubmit.mock.calls[0]![0];
    expect(mergedPayload.kind).toBe('edit');
    if (mergedPayload.kind === 'edit') {
      expect(mergedPayload.input.commitments?.[0]?.response_hours).toBe(1.5);
      expect(mergedPayload.input.commitments?.[0]?.tat_hours).toBe(9);
      expect(mergedPayload.input.commitments?.[0]?.base_version).toBe(4);
    }
  });

  it('11-11.3: commitment overlapping conflicts lock Save until ALL resolved; mine vs theirs yields exact body', async () => {
    const base = makeLevel();
    const latest = makeLevel({
      commitments: {
        without_part: makeCommitment({
          id: 1,
          with_part: false,
          response_hours: 1,
          handling_hours: 5,
          tat_hours: 10,
          early_arrival_warn_minutes: 30,
          version: 5,
        }),
        with_part: base.commitments.with_part,
      },
    });
    const { onSubmit, rerenderProps } = renderModal({
      settledLevel: base,
      onLoadLatest: vi.fn(() => Promise.resolve(latest)),
    });

    fireEvent.change(screen.getByTestId('sla-without_part-response_hours'), {
      target: { value: '1.5' },
    });
    fireEvent.change(screen.getByTestId('sla-without_part-handling_hours'), {
      target: { value: '3.5' },
    });
    fireEvent.change(screen.getByTestId('sla-without_part-tat_hours'), { target: { value: '7' } });
    rerenderProps({ staleDetectedSeq: 1 });
    fireEvent.click(screen.getByTestId('stale-load-latest'));
    await screen.findByTestId('stale-merge');
    fireEvent.click(screen.getByTestId('stale-merge'));

    await screen.findByTestId('stale-choose-mine-without_part.handling_hours');
    await screen.findByTestId('stale-choose-mine-without_part.tat_hours');
    expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Lưu' }).disabled).toBe(true);

    // Selecting only 1 of 2 conflicts keeps Save locked
    fireEvent.click(screen.getByTestId('stale-choose-mine-without_part.handling_hours'));
    expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Lưu' }).disabled).toBe(true);

    // Selecting the 2nd unlocks Save
    fireEvent.click(screen.getByTestId('stale-choose-mine-without_part.tat_hours'));
    const saveBtn = screen.getByRole<HTMLButtonElement>('button', { name: 'Lưu' });
    expect(saveBtn.disabled).toBe(false);
    fireEvent.click(saveBtn);
    expect(onSubmit).toHaveBeenCalledTimes(1);
    const pMine = onSubmit.mock.calls[0]![0];
    if (pMine.kind === 'edit') {
      expect(pMine.input.commitments?.[0]?.handling_hours).toBe(3.5);
      expect(pMine.input.commitments?.[0]?.tat_hours).toBe(7);
      expect(pMine.input.commitments?.[0]?.base_version).toBe(5);
    }

    fireEvent.click(screen.getByTestId('stale-choose-theirs-without_part.handling_hours'));
    fireEvent.click(screen.getByTestId('stale-choose-theirs-without_part.tat_hours'));
    fireEvent.click(screen.getByRole('button', { name: 'Lưu' }));
    expect(onSubmit).toHaveBeenCalledTimes(2);
    const pTheirs = onSubmit.mock.calls[1]![0];
    if (pTheirs.kind === 'edit') {
      expect(pTheirs.input.commitments?.[0]?.handling_hours).toBe(5);
      expect(pTheirs.input.commitments?.[0]?.tat_hours).toBe(10);
      expect(pTheirs.input.commitments?.[0]?.response_hours).toBe(1.5);
      expect(pTheirs.input.commitments?.[0]?.base_version).toBe(5);
    }
  });

  it('11-11.4: commitment discard replaces inputs with latest and fires 0 PUT', async () => {
    const base = makeLevel();
    const latest = makeLevel({
      commitments: {
        without_part: makeCommitment({ id: 1, with_part: false, tat_hours: 10, version: 5 }),
        with_part: base.commitments.with_part,
      },
    });
    const { onSubmit, rerenderProps } = renderModal({
      settledLevel: base,
      onLoadLatest: vi.fn(() => Promise.resolve(latest)),
    });

    fireEvent.change(screen.getByTestId('sla-without_part-tat_hours'), { target: { value: '7' } });
    rerenderProps({ staleDetectedSeq: 1 });
    fireEvent.click(screen.getByTestId('stale-load-latest'));
    await screen.findByTestId('stale-discard');
    fireEvent.click(screen.getByTestId('stale-discard'));

    expect(screen.getByTestId<HTMLInputElement>('sla-without_part-tat_hours').value).toBe('10');
    expect(onSubmit).toHaveBeenCalledTimes(0);
  });

  it('11-11.5: commitment GET failure after 409 keeps draft, locks Save, and retry GET succeeds', async () => {
    const base = makeLevel();
    const latest = makeLevel({
      commitments: {
        without_part: makeCommitment({ id: 1, with_part: false, tat_hours: 10, version: 5 }),
        with_part: base.commitments.with_part,
      },
    });
    const loadLatest = vi
      .fn<() => Promise<SlaLevelDto | null>>()
      .mockRejectedValueOnce(new Error('network'))
      .mockResolvedValueOnce(latest);
    const { rerenderProps } = renderModal({ settledLevel: base, onLoadLatest: loadLatest });

    fireEvent.change(screen.getByTestId('sla-without_part-tat_hours'), { target: { value: '7' } });
    rerenderProps({ staleDetectedSeq: 1 });
    fireEvent.click(screen.getByTestId('stale-load-latest'));
    await screen.findByTestId('stale-retry-load');

    expect(screen.getByTestId<HTMLInputElement>('sla-without_part-tat_hours').value).toBe('7');
    expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Lưu' }).disabled).toBe(true);

    fireEvent.click(screen.getByTestId('stale-retry-load'));
    await screen.findByTestId('stale-merge');
    expect(loadLatest).toHaveBeenCalledTimes(2);
  });

  it('11-13.1: maps commitments.0.tat_hours to sent with_part branch in vi/en, keeps draft, and hides raw backend message', async () => {
    const base = makeLevel();
    const { onSubmit, rerenderProps } = renderModal({ settledLevel: base });

    fireEvent.change(screen.getByTestId('sla-with_part-tat_hours'), { target: { value: '9' } });
    fireEvent.click(screen.getByRole('button', { name: 'Lưu' }));
    expect(onSubmit).toHaveBeenCalledTimes(1);

    const err400 = new ApiRequestError(400, 'VALIDATION_FAILED', 'Secret backend message 999', {
      issues: [{ path: ['commitments', 0, 'tat_hours'], message: 'raw issue' }],
    });
    rerenderProps({ submitError: err400 });

    const withTatInput = screen.getByTestId<HTMLInputElement>('sla-with_part-tat_hours');
    const withoutTatInput = screen.getByTestId<HTMLInputElement>('sla-without_part-tat_hours');
    expect(withTatInput.value).toBe('9');
    expect(withTatInput.getAttribute('aria-invalid')).toBe('true');
    expect(withoutTatInput.getAttribute('aria-invalid')).not.toBe('true');
    const describedId = withTatInput.getAttribute('aria-describedby') ?? '';
    const errTextVi = describedId
      .split(/\s+/)
      .map((id) => document.getElementById(id)?.textContent ?? '')
      .join(' ');
    expectSafe(
      errTextVi.includes('Dữ liệu nhập chưa hợp lệ') &&
        !document.body.textContent?.includes('Secret backend message 999'),
      'Lỗi gắn đúng ô with_part.tat_hours tiếng Việt và không lộ message thô',
    );

    await act(async () => {
      await i18n.changeLanguage('en');
    });
    const errTextEn = describedId
      .split(/\s+/)
      .map((id) => document.getElementById(id)?.textContent ?? '')
      .join(' ');
    expectSafe(
      errTextEn.includes('invalid') &&
        withTatInput.value === '9' &&
        !document.body.textContent?.includes('Secret backend message 999'),
      'Đổi ngôn ngữ sang en phải cập nhật lỗi đúng ô và giữ nháp',
    );
  });

  it('11-13.3: unknown path, 404, and 429 LOCK_TIMEOUT show general translated error in vi/en, keep draft, and keep Save enabled', async () => {
    const { rerenderProps } = renderModal();
    const nameInput = screen.getByTestId<HTMLInputElement>('sla-level-name');
    fireEvent.change(nameInput, { target: { value: 'Mức Giữ Nháp' } });

    const unknownPathErr = new ApiRequestError(400, 'VALIDATION_FAILED', 'raw unknown 555', {
      issues: [{ path: ['unknown_field'], message: 'bad' }],
    });
    rerenderProps({ submitError: unknownPathErr });
    await waitForSafe(
      () =>
        document.body.textContent?.includes('Dữ liệu nhập chưa hợp lệ') === true &&
        !document.body.textContent?.includes('raw unknown 555'),
      'Đường dẫn lạ phải hiện thông báo chung tiếng Việt',
    );
    expect(nameInput.value).toBe('Mức Giữ Nháp');
    expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Lưu' }).disabled).toBe(false);
    await act(async () => {
      await i18n.changeLanguage('en');
    });
    expectSafe(
      document.body.textContent?.includes('invalid') === true,
      'Đường dẫn lạ phải dịch sang tiếng Anh',
    );

    await act(async () => {
      await i18n.changeLanguage('vi');
    });
    const notFoundErr = new ApiRequestError(404, 'NOT_FOUND', 'raw 404 msg');
    rerenderProps({ submitError: notFoundErr });
    await waitForSafe(
      () =>
        document.body.textContent?.includes('Không tìm thấy dữ liệu yêu cầu') === true &&
        !document.body.textContent?.includes('raw 404 msg'),
      '404 phải hiện thông báo chung tiếng Việt',
    );
    expect(nameInput.value).toBe('Mức Giữ Nháp');
    expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Lưu' }).disabled).toBe(false);
    await act(async () => {
      await i18n.changeLanguage('en');
    });
    expectSafe(
      document.body.textContent?.includes('not found') === true,
      '404 phải dịch sang tiếng Anh',
    );

    await act(async () => {
      await i18n.changeLanguage('vi');
    });
    const lockErr = new ApiRequestError(429, 'RATE_LIMITED', 'lock msg 777', {
      reason: 'LOCK_TIMEOUT',
      current_version: 7654321,
    });
    rerenderProps({ submitError: lockErr });
    await waitForSafe(
      () =>
        document.body.textContent?.includes('Hệ thống đang bận xử lý dữ liệu liên quan') === true &&
        !document.body.textContent?.includes('lock msg 777') &&
        !document.body.textContent?.includes('7654321'),
      '429 LOCK_TIMEOUT phải hiện bản dịch chung và không lộ message hay current_version',
    );
    expect(nameInput.value).toBe('Mức Giữ Nháp');
    expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Lưu' }).disabled).toBe(false);

    await act(async () => {
      await i18n.changeLanguage('en');
    });
    expectSafe(
      document.body.textContent?.includes('related data') === true,
      '429 LOCK_TIMEOUT phải dịch sang tiếng Anh',
    );
  });

  it('R-01: early warning label and blank-uses-customer-threshold hint in vi/en while empty submits null', async () => {
    const { onSubmit } = renderModal();
    const warnInput = screen.getByTestId<HTMLInputElement>(
      'sla-without_part-early_arrival_warn_minutes',
    );
    expectSafe(
      document.body.textContent?.includes('Cảnh báo sớm KTV chưa đến (phút)') === true &&
        warnInput.placeholder === 'Để trống để dùng ngưỡng của khách hàng',
      'Nhãn và gợi ý tiếng Việt phải nêu rõ để trống là dùng ngưỡng khách hàng',
    );

    fireEvent.change(warnInput, { target: { value: '' } });
    fireEvent.click(screen.getByRole('button', { name: 'Lưu' }));
    expect(onSubmit).toHaveBeenCalledTimes(1);
    const payload = onSubmit.mock.calls[0]![0];
    if (payload.kind === 'edit') {
      expect(payload.input.commitments?.[0]?.early_arrival_warn_minutes).toBeNull();
    }

    await act(async () => {
      await i18n.changeLanguage('en');
    });
    expectSafe(
      document.body.textContent?.includes('Early warning: engineer not arrived (min)') === true &&
        warnInput.placeholder === "Leave blank to use the customer's threshold",
      'Nhãn và gợi ý tiếng Anh phải nêu rõ để trống là dùng ngưỡng khách hàng',
    );
  });

  it('R-03: after resolving conflicts, unavailable source locks Save and shows Reload; choice buttons disabled while submitting', async () => {
    const base = makeLevel();
    const latest = makeLevel({
      commitments: {
        without_part: makeCommitment({ id: 1, with_part: false, tat_hours: 10, version: 5 }),
        with_part: base.commitments.with_part,
      },
    });
    const { onRetryBase, rerenderProps } = renderModal({
      settledLevel: base,
      baseStatus: 'ready',
      onLoadLatest: vi.fn(() => Promise.resolve(latest)),
    });

    fireEvent.change(screen.getByTestId('sla-without_part-tat_hours'), { target: { value: '7' } });
    rerenderProps({ staleDetectedSeq: 1 });
    fireEvent.click(screen.getByTestId('stale-load-latest'));
    await screen.findByTestId('stale-merge');
    fireEvent.click(screen.getByTestId('stale-merge'));

    const mineBtn = await screen.findByTestId<HTMLButtonElement>(
      'stale-choose-mine-without_part.tat_hours',
    );
    fireEvent.click(mineBtn);
    expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Lưu' }).disabled).toBe(false);

    // Source becomes unavailable -> Save locks and Retry button appears inside modal
    rerenderProps({ staleDetectedSeq: 1, baseStatus: 'unavailable' });
    expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Lưu' }).disabled).toBe(true);
    const retryBtn = screen.getByTestId('sla-level-retry-base');
    fireEvent.click(retryBtn);
    expect(onRetryBase).toHaveBeenCalledTimes(1);

    // Source ready again & submitting -> choice buttons disabled
    rerenderProps({ staleDetectedSeq: 1, baseStatus: 'ready', isSubmitting: true });
    expect(
      screen.getByTestId<HTMLButtonElement>('stale-choose-mine-without_part.tat_hours').disabled,
    ).toBe(true);
    expect(
      screen.getByTestId<HTMLButtonElement>('stale-choose-theirs-without_part.tat_hours').disabled,
    ).toBe(true);
    fireEvent.click(screen.getByTestId('stale-choose-theirs-without_part.tat_hours'));
    expect(screen.getByTestId<HTMLInputElement>('sla-without_part-tat_hours').value).toBe('7');
  });

  it('R-07: conflict panel keeps literal "true"/"false" for level name and translates only boolean fields in vi/en', async () => {
    const base = makeLevel({ name: 'Mức Gốc', active: true });
    const latest = makeLevel({ name: 'false', active: false });
    const { rerenderProps } = renderModal({
      settledLevel: base,
      onLoadLatest: vi.fn(() => Promise.resolve(latest)),
    });

    fireEvent.change(screen.getByTestId('sla-level-name'), { target: { value: 'true' } });
    rerenderProps({ staleDetectedSeq: 1 });
    fireEvent.click(screen.getByTestId('stale-load-latest'));
    await screen.findByTestId('stale-merge');
    fireEvent.click(screen.getByTestId('stale-merge'));

    const panel = await screen.findByTestId('stale-version-panel');
    expectSafe(
      panel.textContent?.includes('Của tôi: true') === true &&
        panel.textContent?.includes('Bản mới: false') === true &&
        panel.textContent?.includes('Bật') === false &&
        panel.textContent?.includes('Tắt') === false,
      'Tên mức là "true"/"false" phải hiện nguyên chữ tiếng Việt',
    );

    await act(async () => {
      await i18n.changeLanguage('en');
    });
    expectSafe(
      panel.textContent?.includes('Mine: true') === true &&
        panel.textContent?.includes('Latest: false') === true,
      'Tên mức là "true"/"false" phải hiện nguyên chữ tiếng Anh',
    );
  });
});
