// Chữ giao diện viết cứng trong `apps/web/src` phải làm lint đỏ (FR-M1-07, W10).
import assert from 'node:assert/strict';
import path from 'node:path';
import { describe, it } from 'node:test';
import { ESLint, Linter } from 'eslint';
import tseslint from 'typescript-eslint';
import noHardcodedText from './no-hardcoded-text.js';

const ROOT = path.join(import.meta.dirname, '..');
const RULE = 'vpm/no-hardcoded-text';
const linter = new Linter();

/** Đoạn mã bị báo, theo thứ tự trong tệp. */
function flagged(code) {
  const messages = linter.verify(
    code,
    [
      {
        files: ['**/*.tsx'],
        languageOptions: { parser: tseslint.parser },
        plugins: { vpm: { rules: { 'no-hardcoded-text': noHardcodedText } } },
        rules: { [RULE]: 'error' },
      },
    ],
    { filename: 'a.tsx' },
  );
  const lines = code.split('\n');
  return messages.map(({ ruleId, message, line, column, endLine, endColumn }) => {
    assert.equal(ruleId, RULE, message);
    assert.equal(line, endLine, 'ca kiểm chỉ dùng chuỗi trên một dòng');
    return lines[line - 1].slice(column - 1, endColumn - 1);
  });
}

const el = (body) => `export const A = (a, b, n, t) => ${body};`;

/** [tên, đoạn mã, các chỗ phải bị báo] */
const CONTENT = [
  ['chữ trong thẻ', el('<p>Save</p>'), ['Save']],
  ['chữ trong fragment', el('<>Save</>'), ['Save']],
  ['chuỗi trong {}', el("<p>{'Save'}</p>"), ["'Save'"]],
  ['chuỗi trong {} của fragment', el("<>{'Save'}</>"), ["'Save'"]],
  ['một từ chữ thường', el("<p>{'save'}</p>"), ["'save'"]],
  ['chuỗi mẫu, phần đầu', el('<p>{`Save ${n}`}</p>'), ['`Save ${']],
  ['chuỗi mẫu, phần sau', el('<p>{`${n} files`}</p>'), ['} files`']],
  ['chuỗi lồng trong chuỗi mẫu', el("<p>{`${a ? 'Yes' : n}`}</p>"), ["'Yes'"]],
  ['hai nhánh ? :', el("<p>{a ? 'Yes' : 'No'}</p>"), ["'Yes'", "'No'"]],
  ['nhánh lồng ba lớp', el("<p>{a ? n : b ? n : a ? n : 'No'}</p>"), ["'No'"]],
  ['vế phải &&', el("<p>{a && 'Yes'}</p>"), ["'Yes'"]],
  ['vế phải ||', el("<p>{a || 'Yes'}</p>"), ["'Yes'"]],
  ['vế phải ??', el("<p>{a ?? 'Yes'}</p>"), ["'Yes'"]],
  ['vế trái là nhánh', el("<p>{(a ? 'Yes' : null) ?? n}</p>"), ["'Yes'"]],
  ['nối chuỗi', el("<p>{'Total ' + n + ' files'}</p>"), ["'Total '", "' files'"]],
  ['ép kiểu', el("<p>{('Yes' as string)}</p>"), ["'Yes'"]],
  ['chữ có dấu chỉ báo một lần', el("<p>{'Đã lưu'}</p>"), ["'Đã lưu'"]],
];

const NAMED = [
  ['thuộc tính JSX', el('<Table emptyMessage="No records" />'), ['"No records"']],
  ['thuộc tính JSX trong {}', el("<Modal submitLabel={'Save'} />"), ["'Save'"]],
  ['thuộc tính có gạch nối', el('<button aria-label="Close" />'), ['"Close"']],
  ['nhánh trong thuộc tính', el("<p title={a ? n : 'Close'} />"), ["'Close'"]],
  ['tiêu đề cột', "export const a = [{ key: 'name', header: 'Name' }];", ["'Name'"]],
  ['khóa đặt trong nháy', "export const a = { 'aria-label': 'Close' };", ["'Close'"]],
  [
    'nhánh trong thông báo',
    "export const f = (ok) => notifications.show({ message: ok ? 'Saved' : 'Failed' });",
    ["'Saved'", "'Failed'"],
  ],
  [
    'chuỗi mẫu trong thông báo',
    'export const f = (n) => ({ message: `Saved ${n}` });',
    ['`Saved ${'],
  ],
  ['hàm trả chữ', "export const a = { ariaLabel: () => 'Edit' };", ["'Edit'"]],
  [
    'hàm có thân, nhiều return',
    "export const a = { ariaLabel(x) { if (x) { return 'Edit'; } return 'View'; } };",
    ["'Edit'", "'View'"],
  ],
  ['giá trị dịch dự phòng', "export const f = (t) => t('a', { defaultValue: 'Unknown' });", ["'Unknown'"]],
  ['lời gọi đặt thông báo', "export const f = () => setErrorMessage('Invalid photo');", ["'Invalid photo'"]],
  ['biến', "export const pageTitle = 'Mailbox';", ["'Mailbox'"]],
  ['gán lại', "export const f = (o) => { o.errorMessage = 'Failed'; };", ["'Failed'"]],
  ['giá trị mặc định của tham số', "export const F = ({ label = 'Save' }) => label;", ["'Save'"]],
];

