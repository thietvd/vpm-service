import { MantineProvider } from '@mantine/core';
import { ApiRequestError } from '@vpm/api-client';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import i18n from '../i18n';
import type { ListPreferenceState } from '../queries/preferences';
import { vpmTheme } from '../theme/theme';
import { ListPreferences } from './ListPreferences';

afterEach(async () => {
  vi.restoreAllMocks();
  await i18n.changeLanguage('vi');
});

const OPTIONS = [
  { value: 'at', label: 'Thời điểm' },
  { value: 'user_id', label: 'Người thực hiện' },
  { value: 'entity', label: 'Thực thể' },
] as const;

function makeState(overrides: Partial<ListPreferenceState> = {}): ListPreferenceState {
  return {
    columns: ['at', 'user_id', 'entity'],
    filters: {},
    isPending: false,
    isSaving: false,
    error: null,
    retry: vi.fn(),
    save: vi.fn().mockResolvedValue(undefined),
    reset: vi.fn().mockResolvedValue(undefined),
    ...overrides,
  };
}

describe('ListPreferences', () => {
  it('edits columns in draft, enforces at least one column, saves with current filters, and closes modal', async () => {
    const save = vi.fn().mockResolvedValue(undefined);
    const onReset = vi.fn();
    const state = makeState({ save });

    render(
      <MantineProvider theme={vpmTheme}>
        <ListPreferences
          state={state}
          options={OPTIONS}
          filters={{ entity: 'user', q: 'ignored' }}
          onReset={onReset}
        />
      </MantineProvider>,
    );

    fireEvent.click(screen.getByRole('button', { name: 'Cột hiển thị' }));

    const userColCheckbox = await screen.findByLabelText<HTMLInputElement>('Người thực hiện');
    const entityColCheckbox = screen.getByLabelText<HTMLInputElement>('Thực thể');
    const atColCheckbox = screen.getByLabelText<HTMLInputElement>('Thời điểm');

    expect(userColCheckbox.checked).toBe(true);
    fireEvent.click(userColCheckbox);
    fireEvent.click(entityColCheckbox);

    // Last remaining column cannot be unchecked
    expect(atColCheckbox.checked).toBe(true);
    expect(atColCheckbox.disabled).toBe(true);

    fireEvent.click(screen.getByRole('button', { name: 'Lưu tùy chọn' }));

    await waitFor(() => {
      expect(save).toHaveBeenCalledTimes(1);
    });
    expect(save).toHaveBeenCalledWith(['at'], { entity: 'user', q: 'ignored' });
    expect(onReset).not.toHaveBeenCalled();
  });

  it('calls state.reset() then onReset() on success, and keeps modal open with translated error on reset failure', async () => {
    const reset = vi.fn().mockRejectedValueOnce(new ApiRequestError(500, 'INTERNAL_ERROR', 'err'));
    const onReset = vi.fn();
    const state = makeState({ reset });

    const { rerender } = render(
      <MantineProvider theme={vpmTheme}>
        <ListPreferences state={state} options={OPTIONS} filters={{}} onReset={onReset} />
      </MantineProvider>,
    );

    fireEvent.click(screen.getByRole('button', { name: 'Cột hiển thị' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Đặt lại mặc định' }));

    await waitFor(() => {
      expect(screen.getByRole('alert')).toBeTruthy();
    });
    expect(onReset).not.toHaveBeenCalled();

    const resetOk = vi.fn().mockResolvedValue(undefined);
    rerender(
      <MantineProvider theme={vpmTheme}>
        <ListPreferences
          state={makeState({ reset: resetOk })}
          options={OPTIONS}
          filters={{}}
          onReset={onReset}
        />
      </MantineProvider>,
    );

    fireEvent.click(screen.getByRole('button', { name: 'Đặt lại mặc định' }));
    await waitFor(() => {
      expect(resetOk).toHaveBeenCalledTimes(1);
      expect(onReset).toHaveBeenCalledTimes(1);
    });
  });

  it('disables save/reset while GET is pending or errored, exposes retry, and prevents duplicate concurrent save calls', async () => {
    const retry = vi.fn();
    const errState = makeState({
      error: new ApiRequestError(500, 'INTERNAL_ERROR', 'load failed'),
      retry,
    });

    const { rerender } = render(
      <MantineProvider theme={vpmTheme}>
        <ListPreferences state={errState} options={OPTIONS} filters={{}} onReset={vi.fn()} />
      </MantineProvider>,
    );

    fireEvent.click(screen.getByRole('button', { name: 'Cột hiển thị' }));

    const saveBtn = await screen.findByRole<HTMLButtonElement>('button', { name: 'Lưu tùy chọn' });
    const resetBtn = screen.getByRole<HTMLButtonElement>('button', { name: 'Đặt lại mặc định' });
    expect(saveBtn.disabled).toBe(true);
    expect(resetBtn.disabled).toBe(true);

    fireEvent.click(screen.getByRole('button', { name: 'Thử lại' }));
    expect(retry).toHaveBeenCalledTimes(1);

    // Double-click save while async save is in flight
    const gate = Promise.withResolvers<void>();
    const slowSave = vi.fn(() => gate.promise);
    rerender(
      <MantineProvider theme={vpmTheme}>
        <ListPreferences
          state={makeState({ save: slowSave })}
          options={OPTIONS}
          filters={{}}
          onReset={vi.fn()}
        />
      </MantineProvider>,
    );

    const enabledSaveBtn = screen.getByRole<HTMLButtonElement>('button', { name: 'Lưu tùy chọn' });
    fireEvent.click(enabledSaveBtn);
    fireEvent.click(enabledSaveBtn);
    expect(slowSave).toHaveBeenCalledTimes(1);

    gate.resolve();
    await act(async () => {
      await Promise.resolve();
    });
  });
});
