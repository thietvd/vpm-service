import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  checkTraceability,
  findDuplicateJsonKeys,
  readCases,
  readRequirements,
  summarize,
} from './traceability-rules.js';

function ruleIds(errors) {
  return errors.map(({ rule, id }) => ({ rule, id }));
}

describe('T06-01 readRequirements', () => {
  it('T06-01: đọc đúng mã ở đầu dòng bảng, giữ thứ tự và mã lặp, bỏ mã giữa câu và Phụ lục B', () => {
    const spec = [
      '## 5. Đặc tả chức năng',
      '| Mã | Yêu cầu | Ưu tiên |',
      '| --- | --- | --- |',
      '| FR-M1-01 | Đăng nhập (liên quan FR-M1-99) | P1 |',
      '| FR-M5-03a | Yêu cầu có đuôi chữ | P1 |',
      '| FR-APP-01 | Ứng dụng di động | P1 |',
      '| FR-M1-01 | Dòng lặp lại có chủ đích | P1 |',
      'Đoạn văn nhắc tới FR-M2-05 ở giữa câu không được tính.',
      '  | FR-M3-01 | Dòng có dấu cách trước dấu gạch không khớp | P1 |',
      '## Phụ lục B. Ma trận truy vết',
      '| G1 Tự chủ | Thước đo | FR-M1-05, FR-M1-09 | 13.3 | GĐ1 |',
      '| M1 Nền tảng | FR-M1-01 đến FR-M1-13 | Phân quyền | GĐ1 |',
    ].join('\r\n');

    assert.deepEqual(readRequirements(spec), [
      'FR-M1-01',
      'FR-M5-03a',
      'FR-APP-01',
      'FR-M1-01',
    ]);
  });
});

