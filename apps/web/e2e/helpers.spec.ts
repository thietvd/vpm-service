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

for (const [component, tag] of [
  ['NavLink', 'a'],
  ['Anchor', 'a'],
  ['UnstyledButton', 'div'],
] as const) {
  test(`bắt ${component} không href`, async ({ page }) => {
    await page.setContent(`
      <main>
        <button style="width:60px;height:60px">Lưu</button>
        <${tag} class="mantine-${component}-root" style="display:block;width:80px;height:24px">SENTINEL-9f3a</${tag}>
      </main>`);
    await expect(expectAllTouchTargets(page.locator('main'))).rejects.toThrow(
      /^1 vùng bấm dưới 48px — (link|div) #2$/,
    );
  });
}

test('đo riêng hàng nhãn treeitem khi nhánh con đang mở', async ({ page }) => {
  await page.setContent(`
    <ul role="tree">
      <li role="treeitem" aria-expanded="true">
        <div class="mantine-Tree-label" style="height:24px">SENTINEL-9f3a</div>
        <ul role="group"><li role="treeitem" style="height:64px">Con</li></ul>
      </li>
    </ul>`);
  const tree = page.getByRole('tree');
  await expect(expectAllTouchTargets(tree)).rejects.toThrow(/^1 vùng bấm dưới 48px — treeitem #1$/);
  await expectAllTouchTargets(tree, 24);
});

test('ưu tiên role switch trước kiểu checkbox', async ({ page }) => {
  await page.setContent(`
    <main><input type="checkbox" role="switch" aria-label="SENTINEL-9f3a" style="width:24px;height:24px"></main>`);
  await expect(expectAllTouchTargets(page.locator('main'))).rejects.toThrow(
    /^1 vùng bấm dưới 48px — switch #1$/,
  );
});
