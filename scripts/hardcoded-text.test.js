// Chữ giao diện viết cứng trong `apps/web/src` phải làm lint đỏ (FR-M1-07, W10). Chạy trên cấu hình
// lint thật của từng đường dẫn, không chép lại luật vào đây.
import assert from 'node:assert/strict';
import path from 'node:path';
import { before, describe, it } from 'node:test';
import { ESLint, Linter } from 'eslint';
import tseslint from 'typescript-eslint';

const ROOT = path.join(import.meta.dirname, '..');
const RULE = 'no-restricted-syntax';
const PAGE = 'apps/web/src/pages/mailbox/MailboxPage.tsx';
const TSX_FILES = [
  PAGE,
  'apps/web/src/main.tsx',
  'apps/web/src/demo-bridge.tsx',
  'apps/web/src/mock/Moi.tsx',
];
const STRING_FILES = [
  PAGE,
  'apps/web/src/main.tsx',
  'apps/web/src/demo-bridge.tsx',
  'apps/web/src/queries/mailbox.ts',
];

const eslint = new ESLint({ cwd: ROOT });
const linter = new Linter();
const rules = new Map();

/** Số lỗi chữ viết cứng mà cấu hình thật của `file` báo cho đoạn mã. */
function countErrors(file, code) {
  const messages = linter.verify(
    code,
    [
      {
        files: ['**/*.{ts,tsx}'],
        languageOptions: { parser: tseslint.parser },
        rules: { [RULE]: rules.get(file) },
      },
    ],
    { filename: path.basename(file) },
  );
  for (const { fatal, message } of messages) {
    assert.ok(!fatal, message);
  }
  return messages.filter(({ message }) => message.includes('(W10)')).length;
}

before(async () => {
  for (const file of new Set([...TSX_FILES, ...STRING_FILES])) {
    const config = await eslint.calculateConfigForFile(path.join(ROOT, file));
    const rule = config.rules[RULE];
    assert.equal(rule?.[0], 2, `${file}: luật phải bật ở mức lỗi`);
    rules.set(file, rule);
  }
});

const el = (body) => `export const A = (a, b, n, t) => ${body};`;

const JSX_TEXT = [
  ['chữ trong thẻ', el('<p>Save</p>')],
  ['chữ trong fragment', el('<>Save</>')],
  ['chuỗi trong {}', el("<p>{'Save'}</p>")],
  ['chuỗi trong {} của fragment', el("<>{'Save'}</>")],
  ['chuỗi mẫu', el('<p>{`Save ${n}`}</p>')],
  ['nhánh ? :', el("<p>{a ? 'Save' : null}</p>")],
  ['nhánh && có chuỗi mẫu', el('<p>{a && `Save ${n}`}</p>')],
  ['nhánh ??', el("<p>{n ?? 'Save'}</p>")],
  ['nhánh lồng hai lớp', el("<p>{a ? (b ? 'Save' : null) : null}</p>")],
  ['nhánh lồng hai lớp có chuỗi mẫu', el('<p>{a ? (b && `Save ${n}`) : null}</p>')],
  ['thuộc tính', el('<input placeholder="Search" />')],
  ['thuộc tính trong {}', el("<input aria-label={'Search'} />")],
  ['thuộc tính có chuỗi mẫu', el('<img alt={`Photo ${n}`} />')],
  ['thuộc tính có nhánh ? :', el("<input title={a ? 'Search' : undefined} />")],
  ['thuộc tính có nhánh chuỗi mẫu', el('<input title={a ? `Search ${n}` : undefined} />')],
  ['thuộc tính có nhánh lồng', el("<input title={a ? (b ? 'Search' : undefined) : undefined} />")],
  [
    'thuộc tính có nhánh lồng chuỗi mẫu',
    el('<input title={a ? (b ? `Search ${n}` : undefined) : undefined} />'),
  ],
];

const STRINGS = [
  ['chuỗi có dấu ở bất kỳ đâu', "export const a = notify('Đã lưu');"],
  ['chuỗi mẫu có dấu', 'export const a = (n) => notify(`Đã lưu ${n}`);'],
  ['thuộc tính đối tượng không dấu', "export const a = { title: 'Saved' };"],
  ['thuộc tính đối tượng có chuỗi mẫu', 'export const a = (n) => ({ message: `Saved ${n}` });'],
];

const TEXT_ATTRIBUTES = [
  'label',
  'placeholder',
  'title',
  'alt',
  'description',
  'message',
  'tooltip',
  'help',
  'error',
  'summary',
  'aria-label',
  'aria-description',
  'aria-roledescription',
  'aria-valuetext',
  'aria-placeholder',
];
const TEXT_PROPERTIES = [
  'label',
  'placeholder',
  'title',
  'description',
  'message',
  'tooltip',
  'help',
  'subtitle',
  'heading',
  'caption',
  'text',
  'summary',
  'content',
];

/** Không phải chữ hiển thị viết cứng: không được báo. */
const ALLOWED = [
  ['chữ lấy từ tệp ngôn ngữ', el("<p title={t('mailbox:title')}>{t('common:save')}</p>")],
  ['ký hiệu, số', el('<p>· — 12 × {`${n} / ${b}`}</p>')],
  ['mã nghiệp vụ và phép so', el("<p>{a === 'CHO_XAC_NHAN' ? n : null}</p>")],
  ['thuộc tính kỹ thuật', el('<p className="vpm-card" data-testid="email" role="status" />')],
  ['chọn khóa ngôn ngữ', el("<p>{t(a ? 'common:save' : 'common:cancel')}</p>")],
];

describe('W10: chữ giao diện viết cứng làm lint đỏ (#343)', () => {
  it('W10-1: mọi dạng chữ trong JSX đều bị báo đúng một lỗi, ở cả trang, main, demo-bridge và mã giả lập', () => {
    for (const file of TSX_FILES) {
      for (const [name, code] of JSX_TEXT) {
        assert.equal(countErrors(file, code), 1, `${file}: ${name}`);
      }
    }
  });

  it('W10-2: chuỗi có dấu và thuộc tính đối tượng bị báo đúng một lỗi, ở cả tệp .ts', () => {
    for (const file of STRING_FILES) {
      for (const [name, code] of STRINGS) {
        assert.equal(countErrors(file, code), 1, `${file}: ${name}`);
      }
    }
  });

  it('W10-3: chữ từ tệp ngôn ngữ, ký hiệu, mã nghiệp vụ và thuộc tính kỹ thuật không bị báo', () => {
    for (const [name, code] of ALLOWED) {
      assert.equal(countErrors(PAGE, code), 0, name);
    }
  });

  it('W10-4: từng tên thuộc tính JSX và thuộc tính đối tượng chứa chữ hiển thị đều bị xét', () => {
    for (const name of TEXT_ATTRIBUTES) {
      assert.equal(countErrors(PAGE, el(`<Box ${name}="Save" />`)), 1, name);
    }
    for (const name of TEXT_PROPERTIES) {
      assert.equal(countErrors(PAGE, `export const a = { ${name}: 'Save' };`), 1, name);
    }
  });
});