describe('T06-02 checkTraceability & summarize', () => {
  const validDue = (id, file, title) => ({
    status: 'due',
    conditions: [
      {
        id: `${id}.ok`,
        text: 'Điều kiện hợp lệ',
        tests: [{ file, title }],
      },
    ],
  });

  it('T06-02a: missing — đỏ khi thiếu mã ở JSON, xanh khi đủ', () => {
    const casesOf = () => [{ title: 'passes', line: 1, state: 'run' }];
    const red = checkTraceability({
      requirements: ['FR-M1-01', 'FR-M1-02'],
      groups: { m1: { 'FR-M1-01': validDue('FR-M1-01', 'a.test.ts', 'passes') } },
      casesOf,
    });
    assert.deepEqual(ruleIds(red), [{ rule: 'missing', id: 'FR-M1-02' }]);

    const green = checkTraceability({
      requirements: ['FR-M1-01', 'FR-M1-02'],
      groups: {
        m1: {
          'FR-M1-01': validDue('FR-M1-01', 'a.test.ts', 'passes'),
          'FR-M1-02': validDue('FR-M1-02', 'a.test.ts', 'passes'),
        },
      },
      casesOf,
    });
    assert.deepEqual(green, []);
  });

  it('T06-02b: unknown — đỏ khi JSON có mã không ở đặc tả, xanh khi bỏ', () => {
    const casesOf = () => [{ title: 'passes', line: 1, state: 'run' }];
    const red = checkTraceability({
      requirements: ['FR-M1-01'],
      groups: {
        m1: {
          'FR-M1-01': validDue('FR-M1-01', 'a.test.ts', 'passes'),
          'FR-M1-99': { status: 'later', phase: 'GĐ3' },
        },
      },
      casesOf,
    });
    assert.deepEqual(ruleIds(red), [{ rule: 'unknown', id: 'FR-M1-99' }]);

    const green = checkTraceability({
      requirements: ['FR-M1-01'],
      groups: { m1: { 'FR-M1-01': validDue('FR-M1-01', 'a.test.ts', 'passes') } },
      casesOf,
    });
    assert.deepEqual(green, []);
  });

  it('T06-02c: duplicate — lặp trong đặc tả, ở hai tệp, sai nhóm, khóa lặp trong cùng tệp JSON', () => {
    const casesOf = () => [{ title: 'passes', line: 1, state: 'run' }];

    const dupSpec = checkTraceability({
      requirements: ['FR-M1-01', 'FR-M1-01'],
      groups: { m1: { 'FR-M1-01': validDue('FR-M1-01', 'a.test.ts', 'passes') } },
      casesOf,
    });
    assert.deepEqual(ruleIds(dupSpec), [{ rule: 'duplicate', id: 'FR-M1-01' }]);

    const dupTwoFiles = checkTraceability({
      requirements: ['FR-M1-01'],
      groups: {
        m1: { 'FR-M1-01': validDue('FR-M1-01', 'a.test.ts', 'passes') },
        m2: { 'FR-M1-01': validDue('FR-M1-01', 'a.test.ts', 'passes') },
      },
      casesOf,
    });
    assert.deepEqual(ruleIds(dupTwoFiles), [{ rule: 'duplicate', id: 'FR-M1-01' }]);

    const wrongGroup = checkTraceability({
      requirements: ['FR-M1-01', 'FR-M2-01'],
      groups: {
        m1: {
          'FR-M1-01': validDue('FR-M1-01', 'a.test.ts', 'passes'),
          'FR-M2-01': { status: 'pending', pr: '06b' },
        },
        m2: {},
      },
      casesOf,
    });
    assert.deepEqual(ruleIds(wrongGroup), [{ rule: 'duplicate', id: 'FR-M2-01' }]);

    const rawJson = `{
      "FR-M1-01": { "status": "later", "phase": "GĐ3" },
      "FR-M1-02": { "status": "due", "conditions": [{ "id": "FR-M1-02.a", "text": "\\"FR-M1-01\\": text", "gap": "#1" }] },
      "FR-M1-01": { "status": "later", "phase": "GĐ3" }
    }`;
    assert.deepEqual(findDuplicateJsonKeys(rawJson), ['FR-M1-01']);
    assert.deepEqual(
      findDuplicateJsonKeys('{ "FR-M1-01": { "status": "later", "phase": "GĐ3" } }'),
      [],
    );

    const dupSameFile = checkTraceability({
      requirements: ['FR-M1-01'],
      groups: { m1: { 'FR-M1-01': validDue('FR-M1-01', 'a.test.ts', 'passes') } },
      casesOf,
      duplicateKeys: [{ group: 'm1', id: 'FR-M1-01' }],
    });
    assert.deepEqual(ruleIds(dupSameFile), [{ rule: 'duplicate', id: 'FR-M1-01' }]);

    const green = checkTraceability({
      requirements: ['FR-M1-01', 'FR-M2-01'],
      groups: {
        m1: { 'FR-M1-01': validDue('FR-M1-01', 'a.test.ts', 'passes') },
        m2: { 'FR-M2-01': { status: 'pending', pr: '06b' } },
      },
      casesOf,
    });
    assert.deepEqual(green, []);
  });

  it('T06-02d: shape — từ chối mọi sai cấu trúc kể cả gap #0, xanh khi chuẩn và summarize đúng thứ tự', () => {
    const casesOf = () => [{ title: 'passes', line: 1, state: 'run' }];

    const bad = checkTraceability({
      requirements: [
        'FR-M1-01',
        'FR-M1-02',
        'FR-M1-03',
        'FR-M1-04',
        'FR-M1-05',
        'FR-M1-06',
        'FR-M1-07',
        'FR-M1-08',
        'FR-M2-01',
        'FR-M6-01',
      ],
      groups: {
        m1: {
          'FR-M1-01': { status: 'due', conditions: [] },
          'FR-M1-02': {
            status: 'due',
            extra: true,
            conditions: [{ id: 'FR-M1-02.a', text: 'Ok', gap: '#12' }],
          },
          'FR-M1-03': {
            status: 'due',
            conditions: [{ id: 'FR-M1-03.zero', text: 'Chưa có số issue', gap: '#0' }],
          },
          'FR-M1-04': {
            status: 'due',
            conditions: [
              {
                id: 'FR-M1-04.both',
                text: 'Có cả hai',
                gap: '#10',
                tests: [{ file: 'a.test.ts', title: 'passes' }],
              },
            ],
          },
          'FR-M1-05': {
            status: 'due',
            conditions: [{ id: 'FR-M1-99.wrong', text: 'Sai tiền tố', gap: '#10' }],
          },
          'FR-M1-06': {
            status: 'due',
            conditions: [
              { id: 'FR-M1-06.dup', text: 'Một', gap: '#10' },
              { id: 'FR-M1-06.dup', text: 'Hai', gap: '#11' },
            ],
          },
          'FR-M1-07': {
            status: 'due',
            conditions: [{ id: 'FR-M1-07.none', text: 'Không có tests/gap/later' }],
          },
          'FR-M1-08': {
            status: 'due',
            conditions: [
              {
                id: 'FR-M1-08.backslash',
                text: 'Đường dẫn Windows',
                tests: [{ file: 'apps\\a.test.ts', title: 'passes' }],
              },
            ],
          },
        },
        m2: { 'FR-M2-01': { status: 'pending', pr: '06a' } },
        m6: { 'FR-M6-01': { status: 'later', phase: 'GĐ2' } },
      },
      casesOf,
    });
    assert.deepEqual(ruleIds(bad), [
      { rule: 'shape', id: 'FR-M1-01' },
      { rule: 'shape', id: 'FR-M1-02' },
      { rule: 'shape', id: 'FR-M1-03.zero' },
      { rule: 'shape', id: 'FR-M1-04.both' },
      { rule: 'shape', id: 'FR-M1-05' },
      { rule: 'shape', id: 'FR-M1-06.dup' },
      { rule: 'shape', id: 'FR-M1-07.none' },
      { rule: 'shape', id: 'FR-M1-08.backslash' },
      { rule: 'shape', id: 'FR-M2-01' },
      { rule: 'shape', id: 'FR-M6-01' },
    ]);

    const groups = {
      app: { 'FR-APP-01': { status: 'later', phase: 'GĐ3' } },
      m10: { 'FR-M10-01': { status: 'later', phase: 'GĐ6' } },
      m2: { 'FR-M2-01': { status: 'pending', pr: '06b' } },
      m1: {
        'FR-M1-01': {
          status: 'due',
          conditions: [
            { id: 'FR-M1-01.ok', text: 'Có ca', tests: [{ file: 'a.test.ts', title: 'passes' }] },
            { id: 'FR-M1-01.gap', text: 'Thiếu ca', gap: '#134' },
            { id: 'FR-M1-01.later', text: 'Giai đoạn sau', later: 'GĐ3' },
          ],
        },
      },
    };
    const green = checkTraceability({
      requirements: ['FR-M1-01', 'FR-M2-01', 'FR-M10-01', 'FR-APP-01'],
      groups,
      casesOf,
    });
    assert.deepEqual(green, []);
    assert.deepEqual(summarize(groups), [
      { group: 'm1', met: 1, gap: 1, later: 1, pending: 0 },
      { group: 'm2', met: 0, gap: 0, later: 0, pending: 1 },
      { group: 'm10', met: 0, gap: 0, later: 1, pending: 0 },
      { group: 'app', met: 0, gap: 0, later: 1, pending: 0 },
    ]);
  });

  it('T06-02e: test-missing — thiếu tệp hoặc sai tiêu đề (kèm gợi ý gần nhất), xanh khi khớp', () => {
    const casesOf = (file) =>
      file === 'exists.test.ts'
        ? [
            { title: 'completely unrelated title', line: 2, state: 'run' },
            { title: 'logs in with valid credentials', line: 5, state: 'run' },
          ]
        : null;

    const red = checkTraceability({
      requirements: ['FR-M1-01'],
      groups: {
        m1: {
          'FR-M1-01': {
            status: 'due',
            conditions: [
              {
                id: 'FR-M1-01.no-file',
                text: 'Tệp không có',
                tests: [{ file: 'missing.test.ts', title: 'anything' }],
              },
              {
                id: 'FR-M1-01.bad-title',
                text: 'Sai tiêu đề',
                tests: [{ file: 'exists.test.ts', title: 'logs in with valid credential' }],
              },
            ],
          },
        },
      },
      casesOf,
    });
    assert.deepEqual(ruleIds(red), [
      { rule: 'test-missing', id: 'FR-M1-01.no-file' },
      { rule: 'test-missing', id: 'FR-M1-01.bad-title' },
    ]);
    assert.match(red[1].message, /logs in with valid credentials/);

    const green = checkTraceability({
      requirements: ['FR-M1-01'],
      groups: {
        m1: {
          'FR-M1-01': validDue('FR-M1-01', 'exists.test.ts', 'logs in with valid credentials'),
        },
      },
      casesOf,
    });
    assert.deepEqual(green, []);
  });

  it('T06-02f: test-ambiguous — hai ca cùng tiêu đề trong một tệp bị đỏ, duy nhất thì xanh', () => {
    const red = checkTraceability({
      requirements: ['FR-M1-01'],
      groups: { m1: { 'FR-M1-01': validDue('FR-M1-01', 'dup.test.ts', 'same title') } },
      casesOf: () => [
        { title: 'same title', line: 3, state: 'run' },
        { title: 'same title', line: 9, state: 'run' },
      ],
    });
    assert.deepEqual(ruleIds(red), [{ rule: 'test-ambiguous', id: 'FR-M1-01.ok' }]);

    const green = checkTraceability({
      requirements: ['FR-M1-01'],
      groups: { m1: { 'FR-M1-01': validDue('FR-M1-01', 'dup.test.ts', 'same title') } },
      casesOf: () => [
        { title: 'same title', line: 3, state: 'run' },
        { title: 'other title', line: 9, state: 'run' },
      ],
    });
    assert.deepEqual(green, []);
  });

  it('T06-02g: test-off — ca bị tắt bị đỏ, ca đang chạy thì xanh', () => {
    const red = checkTraceability({
      requirements: ['FR-M1-01'],
      groups: { m1: { 'FR-M1-01': validDue('FR-M1-01', 'a.test.ts', 'skipped case') } },
      casesOf: () => [{ title: 'skipped case', line: 4, state: 'off' }],
    });
    assert.deepEqual(ruleIds(red), [{ rule: 'test-off', id: 'FR-M1-01.ok' }]);

    const green = checkTraceability({
      requirements: ['FR-M1-01'],
      groups: { m1: { 'FR-M1-01': validDue('FR-M1-01', 'a.test.ts', 'skipped case') } },
      casesOf: () => [{ title: 'skipped case', line: 4, state: 'run' }],
    });
    assert.deepEqual(green, []);
  });

  it('T06-02h: test-condition — đỏ với điều kiện ngoài danh sách, xanh với 3 điều kiện chuẩn và phép phủ định/ghép', () => {
    const badCases = [
      { title: 'c1', line: 1, state: 'conditional', condition: "process.env['CI']" },
      {
        title: 'c2',
        line: 2,
        state: 'conditional',
        condition: "process.platform==='win32'||process.getuid?.()===0",
      },
      { title: 'c3', line: 3, state: 'conditional', condition: 'HAS_POSTGRES&&CUSTOM_FLAG' },
    ];
    const red = checkTraceability({
      requirements: ['FR-M1-01'],
      groups: {
        m1: {
          'FR-M1-01': {
            status: 'due',
            conditions: [
              { id: 'FR-M1-01.c1', text: 'CI', tests: [{ file: 'a.test.ts', title: 'c1' }] },
              { id: 'FR-M1-01.c2', text: 'getuid', tests: [{ file: 'a.test.ts', title: 'c2' }] },
              { id: 'FR-M1-01.c3', text: 'custom', tests: [{ file: 'a.test.ts', title: 'c3' }] },
            ],
          },
        },
      },
      casesOf: () => badCases,
    });
    assert.deepEqual(ruleIds(red), [
      { rule: 'test-condition', id: 'FR-M1-01.c1' },
      { rule: 'test-condition', id: 'FR-M1-01.c2' },
      { rule: 'test-condition', id: 'FR-M1-01.c3' },
    ]);

    const okCases = [
      { title: 'k1', line: 1, state: 'conditional', condition: '!HAS_POSTGRES' },
      { title: 'k2', line: 2, state: 'conditional', condition: "process.env['TEST_DATABASE_URL']" },
      {
        title: 'k3',
        line: 3,
        state: 'conditional',
        condition: "!(process.platform==='win32')",
      },
      {
        title: 'k4',
        line: 4,
        state: 'conditional',
        condition: "(!HAS_POSTGRES)&&(process.platform!=='win32')",
      },
    ];
    const green = checkTraceability({
      requirements: ['FR-M1-01'],
      groups: {
        m1: {
          'FR-M1-01': {
            status: 'due',
            conditions: okCases.map((c) => ({
              id: `FR-M1-01.${c.title}`,
              text: 'Hợp lệ',
              tests: [{ file: 'a.test.ts', title: c.title }],
            })),
          },
        },
      },
      casesOf: () => okCases,
    });
    assert.deepEqual(green, []);
  });
});

