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

/** Mọi thông báo của luật trên đoạn mã, đủ mã luật, mã thông điệp, mức lỗi, tọa độ. */
function report(code) {
  return linter.verify(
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
}

/** Đoạn mã bị báo, theo thứ tự trong tệp. Mỗi đoạn chỉ có một lần trong mã nên chữ trích ra cũng định vị được nó. */
function flagged(code) {
  return report(code).map(({ ruleId, messageId, severity, line, column, endLine, endColumn }) => {
    assert.deepEqual(
      { ruleId, messageId, severity, line, endLine },
      { ruleId: RULE, messageId: 'hardcoded', severity: 2, line: 1, endLine: 1 },
    );
    const text = code.slice(column - 1, endColumn - 1);
    assert.equal(code.split(text).length, 2, `đoạn ${text} phải có đúng một lần trong ca`);
    return text;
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
  ['ép kiểu as', el("<p>{('Yes' as string)}</p>"), ["'Yes'"]],
  ['ép kiểu satisfies', el("<p>{('Yes' satisfies string)}</p>"), ["'Yes'"]],
  ['ép kiểu !', el("<p>{(a ? 'Yes' : null)!}</p>"), ["'Yes'"]],
  ['hàm gọi ngay', el("<p>{(() => { if (a) return 'Yes'; return 'No'; })()}</p>"), ["'Yes'", "'No'"]],
  ['dấu nối của join', el("<p>{a.join('at')}</p>"), ["'at'"]],
  ['mảng ghép bằng join', el("<p>{['Yes', n].join(', ')}</p>"), ["'Yes'"]],
  ['ô của cột bảng', "export const a = [{ key: 'x', render: (row) => row.name ?? 'None' }];", ["'None'"]],
  ['thuộc tính render', el("<Cell render={() => 'None'} />"), ["'None'"]],
  ['chữ có dấu chỉ báo một lần', el("<p>{'Đã lưu'}</p>"), ["'Đã lưu'"]],
];

const NAMED = [
  ['thuộc tính JSX', el('<Table emptyMessage="No records" />'), ['"No records"']],
  ['thuộc tính JSX trong {}', el("<Modal submitLabel={'Save'} />"), ["'Save'"]],
  ['thuộc tính có gạch nối', el('<button aria-label="Close" />'), ['"Close"']],
  ['một từ chữ thường trong thuộc tính', el('<Modal title="reset" />'), ['"reset"']],
  ['giá trị đầu của ô nhập', el('<TextInput defaultValue="Bank" />'), ['"Bank"']],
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
  ['lời gọi đặt thông báo, một từ', "export const f = () => setFormAlert('Failed');", ["'Failed'"]],
  ['lời gọi đặt thông báo', "export const f = () => setErrorMessage('Invalid photo');", ["'Invalid photo'"]],
  ['biến', "export const pageTitle = 'Mailbox';", ["'Mailbox'"]],
  ['gán lại', "export const f = (o) => { o.errorMessage = 'Failed'; };", ["'Failed'"]],
  ['giá trị mặc định của tham số', "export const F = ({ label = 'Save' }) => label;", ["'Save'"]],
];

/** Câu nhiều từ ở nơi không có tên gợi ý gì: mặc định là bị báo. */
const PROSE = [
  ['trường tên lạ', "export const a = { zebra: 'Wait time exceeded' };", ["'Wait time exceeded'"]],
  ['thuộc tính tên lạ', el('<Card zebra="Device identity" />'), ['"Device identity"']],
  ['đối số của lời gọi', "export const f = () => zebra('Request failed');", ["'Request failed'"]],
  ['giá trị trả về của hàm thường', "export function f() { return 'No subject'; }", ["'No subject'"]],
  ['có dấu câu giữa hai từ', "export const a = zebra('Saved, reload');", ["'Saved, reload'"]],
  ['dấu nối có khoảng trắng', "export const f = (a) => a.join(' at ');", ["' at '"]],
  ['đoạn đầu của câu ghép', "export const f = (n) => zebra('Total ' + n);", ["'Total '"]],
  ['đoạn cuối của câu ghép', 'export const f = (n) => zebra(`${n} files`);', ['} files`']],
  ['khóa trùng tên CSS', "export const a = { ['border thick']: 1 };", ["'border thick'"]],
  ['lỗi được ném', "export const f = () => { throw new Error('No subject'); };", ["'No subject'"]],
  [
    'lỗi ném rồi bắt lại để hiện thông điệp',
    "export const a = { render: (r) => { try { if (!r.subject) throw new Error('No subject'); return r.subject; } catch (err) { return err.message; } } };",
    ["'No subject'"],
  ],
  [
    'thông điệp mặc định của lớp lỗi',
    "export class E extends Error { constructor(message = 'Not ready') { super(message); } }",
    ["'Not ready'"],
  ],
  ['tham số tên lạ của hàm dựng', "export class E extends Error { constructor(zebra = 'Not ready') { super(zebra); } }", ["'Not ready'"]],
  ['thông điệp cố định của lớp lỗi', "export class E extends Error { constructor() { super('Not ready'); } }", ["'Not ready'"]],
  ['lỗi không ném mà lấy thông điệp', "export const f = (a) => a || new Error('No subject').message;", ["'No subject'"]],
  ['từ sau có gạch nối', "export const f = (a) => zebra(a ?? 'No e-mail');", ["'No e-mail'"]],
  ['từ đứng sau số', "export const a = zebra('10 files');", ["'10 files'"]],
  ['từ đứng trước số', "export const a = zebra('Page 2');", ["'Page 2'"]],
  ['thuộc tính trợ năng không nhận id', el('<p aria-zebra="Two words" />'), ['"Two words"']],
  ['chữ đứng trước calc', "export const a = zebra('Total calc(1px + 2px)');", ["'Total calc(1px + 2px)'"]],
  ['chữ đứng sau calc', "export const a = zebra('calc(1px + 2px): Total');", ["'calc(1px + 2px): Total'"]],
  ['chữ trong calc', "export const a = zebra('calc(Total count)');", ["'calc(Total count)'"]],
  ['chữ chèn vào mẫu calc', "export const a = zebra(`calc(${'Total count'})`);", ["'Total count'"]],
  ['câu đưa vào useMediaQuery', "export const f = () => useMediaQuery('No subject');", ["'No subject'"]],
  ['chữ sau truy vấn màn hình', "export const a = zebra('(min-width: 48em) wide');", ["'(min-width: 48em) wide'"]],
  ['chữ, dấu câu rồi tới số', "export const a = zebra('Total: 2');", ["'Total: 2'"]],
  ['số rồi tới từ có gạch nối', "export const a = zebra('1 e-mail');", ["'1 e-mail'"]],
  ['mô tả trợ năng truyền qua props', el("<input {...{ 'aria-description': 'Hint text' }} />"), ["'Hint text'"]],
  ['mô tả trợ năng', el('<input aria-description="Hint text" />'), ['"Hint text"']],
  ['giá trị mặc định ngoài hàm dựng', "export function f(zebra = 'Two words') { return zebra; }", ["'Two words'"]],
  ['đối số bọc trong lỗi là lời gọi khác', "export const f = () => new Error(zebra('Two words'));", ["'Two words'"]],
];

/** Mỗi dòng giữ một vế của các biểu thức trong luật: bỏ vế đó thì ca này đỏ. */
const EDGES = [
  ['chữ hoa có dấu', "export const a = zebra('Đ');", ["'Đ'"]],
  ['từ hai chữ cái đứng ngay trước khoảng trắng', "export const a = zebra('No 2');", ["'No 2'"]],
  ['từ hai chữ cái đứng ngay sau khoảng trắng', "export const a = zebra('2 no');", ["'2 no'"]],
  ['thuộc tính có đuôi là tên danh sách mã', el('<p xclassName="Two words" />'), ['"Two words"']],
  ['thuộc tính có đầu là tên danh sách mã', el('<p classNameX="Two words" />'), ['"Two words"']],
  ['tên trường có đuôi là tên CSS', "export const a = { subgrid: 'first second' };", ["'first second'"]],
  ['đơn vị rời khỏi số', "export const a = zebra('calc(1 px + 2 px)');", ["'calc(1 px + 2 px)'"]],
  ['tên bắt đầu bằng tên nơi nhận chữ', "export const a = { labelKey: 'Save' };", []],
  ['tên hằng có gạch dưới', "export const HTTP_HEADER = 'Content-Type';", []],
  ['tên có số đứng trước', "export const a = { h1title: 'Save', $title: 'Save' };", []],
  ['tên có dấu chấm', "export const a = { 'http.header': 'Content-Type' };", []],
  ['tên nhiều chữ hoa', "export const a = { submitLabel: 'Save' };", ["'Save'"]],
  ['tên có gạch nối', "export const a = { 'default-value': 'Save' };", ["'Save'"]],
  ['lời gọi có set ở đầu từ khác', "export const f = () => settingsMessage('Failed');", []],
  ['lời gọi show…', "export const f = () => showMessage('Failed');", ["'Failed'"]],
  ['lời gọi có set ở giữa tên', "export const f = () => resetMessage('Failed');", []],
  ['chữ trước mã màu', "export const a = { text: 'A#abc' };", ["'A#abc'"]],
  ['chữ sau mã màu', "export const a = { text: '#abcXyz' };", ["'#abcXyz'"]],
  ['mã màu viết hoa', "export const a = { text: '#ABCDEF' };", []],
  ['mã màu có số', "export const a = { text: '#ab12cd' };", []],
  ['số trước mã nghiệp vụ', "export const a = { error: '1A_B' };", ["'1A_B'"]],
  ['chữ thường sau mã nghiệp vụ', "export const a = { error: 'STALE_VERSIONs' };", ["'STALE_VERSIONs'"]],
  ['mã nghiệp vụ ba phần', "export const a = { error: 'NOT_FOUND_YET' };", []],
  ['mã nghiệp vụ có số', "export const a = { error: 'M3_A2' };", []],
  ['dấu chấm than sau từ thường', "export const a = { error: 'done!' };", ["'done!'"]],
  ...['.xlsx', ':host', 'mailbox:list', 'list.title', 'min-width', 'step2'].map((code) => [
    `định danh ${code}`,
    `export const a = { error: '${code}' };`,
    [],
  ]),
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
  ['CSS nhiều từ', "export const a = (c) => ({ border: `1px solid ${c}`, transition: c ? 'color ease' : `opacity ease ${c}` });"],
  ['CSS nhiều từ sau ??', "export const a = (c) => ({ border: c ?? '1px solid' });"],
  ['CSS nhiều từ có ép kiểu', "export const a = { border: '1px solid' as string };"],
  ['lớp CSS nhiều từ', el('<p className="card wide" />')],
  ['lớp CSS nhiều từ trong {}', el("<p className={'card wide'} />")],
  ['đối số của phương thức trong nơi nhận chữ', "export const a = (d) => ({ label: d.format('HH') });"],
  ['phép tính độ dài CSS', el("<Box size={a ? 'calc(100vw - 2rem)' : `calc(100dvh - ${n} - 14rem)`} />")],
  ['truy vấn màn hình', "export const f = () => useMediaQuery('(min-width: 48em)', false);"],
  ['danh sách id truyền qua props', el("<input {...{ 'aria-describedby': 'hint error' }} />")],
  ['phép tính CSS có biến môi trường', 'export const f = (h) => ({ bottom: `calc(${h} + env(safe-area-inset-bottom))` });'],
  ['danh sách id trợ năng', el('<input aria-describedby="hint error" aria-labelledby={a ? \'name unit\' : n} />')],
  ['mã của lỗi nội bộ', "export const f = () => { throw new NotReadyError('SCOPE_CHANGED'); };"],
  ['phép so với câu', "export const f = (e) => e.message === 'from and to must be given together';"],
  ['đường nét SVG', 'export const f = (x, y) => zebra(`M ${x} ${y} L ${y}`);'],
  ['mã của tab đang mở', el('<Tabs defaultValue="Steps"><Tabs.Panel value="Steps" /></Tabs>')],
  ['đối số của lời gọi trong nơi nhận chữ', "export const a = { label: format('DD/MM/YYYY') };"],
  ['hàm lồng không phải giá trị trả về', "export const a = { label: () => { const f = () => { return 'Hidden'; }; return f.length; } };"],
  ['lớp lỗi nội bộ', "export class E extends Error { constructor(message = 'NOT_READY') { super(message); } }"],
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

  it('W10-7: câu nhiều từ bị báo ở mọi vị trí, trừ các ngữ cảnh kỹ thuật', () => {
    for (const [name, code, expected] of PROSE) {
      assert.deepEqual(flagged(code), expected, name);
    }
  });

  it('W10-8: cùng một chuỗi ở hai vị trí thì chỉ báo vị trí hiển thị, đúng tọa độ', () => {
    const at = (code) =>
      report(code).map(({ ruleId, messageId, severity, line, column, endLine, endColumn }) => [
        ruleId, messageId, severity, line, column, endLine, endColumn,
      ]);
    assert.deepEqual(at("export const A = (a) => (\n  <p>{a === 'Saved' ? 'Saved' : a}</p>\n);"), [
      [RULE, 'hardcoded', 2, 2, 23, 2, 30],
    ]);
    assert.deepEqual(at("export const a = { className: 'Card', label: 'Card' };"), [
      [RULE, 'hardcoded', 2, 1, 46, 1, 52],
    ]);
  });

  it('W10-9: mọi thuộc tính nhận danh sách mã đều được miễn', () => {
    const names =
      'className aria-controls aria-describedby aria-details aria-errormessage aria-flowto aria-labelledby aria-owns';
    for (const name of names.split(' ')) {
      assert.deepEqual(flagged(el(`<p ${name}="first second" />`)), [], name);
    }
  });

  it('W10-10: mọi dạng giá trị CSS và mọi tên trường CSS nhận nhiều từ đều được miễn', () => {
    const units = 'px em rem vw vh dvh dvw %'.split(' ');
    const values = [
      ...units.map((unit) => `calc(1${unit} + 2${unit})`),
      'calc((1.5px - 2px) * 3 / 4)',
      'calc(1px + env(safe-area-inset-bottom))',
      ...['min-width', 'max-width', 'min-height', 'max-height'].flatMap((side) =>
        ['48em', '768px', '47.99em'].map((size) => `(${side}: ${size})`),
      ),
    ];
    for (const value of values) {
      assert.deepEqual(flagged(`export const a = zebra('${value}');`), [], value);
      // Đối chứng: thừa một từ ở ngoài thì bị báo.
      assert.deepEqual(flagged(`export const a = zebra('${value} wide');`), [`'${value} wide'`], value);
    }
    const names =
      'border borderBottom outline transition animation transform font grid flex background backgroundColor boxShadow margin padding inset willChange';
    for (const name of names.split(' ')) {
      assert.deepEqual(flagged(`export const a = { ${name}: 'first second' };`), [], name);
    }
  });

  it('W10-11: từng vế của các biểu thức nhận ra tên, mã và câu đều có tác dụng', () => {
    for (const [name, code, expected] of EDGES) {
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
      'label title message placeholder description header heading text caption tooltip help hint summary notice error alt content defaultValue submitLabel cancelLabel closeButtonLabel reloadLabel backLabel legend formAlert actionsHeader emptyMessage nothingFoundMessage ariaLabel aria-label aria-description aria-placeholder aria-valuetext searchPlaceholder errorText';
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
    for (const file of ['mock/db/names.ts', 'mock/handlers/tickets.ts', 'pages/a.test.tsx', 'session/a.test.ts']) {
      assert.equal(await levelOf(file), undefined, file);
    }
  });
});
