import { MantineProvider } from '@mantine/core';
import { cleanup, createEvent, fireEvent, render, screen } from '@testing-library/react';
import { useState } from 'react';
import { I18nextProvider } from 'react-i18next';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { expectExactIdSet, expectSafe } from '../../../e2e/helpers-core';
import { mockMediaWidth, type MockMediaController } from '../../../test/helpers/media';
import '../../../test/helpers/safe-dom';
import i18n from '../../i18n';
import { vpmTheme } from '../../theme/theme';
import { CheckboxPicker, type CheckboxPickerOption } from './CheckboxPicker';

const OPTIONS: CheckboxPickerOption<number>[] = Array.from({ length: 11 }, (_, index) => ({
  value: index + 1,
  label: `Mục số ${index + 1}`,
}));

function Harness({
  options = OPTIONS,
  initial = [],
  disabled,
  onSelection,
}: {
  options?: CheckboxPickerOption<number>[];
  initial?: number[];
  disabled?: boolean;
  onSelection: (next: number[]) => void;
}) {
  const [value, setValue] = useState(initial);
  return (
    <CheckboxPicker
      label="Danh sách thử"
      options={options}
      value={value}
      disabled={disabled}
      onChange={(next) => {
        setValue(next);
        onSelection(next);
      }}
    />
  );
}

function renderPicker(props: Parameters<typeof Harness>[0]) {
  return render(
    <I18nextProvider i18n={i18n}>
      <MantineProvider env="test" theme={vpmTheme}>
        <Harness {...props} />
      </MantineProvider>
    </I18nextProvider>,
  );
}

function box(name: string): HTMLInputElement {
  return screen.getByRole<HTMLInputElement>('checkbox', { name });
}

describe('CheckboxPicker', () => {
  let media: MockMediaController;

  beforeEach(async () => {
    media = mockMediaWidth(80);
    await i18n.changeLanguage('vi');
  });

  afterEach(() => {
    cleanup();
    media.restore();
    vi.restoreAllMocks();
  });

  it('08-F3.1: bật và tắt một mục giữ nguyên giá trị đã chọn không nằm trong danh sách đang hiện', () => {
    const onSelection = vi.fn<(next: number[]) => void>();
    renderPicker({ initial: [2, 99], onSelection });
    // 99 không có trong nguồn, 2 bị ô lọc che.
    fireEvent.change(screen.getByRole('textbox', { name: 'Lọc danh sách Danh sách thử' }), {
      target: { value: 'số 11' },
    });
    expectSafe(
      screen.queryByRole('checkbox', { name: 'Mục số 2' }) === null,
      'Mục không khớp phải ẩn',
    );

    fireEvent.click(box('Mục số 11'));
    expectExactIdSet(onSelection.mock.calls[0]?.[0] ?? [], [2, 99, 11], 'Bật mục giữ giá trị ẩn');
    fireEvent.click(box('Mục số 11'));
    expectExactIdSet(onSelection.mock.calls[1]?.[0] ?? [], [2, 99], 'Tắt mục giữ giá trị ẩn');
  });

  it('08-F3.2: mục có lockedReason không bấm được và nêu lý do, mục khác vẫn bấm được', () => {
    const onSelection = vi.fn<(next: number[]) => void>();
    renderPicker({
      options: [
        { value: 1, label: 'Mục khóa', lockedReason: 'Lý do khóa' },
        { value: 2, label: 'Mục mở' },
      ],
      initial: [1],
      onSelection,
    });
    expect(box('Mục khóa').disabled).toBe(true);
    expect(box('Mục khóa').checked).toBe(true);
    expectSafe(screen.queryByText('Lý do khóa') !== null, 'Phải nêu lý do khóa');
    fireEvent.click(box('Mục mở'));
    expectExactIdSet(onSelection.mock.calls[0]?.[0] ?? [], [1, 2], 'Mục mở vẫn chọn được');
    expectSafe(screen.queryByRole('textbox') === null, 'Ít mục thì không có ô lọc');
  });

  it('08-F3.3: Enter trong ô lọc không gửi biểu mẫu ngoài', () => {
    renderPicker({ onSelection: () => {} });
    const filter = screen.getByRole('textbox', { name: 'Lọc danh sách Danh sách thử' });
    const enter = createEvent.keyDown(filter, { key: 'Enter' });
    fireEvent(filter, enter);
    expectSafe(enter.defaultPrevented, 'Enter trong ô lọc phải bị chặn mặc định');
    const letter = createEvent.keyDown(filter, { key: 'a' });
    fireEvent(filter, letter);
    expectSafe(!letter.defaultPrevented, 'Phím thường không bị chặn');
  });

  it('08-F3.4: khóa cả danh sách thì mọi mục không bấm được', () => {
    renderPicker({ initial: [1], disabled: true, onSelection: () => {} });
    const all = screen.getAllByRole<HTMLInputElement>('checkbox');
    expectSafe(
      all.length === OPTIONS.length && all.every((item) => item.disabled),
      'Mọi mục phải bị khóa',
    );
  });
});