describe('T06-03 readCases — kiểu tiêu đề và biến thể gọi', () => {
  it('T06-03a: nháy đơn, nháy kép, chuỗi mẫu giữ nguyên $name, %s, ${...}', () => {
    const src = [
      "it('single $name %s', () => {});",
      'test("double quotes", async () => {});',
      'it(`template ${role} $id %s`, () => {});',
    ].join('\n');
    assert.deepEqual(readCases(src), [
      { title: 'single $name %s', line: 1, state: 'run' },
      { title: 'double quotes', line: 2, state: 'run' },
      { title: 'template ${role} $id %s', line: 3, state: 'run' },
    ]);
  });

  it('T06-03b: it.each, it.each<T>, it.each`...`, it.for, it.concurrent', () => {
    const src = [
      "it.each(['a', 'b'])('case %s', () => {});",
      "it.each<{ name: string; fn: (x: number) => boolean }>([])('generic $name', () => {});",
      'it.each`\n  a | b\n  ${1} | ${2}\n`("tagged $a", () => {});',
      "it.for([1, 2])('for %s', () => {});",
      "it.concurrent('parallel case', () => {});",
    ].join('\n');
    assert.deepEqual(readCases(src), [
      { title: 'case %s', line: 1, state: 'run' },
      { title: 'generic $name', line: 2, state: 'run' },
      { title: 'tagged $a', line: 3, state: 'run' },
      { title: 'for %s', line: 7, state: 'run' },
      { title: 'parallel case', line: 8, state: 'run' },
    ]);
  });

  it('T06-03c: xuống dòng giữa các đối số giữ đúng số dòng', () => {
    const src = [
      'describe("suite", () => {',
      '  it(',
      "    'multiline title',",
      '    { timeout: 10_000 },',
      '    async () => {},',
      '  );',
      '});',
    ].join('\n');
    assert.deepEqual(readCases(src), [{ title: 'multiline title', line: 2, state: 'run' }]);
  });

  it('T06-03d: giải thoát chuẩn và trả title: null cho biến hoặc kiểu thoát lạ', () => {
    const src = [
      "it('it\\'s \"quoted\" \\`tick\\` \\\\path\\n\\t\\u00e9', () => {});",
      'it(dynamicTitle, () => {});',
      "it('bad \\x41 escape', () => {});",
      "it('bad \\u{1F600} escape', () => {});",
      "it('a' + 'b', () => {});",
    ].join('\n');
    assert.deepEqual(readCases(src), [
      { title: 'it\'s "quoted" `tick` \\path\n\té', line: 1, state: 'run' },
      { title: null, line: 2, state: 'run' },
      { title: null, line: 3, state: 'run' },
      { title: null, line: 4, state: 'run' },
      { title: null, line: 5, state: 'run' },
    ]);
  });

  it('T06-03e: bỏ test.describe, test.step, test.setTimeout, móc và phương thức cùng tên', () => {
    const src = [
      'test.setTimeout(30000);',
      'test.beforeEach(async () => {});',
      'test.afterEach(async () => {});',
      'test.describe("group", () => {',
      '  test("real case", async () => {',
      '    await test.step("inner step", async () => {});',
      '    /abc/.test("abc");',
      '    obj.it("not a test");',
      '  });',
      '});',
    ].join('\n');
    assert.deepEqual(readCases(src), [{ title: 'real case', line: 5, state: 'run' }]);
  });
});

