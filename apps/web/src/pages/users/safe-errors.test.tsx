import { render, screen, waitFor } from '@testing-library/react';
import { describe, it } from 'vitest';
import { expectSafe } from '../../../e2e/helpers-core';
import { waitForSafe } from '../../../test/helpers/safe-dom';

// Giá trị đánh dấu tự dựng, không phải mật khẩu thật.
const MARK = 'DANH_DAU_DOM_8A';

async function failureText(run: () => unknown): Promise<string> {
  try {
    await run();
  } catch (error) {
    const { message, stack } = error as Error;
    return `${message}\n${stack}\n${JSON.stringify(error, Object.getOwnPropertyNames(error))}`;
  }
  throw new Error('Cảnh dựng phải lỗi');
}

describe('Lỗi kiểm thử của màn AD-01', () => {
  it('08-A01: tìm phần tử hoặc chờ thất bại không đưa DOM và giá trị ô vào thông báo lỗi', async () => {
    render(
      <section role="dialog" aria-label={MARK}>
        <output data-testid="temp-password">{MARK}</output>
        <input aria-label={MARK} defaultValue={MARK} />
        <button type="button">{MARK}</button>
        <button type="button">{MARK}</button>
      </section>,
    );
    const failures = await Promise.all([
      failureText(() => screen.getByRole('button', { name: 'Không có' })),
      failureText(() => screen.getByRole('button')),
      failureText(() => screen.getByTestId('khong-co')),
      failureText(() => screen.findByText('Không có', {}, { timeout: 60 })),
      failureText(() => waitFor(() => expectSafe(false, 'Câu cố định'), { timeout: 60 })),
      failureText(() => waitForSafe(() => false, 'Câu cố định', { timeout: 60 })),
      failureText(() =>
        waitForSafe(() => screen.getByLabelText('Không có') !== null, 'Câu cố định', {
          timeout: 60,
        }),
      ),
    ]);
    expectSafe(
      failures.every((text) => !text.includes(MARK)),
      'Thông báo lỗi không được chứa DOM hay giá trị ô',
    );
    expectSafe(failures[6].startsWith('Câu cố định'), 'Hết hạn chờ phải báo đúng câu cố định');
  });
});
