import { expect, test } from '@playwright/test';
import { expectAllTouchTargets } from './helpers';

test('đo cả nhãn checkbox, nút xóa, link và nút trong dialog, giữ kín tên động', async ({
  page,
}) => {
  await page.setContent(`
    <style>
      button, a, label { display: block; width: 48px; height: 48px; }
      .small { width: 36px; height: 36px; }
    </style>
    <button class="small">Ngoài</button>
    <div role="dialog">
      <input id="x" type="checkbox"><label for="x">Cột</label>
      <button aria-label="Xóa bộ lọc thực thể" class="small"></button>
      <a href="#" class="small">SENTINEL-9f3a</a>
      <button class="small" aria-label="SENTINEL-9f3a"></button>
      <div hidden><button class="small">Ẩn</button></div>
    </div>`);
  const dialog = page.getByRole('dialog');
  const message = await expectAllTouchTargets(dialog).then(
    () => '',
    (error: Error) => error.message,
  );
  expect(!message.includes('SENTINEL-9f3a')).toBe(true);
  expect(message).toMatch(/3 .*Xóa bộ lọc thực thể/);
  await expectAllTouchTargets(dialog, 36);
  await dialog.locator('label').evaluate((el) => el.classList.add('small'));
  await expect(expectAllTouchTargets(dialog)).rejects.toThrow(/4 .*checkbox/);
});