describe('T06-04 readCases — trạng thái off, only, conditional', () => {
  it('T06-04a: skip, todo, fails, fixme ở chính ca -> off', () => {
    const src = [
      "it.skip('a', () => {});",
      "it.todo('b');",
      "it.fails('c', () => {});",
      "test.fixme('d', () => {});",
    ].join('\n');
    assert.deepEqual(readCases(src), [
      { title: 'a', line: 1, state: 'off' },
      { title: 'b', line: 2, state: 'off' },
      { title: 'c', line: 3, state: 'off' },
      { title: 'd', line: 4, state: 'off' },
    ]);
  });

  it('T06-04b: skip, todo, fails, fixme ở describe bao ngoài hai lớp -> off', () => {
    const src = [
      "describe.skip('L1', () => {",
      "  describe('L2', () => {",
      "    it('nested skip', () => {});",
      '  });',
      '});',
      "test.describe.fixme('PW1', () => {",
      "  test.describe('PW2', () => {",
      "    test('nested fixme', () => {});",
      '  });',
      '});',
      "describe.todo('T1', () => { it('nested todo', () => {}); });",
      "describe.fails('F1', () => { it('nested fails', () => {}); });",
    ].join('\n');
    assert.deepEqual(readCases(src), [
      { title: 'nested skip', line: 3, state: 'off' },
      { title: 'nested fixme', line: 8, state: 'off' },
      { title: 'nested todo', line: 11, state: 'off' },
      { title: 'nested fails', line: 12, state: 'off' },
    ]);
  });

  it('T06-04c: only ở một ca làm ca khác cùng tệp thành off', () => {
    const src = [
      "it('sibling off', () => {});",
      "it.only('focused run', () => {});",
    ].join('\n');
    assert.deepEqual(readCases(src), [
      { title: 'sibling off', line: 1, state: 'off' },
      { title: 'focused run', line: 2, state: 'run' },
    ]);
  });

  it('T06-04d: describe.only giữ ca bên trong là run, ngoài là off, skip bên trong vẫn off', () => {
    const src = [
      "it('outside', () => {});",
      "describe.only('focused', () => {",
      "  describe('inner', () => {",
      "    it('inside run', () => {});",
      "    it.skip('inside skip', () => {});",
      '  });',
      '});',
    ].join('\n');
    assert.deepEqual(readCases(src), [
      { title: 'outside', line: 1, state: 'off' },
      { title: 'inside run', line: 4, state: 'run' },
      { title: 'inside skip', line: 5, state: 'off' },
    ]);
  });

  it('T06-04e: skipIf/runIf một lớp, hai lớp nối &&, và off thắng conditional', () => {
    const src = [
      "describe.skipIf(!HAS_POSTGRES)('PG', () => {",
      "  it.runIf(process.platform !== 'win32').each([1])('two layers %s', () => {});",
      "  it.skip('off wins', () => {});",
      '});',
      "it.runIf(process.env['TEST_DATABASE_URL'])('single', () => {});",
    ].join('\n');
    assert.deepEqual(readCases(src), [
      {
        title: 'two layers %s',
        line: 2,
        state: 'conditional',
        condition: "!HAS_POSTGRES&&process.platform!=='win32'",
      },
      { title: 'off wins', line: 3, state: 'off' },
      {
        title: 'single',
        line: 5,
        state: 'conditional',
        condition: "process.env['TEST_DATABASE_URL']",
      },
    ]);
  });
});

describe('T06-05 readCases — bỏ qua chú thích và chuỗi khác', () => {
  it('T06-05: không nhận ca nằm trong chú thích dòng, chú thích khối hoặc chuỗi', () => {
    const src = [
      "// it('commented line', () => {});",
      "/* test('commented block', () => {}); */",
      "const sample = \"it('inside string', () => {})\";",
      "const tpl = `test('inside template', () => {})`;",
      "it('only real case', () => {});",
    ].join('\n');
    assert.deepEqual(readCases(src), [{ title: 'only real case', line: 5, state: 'run' }]);
  });
});