const VIETNAMESE = [
  ['chuỗi có dấu ở bất kỳ đâu', "export const a = notify('Đã lưu');", ["'Đã lưu'"]],
  ['chuỗi mẫu có dấu', 'export const a = (n) => notify(`Đã lưu ${n}`);', ['`Đã lưu ${']],
  ['dấu ở dạng tổ hợp rời', "export const a = notify('Lu\u031Bu');", ["'Lu\u031Bu'"]],
];

const ALLOWED = [
  ['chữ từ tệp ngôn ngữ', el("<p title={t('mailbox:title')}>{t('common:save')}</p>")],
  ['chọn khóa ngôn ngữ', el("<p>{t(a ? 'common:save' : 'common:cancel')}</p>")],
  ['ký hiệu, số', el("<p>· — 12 × {' · '}{`${n} / ${b}`}</p>")],
  ['phép so với mã nghiệp vụ', el("<p>{a === 'CHO_XAC_NHAN' ? n : null}</p>")],
  ['kết quả phép so', el("<p>{a === 'Saved'}</p>")],
  ['thuộc tính kỹ thuật', el('<p className="Card" data-testid="Email" role="status" />')],
  ['mã màu ở trường text', "export const colors = { text: '#abcdef', danger: '#B00020' };"],
  ['mã nghiệp vụ', "export const a = { error: 'STALE_VERSION' };"],
  ['khóa ngôn ngữ, định danh', "export const a = { title: 'mailbox:list.title', error: 'invalidDate' };"],
  ['CSS', "export const a = { justifyContent: 'center' };"],
  ['đối số của lời gọi trong nơi nhận chữ', "export const a = { label: format('DD/MM/YYYY') };"],
  ['hàm lồng không phải giá trị trả về', "export const a = { label: () => { const f = () => { return 'Not shown'; }; return f.length; } };"],
  ['lớp lỗi nội bộ', "export class E extends Error { constructor(message = 'Not ready') { super(message); } }"],
];

describe('W10: chữ giao diện viết cứng làm lint đỏ (#343)', () => {
  it('W10-1: mọi giá trị mà nội dung JSX có thể trả về đều bị xét, báo đúng chỗ và đúng một lần', () => {
    for (const [name, code, expected] of CONTENT) {
      assert.deepEqual(flagged(code), expected, name);
    }
  });

  it('W10-2: thuộc tính, trường, biến và lời gọi nhận chữ hiển thị đều bị xét', () => {
    for (const [name, code, expected] of NAMED) {
      assert.deepEqual(flagged(code), expected, name);
    }
  });

  it('W10-3: chuỗi có dấu tiếng Việt bị báo ở bất kỳ vị trí nào', () => {
    for (const [name, code, expected] of VIETNAMESE) {
      assert.deepEqual(flagged(code), expected, name);
    }
  });

  it('W10-4: chữ từ tệp ngôn ngữ và giá trị kỹ thuật không bị báo', () => {
    for (const [name, code] of ALLOWED) {
      assert.deepEqual(flagged(code), [], name);
    }
  });

  it('W10-5: mọi tên nơi nhận chữ đang dùng trong mã web đều được nhận ra', () => {
    const names =
      'label title message placeholder description header heading text caption tooltip help hint summary notice error alt content defaultValue submitLabel cancelLabel closeButtonLabel reloadLabel backLabel actionsHeader emptyMessage nothingFoundMessage ariaLabel aria-label aria-description aria-placeholder aria-valuetext searchPlaceholder errorText';
    for (const name of names.split(' ')) {
      assert.deepEqual(flagged(`export const a = { '${name}': 'Save' };`), ["'Save'"], name);
    }
  });

  it('W10-6: cấu hình thật bật luật cho mọi tệp giao diện, chỉ miễn dữ liệu dựng và ca kiểm', async () => {
    const eslint = new ESLint({ cwd: ROOT });
    const levelOf = async (file) =>
      (await eslint.calculateConfigForFile(path.join(ROOT, 'apps/web/src', file))).rules[RULE]?.[0];
    for (const file of [
      'pages/mailbox/MailboxPage.tsx',
      'queries/mailbox.ts',
      'main.tsx',
      'demo-bridge.tsx',
      'mock/ui/HomeReset.tsx',
      'mock/ui/moi.ts',
    ]) {
      assert.equal(await levelOf(file), 2, file);
    }
    for (const file of ['mock/db/names.ts', 'mock/handlers/tickets.ts', 'pages/a.test.tsx']) {
      assert.equal(await levelOf(file), undefined, file);
    }
  });
});
