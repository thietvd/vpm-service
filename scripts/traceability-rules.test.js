import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import process from 'node:process';
import { describe, it } from 'node:test';
import { readCasesOf } from './traceability-files.js';
import {
  checkTraceability,
  findDuplicateJsonKeys,
  readCases,
  readErrorCodes,
  readQueues,
  readRequirements,
  readTestCodes,
  summarize,
} from './traceability-rules.js';

function ruleIds(errors) {
  return errors.map(({ rule, id }) => ({ rule, id }));
}

const CLI_PATH = path.join(import.meta.dirname, 'check-traceability.js');

function runCli(args, cwd = process.cwd()) {
  const res = spawnSync(process.execPath, [CLI_PATH, ...args], {
    cwd,
    encoding: 'utf8',
    stdio: 'pipe',
  });
  return {
    status: res.status ?? 1,
    stdout: String(res.stdout ?? ''),
    stderr: String(res.stderr ?? ''),
  };
}

function runCliAsync(args, cwd = process.cwd()) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [CLI_PATH, ...args], {
      cwd,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', (chunk) => {
      stdout += chunk;
    });
    child.stderr.on('data', (chunk) => {
      stderr += chunk;
    });
    child.on('close', (code) => {
      resolve({ status: code ?? 1, stdout, stderr });
    });
  });
}

describe('T06-01 readRequirements', () => {
  it('T06-01: đọc đúng mã ở đầu dòng bảng trước Phụ lục B, dừng ở Phụ lục B kể cả dòng cùng dạng bảng', () => {
    const spec = [
      '## 5. Đặc tả chức năng',
      '| Mã | Yêu cầu | Ưu tiên |',
      '| --- | --- | --- |',
      '| FR-M1-01 | Đăng nhập (liên quan FR-M1-98) | P1 |',
      '| FR-M1-99 | Dòng bảng trước Phụ lục B phải được đọc | P1 |',
      '| FR-M5-03a | Yêu cầu có đuôi chữ | P1 |',
      '| FR-APP-01 | Ứng dụng di động | P1 |',
      '| FR-M1-01 | Dòng lặp lại có chủ đích | P1 |',
      'Đoạn văn nhắc tới FR-M2-05 ở giữa câu không được tính.',
      '  | FR-M3-01 | Dòng có dấu cách trước dấu gạch không khớp | P1 |',
      '## Phụ lục B. Ma trận truy vết',
      '| FR-M1-99 | Dòng bảng cùng dạng nhưng nằm trong Phụ lục B phải bỏ | P1 |',
      '| FR-M1-97 | Dòng khác trong Phụ lục B cũng phải bỏ | P1 |',
      '| G1 Tự chủ | Thước đo | FR-M1-05, FR-M1-09 | 13.3 | GĐ1 |',
      '| M1 Nền tảng | FR-M1-01 đến FR-M1-13 | Phân quyền | GĐ1 |',
    ].join('\r\n');

    assert.deepEqual(readRequirements(spec), [
      'FR-M1-01',
      'FR-M1-99',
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

  it('T06-02c: duplicate — lặp đặc tả, hai tệp, sai nhóm, và khóa JSON lặp mọi cấp kể cả một dòng', () => {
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
          'FR-M2-01': { status: 'later', phase: 'GĐ3' },
        },
        m2: {},
      },
      casesOf,
    });
    assert.deepEqual(ruleIds(wrongGroup), [{ rule: 'duplicate', id: 'FR-M2-01' }]);

    // Khóa lặp ở cấp 1, trường yêu cầu, trường điều kiện và mục {file, title}.
    const multiLevelDup = `{
      "FR-M1-01": { "status": "later", "phase": "GĐ3" },
      "FR-M1-01": { "status": "later", "phase": "GĐ3" },
      "FR-M1-05": {
        "status": "due",
        "status": "due",
        "conditions": [
          {
            "id": "FR-M1-05.a",
            "text": "\\"FR-M1-01\\": chữ trong chuỗi",
            "tests": [{ "file": "a.test.ts", "file": "b.test.ts", "title": "t1" }]
          },
          { "id": "FR-M1-05.b", "text": "Hai", "gap": "#12" },
          {
            "id": "FR-M1-05.c",
            "text": "Ba",
            "tests": [{ "file": "bad.test.ts", "title": "missing" }],
            "tests": [{ "file": "a.test.ts", "title": "passes" }]
          }
        ]
      }
    }`;
    assert.deepEqual(findDuplicateJsonKeys(multiLevelDup), [
      'FR-M1-01',
      'FR-M1-05.status',
      'FR-M1-05.conditions[0].tests[0].file',
      'FR-M1-05.conditions[2].tests',
    ]);

    // JSON một dòng có khóa lặp và JSON một dòng hợp lệ có cùng tên khóa ở hai đối tượng khác nhau.
    const singleLineDup =
      '{"FR-M1-01":{"status":"due","conditions":[{"id":"FR-M1-01.a","text":"ok","tests":[{"file":"a.test.ts","title":"x","title":"y"}]}]}}';
    assert.deepEqual(findDuplicateJsonKeys(singleLineDup), [
      'FR-M1-01.conditions[0].tests[0].title',
    ]);

    const singleLineOk =
      '{"FR-M1-01":{"status":"due","conditions":[{"id":"FR-M1-01.a","text":"một","tests":[{"file":"a.test.ts","title":"x"},{"file":"b.test.ts","title":"y"}]},{"id":"FR-M1-01.b","text":"hai","gap":"#12"}]}}';
    assert.deepEqual(findDuplicateJsonKeys(singleLineOk), []);

    // checkTraceability gán đúng mã điều kiện và giữ đường dẫn đầy đủ cho khóa lặp lồng nhau.
    const dupNested = checkTraceability({
      requirements: ['FR-M1-05'],
      groups: {
        m1: {
          'FR-M1-05': {
            status: 'due',
            conditions: [
              { id: 'FR-M1-05.a', text: 'Một', gap: '#11' },
              { id: 'FR-M1-05.b', text: 'Hai', gap: '#12' },
              {
                id: 'FR-M1-05.c',
                text: 'Ba',
                tests: [{ file: 'a.test.ts', title: 'passes' }],
              },
            ],
          },
        },
      },
      casesOf,
      duplicateKeys: [{ group: 'm1', path: 'FR-M1-05.conditions[2].tests' }],
    });
    assert.deepEqual(ruleIds(dupNested), [{ rule: 'duplicate', id: 'FR-M1-05.c' }]);
    assert.match(dupNested[0].message, /FR-M1-05\.conditions\[2\]\.tests/);

    const green = checkTraceability({
      requirements: ['FR-M1-01', 'FR-M2-01'],
      groups: {
        m1: { 'FR-M1-01': validDue('FR-M1-01', 'a.test.ts', 'passes') },
        m2: { 'FR-M2-01': { status: 'later', phase: 'GĐ3' } },
      },
      casesOf,
    });
    assert.deepEqual(green, []);
  });

  it('T06-02d: shape — từng vế cấu trúc có một đầu vào sai độc lập, so đúng tập {rule, id} và summarize', () => {
    const casesOf = () => [{ title: 'passes', line: 1, state: 'run' }];
    const baseReqs = ['FR-M1-01', 'FR-M2-01', 'FR-M6-01'];
    const makeBaseGroups = () => ({
      m1: {
        'FR-M1-01': {
          status: 'due',
          conditions: [
            {
              id: 'FR-M1-01.ok',
              text: 'Có ca kiểm',
              tests: [{ file: 'a.test.ts', title: 'passes' }],
            },
          ],
        },
      },
      m2: { 'FR-M2-01': { status: 'later', phase: 'GĐ3' } },
      m6: { 'FR-M6-01': { status: 'later', phase: 'GĐ3' } },
    });

    // Bản gốc hợp lệ phải xanh tuyệt đối.
    assert.deepEqual(
      checkTraceability({ requirements: baseReqs, groups: makeBaseGroups(), casesOf }),
      [],
    );

    /** @type {[string, (g: ReturnType<typeof makeBaseGroups>) => void, { rule: string, id: string }[], RegExp?][]} */
    const cases = [
      [
        'nhóm không phải đối tượng',
        (g) => {
          g.m2 = [];
        },
        [
          { rule: 'missing', id: 'FR-M2-01' },
          { rule: 'shape', id: 'm2' },
        ],
      ],
      [
        'mục yêu cầu không phải đối tượng',
        (g) => {
          g.m1['FR-M1-01'] = null;
        },
        [{ rule: 'shape', id: 'FR-M1-01' }],
      ],
      [
        'status sai giá trị',
        (g) => {
          g.m6['FR-M6-01'].status = 'done';
        },
        [{ rule: 'shape', id: 'FR-M6-01' }],
        /status của FR-M6-01 phải là/,
      ],
      [
        'trường lạ ở yêu cầu due',
        (g) => {
          g.m1['FR-M1-01'].extra = true;
        },
        [{ rule: 'shape', id: 'FR-M1-01' }],
      ],
      [
        'trường pr thừa ở yêu cầu later',
        (g) => {
          g.m2['FR-M2-01'].pr = '06b';
        },
        [{ rule: 'shape', id: 'FR-M2-01' }],
      ],
      [
        'status pending kèm pr bị từ chối',
        (g) => {
          g.m2['FR-M2-01'] = { status: 'pending', pr: '06b' };
        },
        [{ rule: 'shape', id: 'FR-M2-01' }],
        /status của FR-M2-01 phải là "due" hoặc "later"/,
      ],
      [
        'status pending không pr bị từ chối',
        (g) => {
          g.m2['FR-M2-01'] = { status: 'pending' };
        },
        [{ rule: 'shape', id: 'FR-M2-01' }],
        /status của FR-M2-01 phải là "due" hoặc "later"/,
      ],
      [
        'later sai phase',
        (g) => {
          g.m6['FR-M6-01'].phase = 'GĐ2';
        },
        [{ rule: 'shape', id: 'FR-M6-01' }],
      ],
      [
        'later thiếu phase',
        (g) => {
          delete g.m6['FR-M6-01'].phase;
        },
        [{ rule: 'shape', id: 'FR-M6-01' }],
      ],
      [
        'due có conditions rỗng',
        (g) => {
          g.m1['FR-M1-01'].conditions = [];
        },
        [{ rule: 'shape', id: 'FR-M1-01' }],
      ],
      [
        'due thiếu conditions',
        (g) => {
          delete g.m1['FR-M1-01'].conditions;
        },
        [{ rule: 'shape', id: 'FR-M1-01' }],
      ],
      [
        'phần tử conditions không phải đối tượng',
        (g) => {
          g.m1['FR-M1-01'].conditions = ['bad'];
        },
        [{ rule: 'shape', id: 'FR-M1-01' }],
      ],
      [
        'mã điều kiện sai tiền tố',
        (g) => {
          g.m1['FR-M1-01'].conditions[0].id = 'FR-M1-99.wrong';
        },
        [{ rule: 'shape', id: 'FR-M1-01' }],
      ],
      [
        'mã điều kiện thiếu phần đuôi sau dấu chấm',
        (g) => {
          g.m1['FR-M1-01'].conditions[0].id = 'FR-M1-01.';
        },
        [{ rule: 'shape', id: 'FR-M1-01' }],
      ],
      [
        'mã điều kiện lặp',
        (g) => {
          g.m1['FR-M1-01'].conditions.push({ id: 'FR-M1-01.ok', text: 'Trùng', gap: '#12' });
        },
        [{ rule: 'shape', id: 'FR-M1-01.ok' }],
      ],
      [
        'trường lạ trong điều kiện',
        (g) => {
          g.m1['FR-M1-01'].conditions[0].note = 'thừa';
        },
        [{ rule: 'shape', id: 'FR-M1-01.ok' }],
      ],
      [
        'text rỗng trong điều kiện',
        (g) => {
          g.m1['FR-M1-01'].conditions[0].text = '   ';
        },
        [{ rule: 'shape', id: 'FR-M1-01.ok' }],
      ],
      [
        'text không phải chuỗi',
        (g) => {
          g.m1['FR-M1-01'].conditions[0].text = 123;
        },
        [{ rule: 'shape', id: 'FR-M1-01.ok' }],
      ],
      [
        'điều kiện thiếu cả tests, gap và later',
        (g) => {
          delete g.m1['FR-M1-01'].conditions[0].tests;
        },
        [{ rule: 'shape', id: 'FR-M1-01.ok' }],
      ],
      [
        'điều kiện có hai trường tests và gap',
        (g) => {
          g.m1['FR-M1-01'].conditions[0].gap = '#12';
        },
        [{ rule: 'shape', id: 'FR-M1-01.ok' }],
      ],
      [
        'gap là #0 bị từ chối',
        (g) => {
          delete g.m1['FR-M1-01'].conditions[0].tests;
          g.m1['FR-M1-01'].conditions[0].gap = '#0';
        },
        [{ rule: 'shape', id: 'FR-M1-01.ok' }],
      ],
      [
        'gap thiếu dấu #',
        (g) => {
          delete g.m1['FR-M1-01'].conditions[0].tests;
          g.m1['FR-M1-01'].conditions[0].gap = '134';
        },
        [{ rule: 'shape', id: 'FR-M1-01.ok' }],
      ],
      [
        'later trong điều kiện sai giai đoạn',
        (g) => {
          delete g.m1['FR-M1-01'].conditions[0].tests;
          g.m1['FR-M1-01'].conditions[0].later = 'GĐ2';
        },
        [{ rule: 'shape', id: 'FR-M1-01.ok' }],
      ],
      [
        'tests là mảng rỗng',
        (g) => {
          g.m1['FR-M1-01'].conditions[0].tests = [];
        },
        [{ rule: 'shape', id: 'FR-M1-01.ok' }],
      ],
      [
        'tests không phải mảng',
        (g) => {
          g.m1['FR-M1-01'].conditions[0].tests = 'a.test.ts';
        },
        [{ rule: 'shape', id: 'FR-M1-01.ok' }],
      ],
      [
        'mục tests không phải đối tượng',
        (g) => {
          g.m1['FR-M1-01'].conditions[0].tests = [null];
        },
        [{ rule: 'shape', id: 'FR-M1-01.ok' }],
      ],
      [
        'mục tests có trường lạ',
        (g) => {
          g.m1['FR-M1-01'].conditions[0].tests[0].line = 1;
        },
        [{ rule: 'shape', id: 'FR-M1-01.ok' }],
      ],
      [
        'mục tests có file rỗng',
        (g) => {
          g.m1['FR-M1-01'].conditions[0].tests[0].file = '';
        },
        [{ rule: 'shape', id: 'FR-M1-01.ok' }],
      ],
      [
        'mục tests có file không phải chuỗi (mảng)',
        (g) => {
          g.m1['FR-M1-01'].conditions[0].tests[0].file = ['a.test.ts'];
        },
        [{ rule: 'shape', id: 'FR-M1-01.ok' }],
      ],
      [
        'mục tests có file chứa dấu gạch ngược',
        (g) => {
          g.m1['FR-M1-01'].conditions[0].tests[0].file = 'apps\\a.test.ts';
        },
        [{ rule: 'shape', id: 'FR-M1-01.ok' }],
      ],
      [
        'mục tests có file bắt đầu bằng /',
        (g) => {
          g.m1['FR-M1-01'].conditions[0].tests[0].file = '/apps/a.test.ts';
        },
        [{ rule: 'shape', id: 'FR-M1-01.ok' }],
      ],
      [
        'mục tests có file bắt đầu bằng ./',
        (g) => {
          g.m1['FR-M1-01'].conditions[0].tests[0].file = './apps/a.test.ts';
        },
        [{ rule: 'shape', id: 'FR-M1-01.ok' }],
      ],
      [
        'mục tests có title rỗng',
        (g) => {
          g.m1['FR-M1-01'].conditions[0].tests[0].title = '';
        },
        [{ rule: 'shape', id: 'FR-M1-01.ok' }],
      ],
      [
        'mục tests có title không phải chuỗi',
        (g) => {
          g.m1['FR-M1-01'].conditions[0].tests[0].title = 42;
        },
        [{ rule: 'shape', id: 'FR-M1-01.ok' }],
      ],
    ];

    for (const [label, mutate, expected, messageRe] of cases) {
      const groups = makeBaseGroups();
      mutate(groups);
      const raw = checkTraceability({ requirements: baseReqs, groups, casesOf });
      assert.deepEqual(ruleIds(raw), expected, `Sai kết quả cho ca: ${label}`);
      if (messageRe) {
        assert.match(raw[0]?.message ?? '', messageRe, `Sai câu báo cho ca: ${label}`);
      }
    }

    const groupsForSummary = {
      app: { 'FR-APP-01': { status: 'later', phase: 'GĐ3' } },
      m10: { 'FR-M10-01': { status: 'later', phase: 'GĐ6' } },
      m2: { 'FR-M2-01': { status: 'later', phase: 'GĐ3' } },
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
    assert.deepEqual(
      checkTraceability({
        requirements: ['FR-M1-01', 'FR-M2-01', 'FR-M10-01', 'FR-APP-01'],
        groups: groupsForSummary,
        casesOf,
      }),
      [],
    );
    assert.deepEqual(summarize(groupsForSummary), [
      { group: 'm1', met: 1, gap: 1, later: 1 },
      { group: 'm2', met: 0, gap: 0, later: 1 },
      { group: 'm10', met: 0, gap: 0, later: 1 },
      { group: 'app', met: 0, gap: 0, later: 1 },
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

  it('T06-02h: test-condition — đỏ với điều kiện lạ hoặc mâu thuẫn (p và !p), xanh với 3 điều kiện chuẩn', () => {
    const badCases = [
      { title: 'c1', line: 1, state: 'conditional', condition: "process.env['CI']" },
      {
        title: 'c2',
        line: 2,
        state: 'conditional',
        condition: "process.platform==='win32'||process.getuid?.()===0",
      },
      { title: 'c3', line: 3, state: 'conditional', condition: 'HAS_POSTGRES&&CUSTOM_FLAG' },
      { title: 'c4', line: 4, state: 'conditional', condition: 'HAS_POSTGRES||!HAS_POSTGRES' },
      { title: 'c5', line: 5, state: 'conditional', condition: 'HAS_POSTGRES&&!HAS_POSTGRES' },
      {
        title: 'c6',
        line: 6,
        state: 'conditional',
        condition: "process.platform==='win32'||process.platform!=='win32'",
      },
      { title: 'c7', line: 7, state: 'conditional', condition: '!(HAS_POSTGRES&&!HAS_POSTGRES)' },
      {
        title: 'c8',
        line: 8,
        state: 'conditional',
        condition: "HAS_POSTGRES&&!process.env['TEST_DATABASE_URL']",
      },
    ];
    const red = checkTraceability({
      requirements: ['FR-M1-01'],
      groups: {
        m1: {
          'FR-M1-01': {
            status: 'due',
            conditions: badCases.map((c) => ({
              id: `FR-M1-01.${c.title}`,
              text: 'Không hợp lệ',
              tests: [{ file: 'a.test.ts', title: c.title }],
            })),
          },
        },
      },
      casesOf: () => badCases,
    });
    assert.deepEqual(
      ruleIds(red),
      badCases.map((c) => ({ rule: 'test-condition', id: `FR-M1-01.${c.title}` })),
    );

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
  it('T06-03a: nháy đơn, nháy kép, chuỗi mẫu (gồm mẫu lồng nhau trong ${...}) và tệp .tsx', () => {
    const src = [
      "it('single $name %s', () => {});",
      'test("double quotes", async () => {});',
      'it(`template ${role} $id %s`, () => {});',
      'it(`outer ${`inner ${x}`} end`, () => {});',
    ].join('\n');
    assert.deepEqual(readCases(src), [
      { title: 'single $name %s', line: 1, state: 'run' },
      { title: 'double quotes', line: 2, state: 'run' },
      { title: 'template ${role} $id %s', line: 3, state: 'run' },
      { title: 'outer ${`inner ${x}`} end', line: 4, state: 'run' },
    ]);

    const tsxSrc = [
      'describe("JSX", () => {',
      '  it("renders component", () => {',
      '    const el = <div data-ok="1">ok</div>;',
      '    return el;',
      '  });',
      '});',
    ].join('\n');
    assert.deepEqual(readCases(tsxSrc, 'comp.test.tsx'), [
      { title: 'renders component', line: 2, state: 'run' },
    ]);
  });

  it('T06-03b: it.each, it.each<T>, it.each`...`, it.for, it.concurrent', () => {
    const src = [
      "it.each(['a', 'b'])('case %s', () => {});",
      "it.each<{ name: string; fn: (x: number) => boolean }>([{ name: 'a', fn: () => true }])('generic $name', () => {});",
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

describe('T06-04 readCases — trạng thái off, only, conditional, mảng rỗng, runtime skip', () => {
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
      "describe.skip('S1', () => {",
      "  describe('S2', () => {",
      "    it('nested skip', () => {});",
      '  });',
      '});',
      "test.describe.fixme('PW1', () => {",
      "  test.describe('PW2', () => {",
      "    test('nested fixme', () => {});",
      '  });',
      '});',
      "describe.todo('T1', () => {",
      "  describe('T2', () => {",
      "    it('nested todo', () => {});",
      '  });',
      '});',
      "describe.fails('F1', () => {",
      "  describe('F2', () => {",
      "    it('nested fails', () => {});",
      '  });',
      '});',
    ].join('\n');
    assert.deepEqual(readCases(src), [
      { title: 'nested skip', line: 3, state: 'off' },
      { title: 'nested fixme', line: 8, state: 'off' },
      { title: 'nested todo', line: 13, state: 'off' },
      { title: 'nested fails', line: 18, state: 'off' },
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
        condition: "(!(!HAS_POSTGRES))&&(process.platform!=='win32')",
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

  it('T06-04h: điều kiện chạy tính theo nghĩa của skipIf, runIf, if và test.skip trong thân ca', () => {
    const src = [
      "describe.skipIf(!HAS_POSTGRES)('a', () => {",
      "  it.runIf(HAS_POSTGRES)('ok same', () => {});",
      "  it.skipIf(HAS_POSTGRES)('never nested', () => {});",
      '});',
      "describe.skipIf(HAS_POSTGRES)('b', () => {",
      "  it.runIf(process.env['TEST_DATABASE_URL'])('never env', () => {});",
      '});',
      'if (HAS_POSTGRES) {',
      "  it.skipIf(HAS_POSTGRES)('never in if', () => {});",
      '} else {',
      "  it.skipIf(HAS_POSTGRES)('ok in else', () => {});",
      '}',
      "it.runIf(HAS_POSTGRES)('never body', () => {",
      "  if (HAS_POSTGRES || process.platform === 'win32') test.skip(true);",
      '});',
      "it.runIf(HAS_POSTGRES)('ok body', () => {",
      "  if (process.platform === 'win32') test.skip(HAS_POSTGRES);",
      '});',
    ].join('\n');
    const cases = readCases(src);
    const errors = checkTraceability({
      requirements: ['FR-M1-01'],
      groups: {
        m1: {
          'FR-M1-01': {
            status: 'due',
            conditions: cases.map(({ title, line }) => ({
              id: `FR-M1-01.l${line}`,
              text: title,
              tests: [{ file: 'a.test.ts', title }],
            })),
          },
        },
      },
      casesOf: () => cases,
    });
    assert.deepEqual(
      cases.map(({ title, line }) => [title, line]),
      [
        ['ok same', 2],
        ['never nested', 3],
        ['never env', 6],
        ['never in if', 9],
        ['ok in else', 11],
        ['never body', 13],
        ['ok body', 16],
      ],
    );
    assert.deepEqual(
      ruleIds(errors),
      [3, 6, 9, 13].map((line) => ({ rule: 'test-condition', id: `FR-M1-01.l${line}` })),
    );
  });

  it('T06-04f: .each([]) và .for([]) mảng rỗng viết thẳng -> off, đứng cạnh ca thường run', () => {
    const src = [
      "it('normal run', () => {});",
      "it.each([])('empty each', () => {});",
      "it.for([] as const)('empty for', () => {});",
      "describe.each([])('empty suite', () => { it('inside empty suite', () => {}); });",
    ].join('\n');
    const parsed = readCases(src);
    assert.deepEqual(parsed, [
      { title: 'normal run', line: 1, state: 'run' },
      { title: 'empty each', line: 2, state: 'off' },
      { title: 'empty for', line: 3, state: 'off' },
      { title: 'inside empty suite', line: 4, state: 'off' },
    ]);

    const errors = checkTraceability({
      requirements: ['FR-M1-01'],
      groups: {
        m1: {
          'FR-M1-01': {
            status: 'due',
            conditions: [
              { id: 'FR-M1-01.ok', text: 'Chạy thật', tests: [{ file: 'a.test.ts', title: 'normal run' }] },
              { id: 'FR-M1-01.e1', text: 'Mảng rỗng each', tests: [{ file: 'a.test.ts', title: 'empty each' }] },
              { id: 'FR-M1-01.e2', text: 'Mảng rỗng for', tests: [{ file: 'a.test.ts', title: 'empty for' }] },
              { id: 'FR-M1-01.e3', text: 'Describe rỗng', tests: [{ file: 'a.test.ts', title: 'inside empty suite' }] },
            ],
          },
        },
      },
      casesOf: () => parsed,
    });
    assert.deepEqual(ruleIds(errors), [
      { rule: 'test-off', id: 'FR-M1-01.e1' },
      { rule: 'test-off', id: 'FR-M1-01.e2' },
      { rule: 'test-off', id: 'FR-M1-01.e3' },
    ]);
  });

  it('T06-04g: test.skip/fixme/fail trong thân ca -> off khi rỗng/true, conditional khi có điều kiện', () => {
    const src = [
      "test('normal body', () => { expect(1).toBe(1); });",
      "test('body skip empty', () => { test.skip(); });",
      "test('body skip true', () => { test.skip(true, 'broken'); });",
      "test('body fixme', () => { test.fixme(); });",
      "test('body fail', () => { test.fail(); });",
      "test('body skip allowed cond', () => { test.skip(process.platform === 'win32', 'unix'); });",
      "test('body skip unknown cond', () => { test.skip(customFlag, 'custom'); });",
    ].join('\n');
    const parsed = readCases(src);
    assert.deepEqual(parsed, [
      { title: 'normal body', line: 1, state: 'run' },
      { title: 'body skip empty', line: 2, state: 'off' },
      { title: 'body skip true', line: 3, state: 'off' },
      { title: 'body fixme', line: 4, state: 'off' },
      { title: 'body fail', line: 5, state: 'off' },
      {
        title: 'body skip allowed cond',
        line: 6,
        state: 'conditional',
        condition: "!(process.platform==='win32')",
      },
      {
        title: 'body skip unknown cond',
        line: 7,
        state: 'conditional',
        condition: '!(customFlag)',
      },
    ]);

    const errors = checkTraceability({
      requirements: ['FR-M1-01'],
      groups: {
        m1: {
          'FR-M1-01': {
            status: 'due',
            conditions: [
              { id: 'FR-M1-01.ok1', text: 'Thường', tests: [{ file: 'a.spec.ts', title: 'normal body' }] },
              { id: 'FR-M1-01.ok2', text: 'Win32', tests: [{ file: 'a.spec.ts', title: 'body skip allowed cond' }] },
              { id: 'FR-M1-01.off1', text: 'Skip rỗng', tests: [{ file: 'a.spec.ts', title: 'body skip empty' }] },
              { id: 'FR-M1-01.off2', text: 'Skip true', tests: [{ file: 'a.spec.ts', title: 'body skip true' }] },
              { id: 'FR-M1-01.off3', text: 'Fixme', tests: [{ file: 'a.spec.ts', title: 'body fixme' }] },
              { id: 'FR-M1-01.off4', text: 'Fail', tests: [{ file: 'a.spec.ts', title: 'body fail' }] },
              { id: 'FR-M1-01.cond', text: 'Điều kiện lạ', tests: [{ file: 'a.spec.ts', title: 'body skip unknown cond' }] },
            ],
          },
        },
      },
      casesOf: () => parsed,
    });
    assert.deepEqual(ruleIds(errors), [
      { rule: 'test-off', id: 'FR-M1-01.off1' },
      { rule: 'test-off', id: 'FR-M1-01.off2' },
      { rule: 'test-off', id: 'FR-M1-01.off3' },
      { rule: 'test-off', id: 'FR-M1-01.off4' },
      { rule: 'test-condition', id: 'FR-M1-01.cond' },
    ]);
  });
});

describe('T06-05 readCases — chỉ nhận ca được đăng ký, bỏ chú thích, chuỗi và hàm không gọi', () => {
  it('T06-05a: không nhận ca nằm trong chú thích dòng, chú thích khối hoặc chuỗi', () => {
    const src = [
      "// it('commented line', () => {});",
      "/* test('commented block', () => {}); */",
      "const sample = \"it('inside string', () => {})\";",
      "const tpl = `test('inside template', () => {})`;",
      "it('only real case', () => {});",
    ].join('\n');
    assert.deepEqual(readCases(src), [{ title: 'only real case', line: 5, state: 'run' }]);
  });

  it('T06-05b: nhận ca trong cấp tệp/describe/for/if/forEach, bỏ ca trong hàm phụ không đăng ký', () => {
    const src = [
      "it('top level', () => {});",
      'if (true) {',
      "  for (const x of ['a']) {",
      "    it('in if-for', () => {});",
      '  }',
      "} else { it('in dead else', () => {}); }",
      "['x'].forEach(() => {",
      "  it('in forEach', () => {});",
      '});',
      'function deadHelper() {',
      "  it('inside dead function', () => {});",
      '}',
      'const arrowHelper = () => {',
      "  test('inside dead arrow', () => {});",
      '};',
      "someWrapper(() => { it('inside arbitrary call', () => {}); });",
      "it('outer test', () => { it('nested inside test', () => {}); });",
    ].join('\n');

    const parsed = readCases(src);
    assert.deepEqual(parsed, [
      { title: 'top level', line: 1, state: 'run' },
      { title: 'in if-for', line: 4, state: 'run' },
      { title: 'in dead else', line: 6, state: 'off' },
      { title: 'in forEach', line: 8, state: 'run' },
      { title: 'outer test', line: 17, state: 'run' },
    ]);

    const errors = checkTraceability({
      requirements: ['FR-M1-01'],
      groups: {
        m1: {
          'FR-M1-01': {
            status: 'due',
            conditions: [
              { id: 'FR-M1-01.ok', text: 'Được đăng ký', tests: [{ file: 'a.test.ts', title: 'in forEach' }] },
              { id: 'FR-M1-01.dead1', text: 'Trong hàm phụ', tests: [{ file: 'a.test.ts', title: 'inside dead function' }] },
              { id: 'FR-M1-01.dead2', text: 'Trong arrow', tests: [{ file: 'a.test.ts', title: 'inside dead arrow' }] },
              { id: 'FR-M1-01.dead3', text: 'Trong lời gọi lạ', tests: [{ file: 'a.test.ts', title: 'inside arbitrary call' }] },
              { id: 'FR-M1-01.dead4', text: 'Lồng trong it', tests: [{ file: 'a.test.ts', title: 'nested inside test' }] },
            ],
          },
        },
      },
      casesOf: () => parsed,
    });
    assert.deepEqual(ruleIds(errors), [
      { rule: 'test-missing', id: 'FR-M1-01.dead1' },
      { rule: 'test-missing', id: 'FR-M1-01.dead2' },
      { rule: 'test-missing', id: 'FR-M1-01.dead3' },
      { rule: 'test-missing', id: 'FR-M1-01.dead4' },
    ]);
  });
});

describe('T06-07 readCasesOf — chỉ đọc tệp thường', () => {
  it('T06-07: không phải tệp thường thì không đọc; tệp thường thì đọc đúng một lần', () => {
    for (const isRegular of [false, true]) {
      const reads = [];
      const cases = readCasesOf('/repo', 'a.test.ts', {
        realpathSync: { native: (p) => p },
        statSync: () => ({ isFile: () => isRegular }),
        readFileSync: (p) => {
          reads.push(path.basename(p));
          return "it('x', () => {});";
        },
      });
      assert.deepEqual(
        { cases, reads },
        isRegular
          ? { cases: [{ title: 'x', line: 1, state: 'run' }], reads: ['a.test.ts'] }
          : { cases: null, reads: [] },
      );
    }
  });
});

describe('T06-06 CLI check-traceability — danh mục tệp kiểm thử và lỗi I/O', () => {
  it('T06-06-cli: từ chối thư mục, tệp .ts thường có it(...), tệp thiếu bằng test-missing; --spec sai thoát 1 (thường) và thoát 0 (--report)', () => {
    const parentDir = mkdtempSync(path.join(os.tmpdir(), 'vpm-trace-cli-'));
    try {
      const workDir = path.join(parentDir, 'repo');
      mkdirSync(workDir);
      writeFileSync(path.join(parentDir, 'escape.test.ts'), "it('escaped', () => {});\n");

      const specFile = path.join(workDir, 'spec.md');
      writeFileSync(specFile, '| FR-M1-01 | Kiểm CLI | P1 |\n');

      // Dựng tệp thật trong thư mục làm việc tạm: 1 tệp kiểm thử thật, 1 tệp .ts thường có it(...), 1 thư mục tên .test.ts.
      writeFileSync(path.join(workDir, 'real.test.ts'), "it('real test', () => {});\n");
      writeFileSync(path.join(workDir, 'plain.ts'), "it('looks like test', () => {});\n");
      mkdirSync(path.join(workDir, 'dir.test.ts'));
      mkdirSync(path.join(workDir, 'some-dir'));
      // Bốn nguồn tối thiểu hợp lệ cho hai luật error-code và queue.
      mkdirSync(path.join(workDir, 'packages', 'shared', 'src'), { recursive: true });
      writeFileSync(
        path.join(workDir, 'packages', 'shared', 'src', 'api.ts'),
        "export const SAMPLE_ERROR_CODES = ['SAMPLE_ERR'] as const;\n",
      );
      mkdirSync(path.join(workDir, 'apps', 'api', 'test'), { recursive: true });
      writeFileSync(
        path.join(workDir, 'apps', 'api', 'test', 'sample.test.ts'),
        "it('covers sample err', () => { expect('SAMPLE_ERR').toBeTruthy(); });\n",
      );
      mkdirSync(path.join(workDir, 'apps', 'api', 'src', 'jobs'), { recursive: true });
      writeFileSync(
        path.join(workDir, 'apps', 'api', 'src', 'jobs', 'job-queue.ts'),
        "export const QUEUES = { SAMPLE: 'sample.queue' } as const;\n",
      );
      mkdirSync(path.join(workDir, 'scripts'), { recursive: true });
      writeFileSync(
        path.join(workDir, 'scripts', 'traceability-exempt.json'),
        JSON.stringify(
          {
            errorCodes: {},
            queueCases: {
              'sample.queue': { file: 'real.test.ts', title: 'real test' },
            },
          },
          null,
          2,
        ),
      );
      // Liên kết trong kho: ra ngoài kho, vào thư mục bị bỏ qua, và tới thư mục hợp lệ.
      mkdirSync(path.join(workDir, 'node_modules'));
      writeFileSync(path.join(workDir, 'node_modules', 'pkg.test.ts'), "it('in pkg', () => {});\n");
      mkdirSync(path.join(workDir, 'inside'));
      writeFileSync(path.join(workDir, 'inside', 'in.test.ts'), "it('linked ok', () => {});\n");
      symlinkSync(parentDir, path.join(workDir, 'link-out'), 'junction');
      symlinkSync(path.join(workDir, 'node_modules'), path.join(workDir, 'link-pkg'), 'junction');
      symlinkSync(path.join(workDir, 'inside'), path.join(workDir, 'link-in'), 'junction');
      symlinkSync(path.join(workDir, 'inside'), path.join(workDir, 'node_modules', 'ws'), 'junction');

      const dataDir = path.join(workDir, 'traceability');
      mkdirSync(dataDir);
      writeFileSync(
        path.join(dataDir, 'm1.json'),
        JSON.stringify(
          {
            'FR-M1-01': {
              status: 'due',
              conditions: [
                {
                  id: 'FR-M1-01.ok',
                  text: 'Ca thật',
                  tests: [{ file: 'real.test.ts', title: 'real test' }],
                },
                {
                  id: 'FR-M1-01.dir',
                  text: 'Trỏ thư mục thường',
                  tests: [{ file: 'some-dir', title: 'anything' }],
                },
                {
                  id: 'FR-M1-01.dir-named-test',
                  text: 'Trỏ thư mục mang đuôi .test.ts',
                  tests: [{ file: 'dir.test.ts', title: 'anything' }],
                },
                {
                  id: 'FR-M1-01.nontest',
                  text: 'Trỏ tệp .ts thường có it(...)',
                  tests: [{ file: 'plain.ts', title: 'looks like test' }],
                },
                {
                  id: 'FR-M1-01.outside',
                  text: 'Trỏ tệp kiểm thử ngoài kho',
                  tests: [{ file: '../escape.test.ts', title: 'escaped' }],
                },
                {
                  id: 'FR-M1-01.link-out',
                  text: 'Qua liên kết ra ngoài kho',
                  tests: [{ file: 'link-out/escape.test.ts', title: 'escaped' }],
                },
                {
                  id: 'FR-M1-01.link-pkg',
                  text: 'Qua liên kết vào thư mục bị bỏ qua',
                  tests: [{ file: 'link-pkg/pkg.test.ts', title: 'in pkg' }],
                },
                {
                  id: 'FR-M1-01.pkg-link',
                  text: 'Khai qua thư mục bị bỏ qua, đích là tệp hợp lệ',
                  tests: [{ file: 'node_modules/ws/in.test.ts', title: 'linked ok' }],
                },
                {
                  id: 'FR-M1-01.link-in',
                  text: 'Qua liên kết tới tệp hợp lệ',
                  tests: [{ file: 'link-in/in.test.ts', title: 'linked ok' }],
                },
                {
                  id: 'FR-M1-01.missing',
                  text: 'Trỏ tệp không tồn tại',
                  tests: [{ file: 'missing.test.ts', title: 'anything' }],
                },
              ],
            },
          },
          null,
          2,
        ),
      );

      const res = runCli(['--spec', specFile, '--dir', dataDir], workDir);
      assert.equal(res.status, 1);
      const lines = res.stderr
        .trim()
        .split(/\r?\n/)
        .map((line) => line.split(' ').slice(0, 2).join(' '));
      assert.deepEqual(lines, [
        'FR-M1-01.dir test-missing',
        'FR-M1-01.dir-named-test test-missing',
        'FR-M1-01.nontest test-missing',
        'FR-M1-01.outside test-missing',
        'FR-M1-01.link-out test-missing',
        'FR-M1-01.link-pkg test-missing',
        'FR-M1-01.pkg-link test-missing',
        'FR-M1-01.missing test-missing',
      ]);

      // Khóa lặp lồng nhau trong tệp JSON thật được CLI bắt và báo đường dẫn.
      const dupDir = path.join(workDir, 'dup-dir');
      mkdirSync(dupDir);
      writeFileSync(
        path.join(dupDir, 'm1.json'),
        '{"FR-M1-01":{"status":"due","conditions":[{"id":"FR-M1-01.a","text":"ok","tests":[{"file":"missing.test.ts","title":"x"}],"tests":[{"file":"real.test.ts","title":"real test"}]}]}}',
      );
      const dupRes = runCli(['--spec', specFile, '--dir', dupDir], workDir);
      assert.equal(dupRes.status, 1);
      assert.match(dupRes.stderr, /^FR-M1-01\.a duplicate .*FR-M1-01\.conditions\[0\]\.tests/m);

      // --spec sai: chế độ thường thoát 1, --report in câu báo và thoát 0.
      const badSpec = path.join(workDir, 'missing-spec.md');
      const normalBad = runCli(['--spec', badSpec, '--dir', dataDir], workDir);
      assert.equal(normalBad.status, 1);
      assert.match(normalBad.stderr, /^spec input /m);

      const reportBad = runCli(['--report', '--spec', badSpec, '--dir', dataDir], workDir);
      assert.equal(reportBad.status, 0);
      assert.match(reportBad.stderr, /^spec input /m);
      assert.match(reportBad.stdout, /Nhóm\s+\| Đạt/);
    } finally {
      rmSync(parentDir, { recursive: true, force: true });
    }
  });
});

describe('T06c-11..13 hàm đọc nguồn (readErrorCodes, readQueues, readTestCodes)', () => {
  it('readErrorCodes: đọc mọi export const *_CODES, bóc as const/satisfies/ngoặc, nhận chuỗi tĩnh và bỏ phần không thuộc', () => {
    const src = [
      'export type Ignored = string;',
      "const PRIVATE_CODES = ['NO_EXPORT'] as const;",
      "export let MUTABLE_CODES = ['NOT_CONST'] as const;",
      "export const EXCEL_IMPORT_MODES = ['VALID_ONLY'] as const;",
      "export const FIRST_CODES = ['ERR_ONE', `ERR_TPL`] as const;",
      "export const SECOND_CODES = (['ERR_PAREN', ('ERR_INNER' as const)]) satisfies readonly string[];",
      "export const THIRD_WARNING_CODES = <const>['WARN_ONE'];",
    ].join('\n');

    assert.deepEqual(readErrorCodes(src), [
      { name: 'FIRST_CODES', codes: ['ERR_ONE', 'ERR_TPL'] },
      { name: 'SECOND_CODES', codes: ['ERR_PAREN', 'ERR_INNER'] },
      { name: 'THIRD_WARNING_CODES', codes: ['WARN_ONE'] },
    ]);
  });

  it('readErrorCodes: ném lỗi khi phần tử hoặc giá trị không phải mảng chuỗi tĩnh', () => {
    const badInputs = [
      ['spread', "export const A_CODES = [...OTHER_CODES, 'OK'] as const;"],
      ['biến phần tử', "const X = 'A'; export const A_CODES = [X] as const;"],
      ['biểu thức cộng', "export const A_CODES = ['A' + 'B'] as const;"],
      ['chuỗi mẫu có biến', 'export const A_CODES = [`A_${x}`] as const;'],
      ['phần tử trống', "export const A_CODES = ['A', , 'B'] as const;"],
      ['không phải mảng', 'export const A_CODES = OTHER_CODES;'],
      ['thiếu giá trị khởi tạo', 'export declare const A_CODES: readonly string[];'],
    ];

    for (const [label, src] of badInputs) {
      assert.throws(() => readErrorCodes(src), /chuỗi tĩnh/, `Phải ném lỗi cho ca: ${label}`);
    }
  });

  it('readQueues: đọc export const QUEUES, bóc as const/satisfies/ngoặc, nhận khóa và giá trị tĩnh', () => {
    const srcAsConst = [
      "const QUEUES = { IGNORED: 'ignored' } as const;",
      "export let QUEUES = { IGNORED2: 'ignored2' };",
      "export const OTHER = { X: 'other' } as const;",
      "export const QUEUES = { EMAIL_PROCESS: 'email.process', 'EMAIL_TPL': `email.tpl` } as const;",
    ].join('\n');
    assert.deepEqual(readQueues(srcAsConst), [
      { key: 'EMAIL_PROCESS', name: 'email.process' },
      { key: 'EMAIL_TPL', name: 'email.tpl' },
    ]);

    const srcSatisfies =
      "export const QUEUES = ({ A: ('q.a' as const) }) satisfies Record<string, string>;";
    assert.deepEqual(readQueues(srcSatisfies), [{ key: 'A', name: 'q.a' }]);

    const srcTypeAssert = "export const QUEUES = <const>{ B: 'q.b' };";
    assert.deepEqual(readQueues(srcTypeAssert), [{ key: 'B', name: 'q.b' }]);

    assert.deepEqual(readQueues("export const OTHER = { A: 'a' } as const;"), []);
    assert.deepEqual(readQueues('export const QUEUES = {} as const;'), []);
  });

  it('readQueues: ném lỗi khi giá trị, khóa hoặc biểu thức không phải đối tượng chuỗi tĩnh', () => {
    const badInputs = [
      ['giá trị là biến', "const Q = 'a'; export const QUEUES = { A: Q } as const;"],
      ['giá trị biểu thức', "export const QUEUES = { A: 'a' + '.b' } as const;"],
      ['giá trị mẫu có biến', 'export const QUEUES = { A: `q.${x}` } as const;'],
      ['spread', 'export const QUEUES = { ...OTHER } as const;'],
      ['shorthand', 'export const QUEUES = { EMAIL_PROCESS } as const;'],
      ['khóa động', "export const QUEUES = { [KEY]: 'a' } as const;"],
      ['không phải đối tượng', 'export const QUEUES = OTHER;'],
      ['thiếu giá trị khởi tạo', 'export declare const QUEUES: Record<string, string>;'],
    ];

    for (const [label, src] of badInputs) {
      assert.throws(() => readQueues(src), /QUEUES|tĩnh/, `Phải ném lỗi cho ca: ${label}`);
    }
  });

  it('readTestCodes: nhận đủ StringLiteral, NoSubstitutionTemplateLiteral, TemplateHead, bảng each và hàm trợ giúp', () => {
    const src = [
      "function helper() { return 'CODE_HELPER'; }",
      "it('t1', () => {",
      "  expect(a).toBe('CODE_PLAIN');",
      '  expect(b).toBe(`CODE_NOSUB`);',
      "  expect(c).toBe('422 CODE_HTTP');",
      "  expect(d).toBe('422 CODE_HTTP_FIELD field=x');",
      '  expect(e).toBe(`503 CODE_TPL_HEAD reason=${x}`);',
      '});',
      "it.each(['CODE_EACH_ARR'])('title %s', () => {});",
      "it.for(['CODE_FOR_ARR'])('title %s', () => {});",
      "it.each`\n  code\n  ${'CODE_EACH_TAG'}\n`('title $code', () => {});",
    ].join('\n');

    const got = readTestCodes(src, 'sample.test.ts');
    for (const expected of [
      'CODE_HELPER',
      'CODE_PLAIN',
      'CODE_NOSUB',
      'CODE_HTTP',
      'CODE_HTTP_FIELD',
      'CODE_TPL_HEAD',
      'CODE_EACH_ARR',
      'CODE_FOR_ARR',
      'CODE_EACH_TAG',
    ]) {
      assert.equal(got.has(expected), true, `Thiếu mã ${expected}`);
    }
  });

  it('readTestCodes: bỏ qua chú thích, mọi dạng import, tiêu đề mọi hậu tố, ca/describe tắt, nhánh chết và chuỗi không khớp', () => {
    const src = [
      "// expect(a).toBe('CODE_LINE_COMMENT_QUOTED'); CODE_LINE_COMMENT_PLAIN",
      "/* expect(a).toBe('CODE_BLOCK_COMMENT_QUOTED'); CODE_BLOCK_COMMENT_PLAIN */",
      "import x from 'CODE_IMPORT';",
      "import 'CODE_SIDE_EFFECT_IMPORT';",
      "export { y } from 'CODE_REEXPORT';",
      "type T1 = typeof import('CODE_IMPORT_TYPE');",
      "type T2 = import('CODE_IMPORT_TYPE_QUAL').Foo;",
      "import reqMod = require('CODE_REQUIRE_IMPORT');",
      "it('CODE_IT_TITLE', () => {});",
      "test('CODE_TEST_TITLE', () => {});",
      "describe('CODE_DESCRIBE_TITLE', () => { it('ok', () => {}); });",
      "test.describe('CODE_TEST_DESCRIBE_TITLE', () => { test('ok', () => {}); });",
      "it.each([1])('CODE_EACH_TITLE', () => {});",
      'it.each`\n  n\n  ${1}\n`("CODE_EACH_TAG_TITLE", () => {});',
      "it.for([1])('CODE_FOR_TITLE', () => {});",
      "it.skipIf(!HAS_POSTGRES)('CODE_SKIPIF_TITLE', () => {});",
      "it.runIf(HAS_POSTGRES)('CODE_RUNIF_TITLE', () => {});",
      "it.concurrent('CODE_CONCURRENT_TITLE', () => {});",
      "describe.skipIf(!HAS_POSTGRES)('CODE_DESC_SKIPIF_TITLE', () => { it('ok', () => {}); });",
      "it.skip('s1', () => { expect(a).toBe('CODE_IT_SKIP'); });",
      "it.todo('t', () => { expect(a).toBe('CODE_IT_TODO_BODY'); });",
      "it.todo('CODE_IT_TODO_TITLE');",
      "it.fails('s2', () => { expect(a).toBe('CODE_IT_FAILS'); });",
      "test.fixme('s3', () => { expect(a).toBe('CODE_TEST_FIXME'); });",
      "it.skip.each(['CODE_SKIP_EACH'])('s4', () => {});",
      "it.each([])('s5', () => { expect(a).toBe('CODE_EMPTY_EACH'); });",
      "it.runIf(false)('s6', () => { expect(a).toBe('CODE_RUNIF_FALSE'); });",
      "it.runIf(false).each(['CODE_RUNIF_FALSE_EACH'])('s7', () => {});",
      "describe.skipIf(true)('ds_true', () => { const c = 'CODE_DESC_SKIPIF_TRUE_VAR'; it('inner', () => { expect(a).toBe('CODE_DESC_SKIPIF_TRUE'); }); });",
      "if (false) { const dead = 'CODE_IF_FALSE_VAR'; it('dead', () => { expect(a).toBe('CODE_IF_FALSE_IT'); }); }",
      "test('body skip', () => { test.skip(); expect(a).toBe('CODE_BODY_SKIP'); });",
      "test('body skip true', () => { test.skip(true); expect(a).toBe('CODE_BODY_SKIP_TRUE'); });",
      "test('body if true skip', () => { if (true) { test.skip(); } expect(a).toBe('CODE_BODY_IF_TRUE_SKIP'); });",
      "test('body if false else skip', () => { if (false) {} else { test.skip(); } expect(a).toBe('CODE_BODY_IF_FALSE_ELSE_SKIP'); });",
      "function registerHelper() {",
      "  it.skip('hs', () => { expect(a).toBe('CODE_HELPER_IT_SKIP'); });",
      "  describe.skip('hds', () => { const c = 'CODE_HELPER_DESC_SKIP'; it('in', () => { expect(a).toBe(c); }); });",
      "  it.todo('ht', () => { expect(a).toBe('CODE_HELPER_IT_TODO'); });",
      "  it('CODE_HELPER_IT_TITLE', () => {});",
      "}",
      "registerHelper();",
      "describe.skip('ds', () => { it('inner', () => { expect(a).toBe('CODE_DESC_SKIP'); }); });",
      "describe.todo('dt', () => { it('inner', () => { expect(a).toBe('CODE_DESC_TODO'); }); });",
      "describe.fails('df', () => { it('inner', () => { expect(a).toBe('CODE_DESC_FAILS'); }); });",
      "test.describe.fixme('dx', () => { test('inner', () => { expect(a).toBe('CODE_DESC_FIXME'); }); });",
      "it('dynamic import and nonmatch', async () => {",
      "  await import('CODE_DYNAMIC_IMPORT');",
      "  if (false) { expect(a).toBe('CODE_INNER_IF_FALSE'); }",
      "  if (true) {} else { expect(a).toBe('CODE_INNER_IF_TRUE_ELSE'); }",
      "  expect(a).toBe('giữa câu CODE_MID_SENTENCE đây');",
      "  expect(b).toBe('4222 CODE_FOUR_DIGITS');",
      "  expect(c).toBe('CODE_PREFIX_LONGER');",
      "  expect(d).toBe('CODE_BOUNDARY=1');",
      '  expect(e).toBe(`prefix ${x} CODE_TPL_TAIL`);',
      '});',
    ].join('\n');

    const got = readTestCodes(src, 'ignored.test.ts');
    for (const forbidden of [
      'CODE_LINE_COMMENT_QUOTED',
      'CODE_LINE_COMMENT_PLAIN',
      'CODE_BLOCK_COMMENT_QUOTED',
      'CODE_BLOCK_COMMENT_PLAIN',
      'CODE_IMPORT',
      'CODE_SIDE_EFFECT_IMPORT',
      'CODE_REEXPORT',
      'CODE_IMPORT_TYPE',
      'CODE_IMPORT_TYPE_QUAL',
      'CODE_REQUIRE_IMPORT',
      'CODE_DYNAMIC_IMPORT',
      'CODE_IT_TITLE',
      'CODE_TEST_TITLE',
      'CODE_DESCRIBE_TITLE',
      'CODE_TEST_DESCRIBE_TITLE',
      'CODE_EACH_TITLE',
      'CODE_EACH_TAG_TITLE',
      'CODE_FOR_TITLE',
      'CODE_SKIPIF_TITLE',
      'CODE_RUNIF_TITLE',
      'CODE_CONCURRENT_TITLE',
      'CODE_DESC_SKIPIF_TITLE',
      'CODE_IT_SKIP',
      'CODE_IT_TODO_BODY',
      'CODE_IT_TODO_TITLE',
      'CODE_IT_FAILS',
      'CODE_TEST_FIXME',
      'CODE_SKIP_EACH',
      'CODE_EMPTY_EACH',
      'CODE_RUNIF_FALSE',
      'CODE_RUNIF_FALSE_EACH',
      'CODE_DESC_SKIPIF_TRUE_VAR',
      'CODE_DESC_SKIPIF_TRUE',
      'CODE_IF_FALSE_VAR',
      'CODE_IF_FALSE_IT',
      'CODE_INNER_IF_FALSE',
      'CODE_INNER_IF_TRUE_ELSE',
      'CODE_BODY_SKIP',
      'CODE_BODY_SKIP_TRUE',
      'CODE_BODY_IF_TRUE_SKIP',
      'CODE_BODY_IF_FALSE_ELSE_SKIP',
      'CODE_HELPER_IT_SKIP',
      'CODE_HELPER_DESC_SKIP',
      'CODE_HELPER_IT_TODO',
      'CODE_HELPER_IT_TITLE',
      'CODE_DESC_SKIP',
      'CODE_DESC_TODO',
      'CODE_DESC_FAILS',
      'CODE_DESC_FIXME',
      'CODE_MID_SENTENCE',
      'CODE_FOUR_DIGITS',
      'CODE_PREFIX',
      'CODE_BOUNDARY',
      'CODE_TPL_TAIL',
    ]) {
      assert.equal(got.has(forbidden), false, `Không được nhận mã ${forbidden}`);
    }

    // Riêng .only đặt trong tệp tách biệt để không làm tắt các ca còn lại trong src ở trên.
    const onlySrc = [
      "it.only('CODE_ONLY_TITLE', () => { expect(a).toBe('CODE_ONLY_ACTIVE'); });",
      "it('other', () => { expect(a).toBe('CODE_ONLY_SIBLING'); });",
    ].join('\n');
    const onlyGot = readTestCodes(onlySrc, 'only.test.ts');
    assert.equal(onlyGot.has('CODE_ONLY_ACTIVE'), true);
    assert.equal(onlyGot.has('CODE_ONLY_TITLE'), false);
    assert.equal(onlyGot.has('CODE_ONLY_SIBLING'), false);
  });
});

describe('T06c-11..14 luật error-code, queue, exempt-stale và shape của exempt', () => {
  const baseReq = {
    requirements: ['FR-M1-01'],
    groups: {
      m1: {
        'FR-M1-01': {
          status: 'due',
          conditions: [
            {
              id: 'FR-M1-01.ok',
              text: 'Hợp lệ',
              tests: [{ file: 'a.test.ts', title: 'passes' }],
            },
          ],
        },
      },
    },
    casesOf: () => [{ title: 'passes', line: 1, state: 'run' }],
  };

  it('T06c-11: thêm mã giả vào lần lượt từng mảng *_CODES (gồm *_WARNING_CODES) -> đúng một lỗi error-code kèm tên mảng', () => {
    const sampleGroups = [
      ['API_ERROR_CODES', ['OK_A']],
      ['M5_EMAIL_ERROR_CODES', ['OK_B']],
      ['EXCEL_IMPORT_WARNING_CODES', ['OK_WARN']],
    ];
    const testCodes = new Set(['OK_A', 'OK_B', 'OK_WARN']);

    for (let idx = 0; idx < sampleGroups.length; idx++) {
      const targetName = sampleGroups[idx][0];
      const src = sampleGroups
        .map(([name, codes], i) => {
          const list = i === idx ? [...codes, 'FAKE_MISSING_CODE'] : codes;
          return `export const ${name} = [${list.map((c) => `'${c}'`).join(', ')}] as const;`;
        })
        .join('\n');

      const errors = checkTraceability({
        ...baseReq,
        errorCodes: readErrorCodes(src),
        testCodes,
        exempt: { errorCodes: {}, queueCases: {} },
      });

      assert.deepEqual(
        ruleIds(errors),
        [{ rule: 'error-code', id: 'FAKE_MISSING_CODE' }],
        `Phải báo đúng một lỗi error-code khi chèn vào ${targetName}`,
      );
      assert.equal(
        errors[0].message.includes(targetName),
        true,
        `Câu báo phải nêu tên mảng ${targetName}, nhận: ${errors[0].message}`,
      );
    }

    // Thứ tự lỗi theo thứ tự khai trong api.ts (đi qua readErrorCodes, ngược bảng chữ cái, hai mã thiếu trong cùng mảng); mã đã miễn hợp lệ (#1) thì xanh.
    const orderedApiSrc = [
      "export const ZETA_WARNING_CODES = ['Z_MISS_B', 'EXEMPT_OK', 'A_MISS_A'] as const;",
      "export const ALPHA_CODES = ['B_MISS_C'] as const;",
    ].join('\n');
    const declarationOrderErrors = checkTraceability({
      ...baseReq,
      errorCodes: readErrorCodes(orderedApiSrc),
      testCodes: new Set(),
      exempt: { errorCodes: { EXEMPT_OK: 'chờ bổ sung ca (#1)' }, queueCases: {} },
    });
    assert.deepEqual(ruleIds(declarationOrderErrors), [
      { rule: 'error-code', id: 'Z_MISS_B' },
      { rule: 'error-code', id: 'A_MISS_A' },
      { rule: 'error-code', id: 'B_MISS_C' },
    ]);
    assert.equal(declarationOrderErrors[0].message.includes('ZETA_WARNING_CODES'), true);
    assert.equal(declarationOrderErrors[1].message.includes('ZETA_WARNING_CODES'), true);
    assert.equal(declarationOrderErrors[2].message.includes('ALPHA_CODES'), true);
  });

  it('T06c-12a: mã chỉ xuất hiện ở các vị trí bị bỏ qua -> mỗi vị trí đều còn đúng một lỗi error-code', () => {
    const errorCodes = [{ name: 'SAMPLE_ERROR_CODES', codes: ['FAKE_ERR'] }];
    const cases = [
      ['chú thích dòng (chữ trần)', '// ghi chú: FAKE_ERR'],
      ['chú thích dòng (chuỗi nháy)', "// expect(x).toBe('FAKE_ERR');"],
      ['chú thích khối (chữ trần)', '/* ghi chú: FAKE_ERR */'],
      ['chú thích khối (chuỗi nháy)', "/* expect(x).toBe('FAKE_ERR'); */"],
      ['đường dẫn import tĩnh', "import x from 'FAKE_ERR';"],
      ['đường dẫn import hiệu ứng phụ', "import 'FAKE_ERR';"],
      ['đường dẫn re-export', "export { x } from 'FAKE_ERR';"],
      ['đường dẫn import động', "it('t', async () => { await import('FAKE_ERR'); });"],
      ['đường dẫn typeof import(...)', "type X = typeof import('FAKE_ERR');"],
      ['đường dẫn import(...).Foo', "type X = import('FAKE_ERR').Foo;"],
      ['đường dẫn import = require(...)', "import x = require('FAKE_ERR');"],
      ['tiêu đề it', "it('FAKE_ERR', () => {});"],
      ['tiêu đề test', "test('FAKE_ERR', () => {});"],
      ['tiêu đề describe', "describe('FAKE_ERR', () => { it('ok', () => {}); });"],
      ['tiêu đề test.describe', "test.describe('FAKE_ERR', () => { test('ok', () => {}); });"],
      ['tiêu đề it.each(...)', "it.each([1])('FAKE_ERR', () => {});"],
      ['tiêu đề it.each`...`', 'it.each`\n  n\n  ${1}\n`("FAKE_ERR", () => {});'],
      ['tiêu đề it.for(...)', "it.for([1])('FAKE_ERR', () => {});"],
      ['tiêu đề it.skipIf(!HAS_POSTGRES)', "it.skipIf(!HAS_POSTGRES)('FAKE_ERR', () => {});"],
      ['tiêu đề it.runIf(HAS_POSTGRES)', "it.runIf(HAS_POSTGRES)('FAKE_ERR', () => {});"],
      ['tiêu đề it.concurrent', "it.concurrent('FAKE_ERR', () => {});"],
      [
        'tiêu đề describe.skipIf(!HAS_POSTGRES)',
        "describe.skipIf(!HAS_POSTGRES)('FAKE_ERR', () => { it('ok', () => {}); });",
      ],
      ['thân it.skip', "it.skip('t', () => { expect(x).toBe('FAKE_ERR'); });"],
      ['thân it.todo', "it.todo('t', () => { expect(x).toBe('FAKE_ERR'); });"],
      ['thân it.fails', "it.fails('t', () => { expect(x).toBe('FAKE_ERR'); });"],
      ['thân test.fixme', "test.fixme('t', () => { expect(x).toBe('FAKE_ERR'); });"],
      ['bảng it.skip.each', "it.skip.each(['FAKE_ERR'])('t', () => {});"],
      [
        'ca ngoài phạm vi it.only',
        "it.only('focused', () => {});\nit('other', () => { expect(x).toBe('FAKE_ERR'); });",
      ],
      [
        'describe khác ngoài phạm vi describe.only',
        "describe.only('focused', () => { it('a', () => {}); });\ndescribe('other', () => { const c = 'FAKE_ERR'; it('b', () => { expect(x).toBe(c); }); });",
      ],
      ['ca it.runIf(false)', "it.runIf(false)('disabled', () => { expect(x).toBe('FAKE_ERR'); });"],
      [
        'bảng it.runIf(false).each',
        "it.runIf(false).each(['FAKE_ERR'])('disabled %s', () => {});",
      ],
      [
        'ca trong describe.skipIf(true)',
        "describe.skipIf(true)('disabled', () => { it('inner', () => { expect(x).toBe('FAKE_ERR'); }); });",
      ],
      [
        'biến trong describe.skipIf(true)',
        "describe.skipIf(true)('disabled', () => { const c = 'FAKE_ERR'; it('inner', () => { expect(x).toBe(c); }); });",
      ],
      [
        'nhánh đăng ký if (false)',
        "if (false) { it('dead', () => { expect(x).toBe('FAKE_ERR'); }); }",
      ],
      [
        'nhánh if (false) trong thân ca',
        "it('live', () => { if (false) { expect(x).toBe('FAKE_ERR'); } });",
      ],
      [
        'nhánh else của if (true)',
        "if (true) { it('live', () => {}); } else { it('dead', () => { expect(x).toBe('FAKE_ERR'); }); }",
      ],
      [
        'nhánh else chết của if (true) trong thân ca',
        "it('live', () => { if (true) {} else { expect(x).toBe('FAKE_ERR'); } });",
      ],
      [
        'test.skip() vô điều kiện trong thân',
        "test('t', () => { test.skip(); expect(x).toBe('FAKE_ERR'); });",
      ],
      [
        'test.skip(true) trong thân',
        "test('t', () => { test.skip(true); expect(x).toBe('FAKE_ERR'); });",
      ],
      [
        'if (true) { test.skip(); } trong thân',
        "test('t', () => { if (true) { test.skip(); } expect(x).toBe('FAKE_ERR'); });",
      ],
      [
        'if (false) {} else { test.skip(); } trong thân',
        "test('t', () => { if (false) {} else { test.skip(); } expect(x).toBe('FAKE_ERR'); });",
      ],
      [
        'it.skip trong hàm phụ',
        "function reg() { it.skip('t', () => { expect(x).toBe('FAKE_ERR'); }); }\nreg();",
      ],
      [
        'describe.skip trong hàm phụ',
        "function reg() { describe.skip('s', () => { const c = 'FAKE_ERR'; it('t', () => { expect(x).toBe(c); }); }); }\nreg();",
      ],
      [
        'it.todo trong hàm phụ',
        "function reg() { it.todo('t', () => { expect(x).toBe('FAKE_ERR'); }); }\nreg();",
      ],
      [
        'tiêu đề ca trong hàm phụ',
        "function reg() { it('FAKE_ERR', () => {}); }\nreg();",
      ],
      [
        'ca thường trong describe.skip',
        "describe.skip('S', () => { it('t', () => { expect(x).toBe('FAKE_ERR'); }); });",
      ],
      [
        'ca thường trong describe.todo',
        "describe.todo('S', () => { it('t', () => { expect(x).toBe('FAKE_ERR'); }); });",
      ],
      [
        'ca thường trong describe.fails',
        "describe.fails('S', () => { it('t', () => { expect(x).toBe('FAKE_ERR'); }); });",
      ],
      [
        'ca thường trong test.describe.fixme',
        "test.describe.fixme('S', () => { test('t', () => { expect(x).toBe('FAKE_ERR'); }); });",
      ],
      ['giữa câu văn', "it('t', () => { expect(x).toBe('gặp lỗi FAKE_ERR ở đây'); });"],
      ['4 chữ số HTTP (4222 MÃ)', "it('t', () => { expect(x).toBe('4222 FAKE_ERR'); });"],
      ['mã dài hơn chứa mã đó', "it('t', () => { expect(x).toBe('FAKE_ERR_LONGER'); });"],
      ['sau mã không phải dấu cách', "it('t', () => { expect(x).toBe('FAKE_ERR=1'); });"],
      ['phần đuôi chuỗi mẫu', 'it("t", () => { expect(x).toBe(`prefix ${y} FAKE_ERR`); });'],
    ];

    for (const [label, testSrc] of cases) {
      const errors = checkTraceability({
        ...baseReq,
        errorCodes,
        testCodes: readTestCodes(testSrc, 'sample.test.ts'),
        exempt: { errorCodes: {}, queueCases: {} },
      });
      assert.deepEqual(
        ruleIds(errors),
        [{ rule: 'error-code', id: 'FAKE_ERR' }],
        `Phải còn lỗi cho vị trí: ${label}`,
      );
      assert.equal(
        errors[0].message.includes('SAMPLE_ERROR_CODES'),
        true,
        `Câu báo phải nêu SAMPLE_ERROR_CODES cho vị trí: ${label}`,
      );
    }
  });

  it('T06c-12b: mã xuất hiện ở các vị trí hợp lệ và ca xanh sát cạnh khi bật lại -> mỗi dạng đều hết lỗi', () => {
    const errorCodes = [{ name: 'SAMPLE_ERROR_CODES', codes: ['FAKE_ERR'] }];
    const cases = [
      ['thân ca dạng MÃ', "it('t', () => { expect(x).toBe('FAKE_ERR'); });"],
      ['thân ca chuỗi mẫu không biến', 'it("t", () => { expect(x).toBe(`FAKE_ERR`); });'],
      ['thân ca dạng 422 MÃ', "it('t', () => { expect(x).toBe('422 FAKE_ERR'); });"],
      [
        'thân ca dạng 422 MÃ field=x',
        "it('t', () => { expect(x).toBe('422 FAKE_ERR field=x'); });",
      ],
      [
        'phần đầu chuỗi mẫu 503 MÃ reason=${x}',
        'it("t", () => { expect(x).toBe(`503 FAKE_ERR reason=${y}`); });',
      ],
      ['bảng each mảng', "it.each(['FAKE_ERR'])('case %s', () => {});"],
      ['bảng each template', "it.each`\n  code\n  ${'FAKE_ERR'}\n`('case $code', () => {});"],
      ['bảng for', "it.for(['FAKE_ERR'])('case %s', () => {});"],
      ['hàm trợ giúp', "function helper() { return 'FAKE_ERR'; }"],
      [
        'trong thân it.only đang chạy',
        "it.only('focused', () => { expect(x).toBe('FAKE_ERR'); });\nit('other', () => {});",
      ],
      [
        'trong describe.only đang chạy',
        "describe.only('focused', () => { it('a', () => { expect(x).toBe('FAKE_ERR'); }); });",
      ],
      [
        'hàm/biến dùng chung trong describe cha chứa it.only',
        "describe('parent', () => { const c = 'FAKE_ERR'; it.only('a', () => { expect(x).toBe(c); }); it('b', () => {}); });",
      ],
      [
        'ca it.runIf(HAS_POSTGRES) được phép',
        "it.runIf(HAS_POSTGRES)('pg', () => { expect(x).toBe('FAKE_ERR'); });",
      ],
      [
        'ca it.runIf(true) luôn chạy',
        "it.runIf(true)('always', () => { expect(x).toBe('FAKE_ERR'); });",
      ],
      [
        'ca trong describe.skipIf(!HAS_POSTGRES) được phép',
        "describe.skipIf(!HAS_POSTGRES)('pg', () => { it('inner', () => { expect(x).toBe('FAKE_ERR'); }); });",
      ],
      [
        'ca trong describe.skipIf(false) luôn chạy',
        "describe.skipIf(false)('always', () => { it('inner', () => { expect(x).toBe('FAKE_ERR'); }); });",
      ],
      [
        'nhánh đăng ký if (true)',
        "if (true) { it('live', () => { expect(x).toBe('FAKE_ERR'); }); }",
      ],
      [
        'nhánh đăng ký if (HAS_POSTGRES)',
        "if (HAS_POSTGRES) { it('pg', () => { expect(x).toBe('FAKE_ERR'); }); }",
      ],
      [
        'nhánh else của if (false)',
        "if (false) { it('dead', () => {}); } else { it('live', () => { expect(x).toBe('FAKE_ERR'); }); }",
      ],
      [
        'nhánh if (true) trong thân ca',
        "it('live', () => { if (true) { expect(x).toBe('FAKE_ERR'); } });",
      ],
      [
        'ca có test.skip theo điều kiện win32 được phép',
        "test('t', () => { test.skip(process.platform === 'win32'); expect(x).toBe('FAKE_ERR'); });",
      ],
      [
        'ca có test.skip(false) luôn chạy',
        "test('t', () => { test.skip(false); expect(x).toBe('FAKE_ERR'); });",
      ],
      [
        'if (false) { test.skip(); } trong thân không tắt ca',
        "test('t', () => { if (false) { test.skip(); } expect(x).toBe('FAKE_ERR'); });",
      ],
      [
        'it đang bật trong hàm phụ',
        "function reg() { it('t', () => { expect(x).toBe('FAKE_ERR'); }); }\nreg();",
      ],
      [
        'describe đang bật trong hàm phụ',
        "function reg() { describe('s', () => { it('t', () => { expect(x).toBe('FAKE_ERR'); }); }); }\nreg();",
      ],
      [
        'bảng each đang bật trong hàm phụ',
        "function reg() { it.each(['FAKE_ERR'])('t %s', () => {}); }\nreg();",
      ],
      [
        'if (false) { it.only(...) } không tắt ca thường cạnh nó',
        "if (false) { it.only('dead', () => {}); }\nit('live', () => { expect(x).toBe('FAKE_ERR'); });",
      ],
      [
        'describe.skip chứa it.only không tắt ca thường cạnh nó',
        "describe.skip('dead', () => { it.only('inner', () => {}); });\nit('live', () => { expect(x).toBe('FAKE_ERR'); });",
      ],
      [
        'ca bật lại từ it.todo thành it',
        "it('t', () => { expect(x).toBe('FAKE_ERR'); });",
      ],
      [
        'đường dẫn import tĩnh và thân ca cùng giá trị FAKE_ERR',
        "import x from 'FAKE_ERR';\nit('t', () => { expect(x).toBe('FAKE_ERR'); });",
      ],
      [
        'đường dẫn import động và thân ca cùng giá trị FAKE_ERR',
        "it('t', async () => { await import('FAKE_ERR'); expect(x).toBe('FAKE_ERR'); });",
      ],
      [
        'đường dẫn typeof import(...) và thân ca cùng giá trị FAKE_ERR',
        "type X = typeof import('FAKE_ERR');\nit('t', () => { expect(x).toBe('FAKE_ERR'); });",
      ],
    ];

    for (const [label, testSrc] of cases) {
      const errors = checkTraceability({
        ...baseReq,
        errorCodes,
        testCodes: readTestCodes(testSrc, 'sample.test.ts'),
        exempt: { errorCodes: {}, queueCases: {} },
      });
      assert.deepEqual(errors, [], `Phải hết lỗi cho dạng: ${label}`);
    }
  });

  it('T06c-13: luật queue — đỏ khi không khai/thiếu tệp/thiếu tiêu đề/trùng tiêu đề/tắt/runIf(false), xanh với ca thường và describe.skipIf(!HAS_POSTGRES)', () => {
    const queues = [{ key: 'EMAIL_PROCESS', name: 'email.process' }];

    const redCases = [
      [
        'không khai trong queueCases',
        {},
        () => [{ title: 'passes', line: 1, state: 'run' }],
      ],
      [
        'tệp không tồn tại',
        { 'email.process': { file: 'missing.test.ts', title: 'q case' } },
        (file) => (file === 'a.test.ts' ? [{ title: 'passes', line: 1, state: 'run' }] : null),
      ],
      [
        'tiêu đề không tồn tại',
        { 'email.process': { file: 'q.test.ts', title: 'missing title' } },
        (file) =>
          file === 'a.test.ts'
            ? [{ title: 'passes', line: 1, state: 'run' }]
            : readCases("it('other title', () => {});"),
      ],
      [
        'hai ca trùng tiêu đề',
        { 'email.process': { file: 'q.test.ts', title: 'dup title' } },
        (file) =>
          file === 'a.test.ts'
            ? [{ title: 'passes', line: 1, state: 'run' }]
            : readCases("it('dup title', () => {});\nit('dup title', () => {});"),
      ],
      [
        'ca bị tắt',
        { 'email.process': { file: 'q.test.ts', title: 'off title' } },
        (file) =>
          file === 'a.test.ts'
            ? [{ title: 'passes', line: 1, state: 'run' }]
            : readCases("it.skip('off title', () => {});"),
      ],
      [
        'ca it.runIf(false)',
        { 'email.process': { file: 'q.test.ts', title: 'false cond' } },
        (file) =>
          file === 'a.test.ts'
            ? [{ title: 'passes', line: 1, state: 'run' }]
            : readCases("it.runIf(false)('false cond', () => {});"),
      ],
    ];

    for (const [label, queueCases, casesOf] of redCases) {
      const errors = checkTraceability({
        ...baseReq,
        casesOf,
        queues,
        exempt: { errorCodes: {}, queueCases },
      });
      assert.deepEqual(
        ruleIds(errors),
        [{ rule: 'queue', id: 'email.process' }],
        `Phải báo lỗi queue cho ca: ${label}`,
      );
    }

    // Xanh với ca thường và ca trong describe.skipIf(!HAS_POSTGRES).
    const greenSources = [
      ['ca thường', "it('pg-boss real', () => {});"],
      [
        'ca trong describe.skipIf(!HAS_POSTGRES)',
        "describe.skipIf(!HAS_POSTGRES)('pg', () => { it('pg-boss real', () => {}); });",
      ],
    ];
    for (const [label, src] of greenSources) {
      const errors = checkTraceability({
        ...baseReq,
        casesOf: (file) =>
          file === 'a.test.ts' ? [{ title: 'passes', line: 1, state: 'run' }] : readCases(src),
        queues,
        exempt: {
          errorCodes: {},
          queueCases: { 'email.process': { file: 'q.test.ts', title: 'pg-boss real' } },
        },
      });
      assert.deepEqual(errors, [], `Phải xanh cho ca: ${label}`);
    }

    // Hợp đồng readCases giữ nguyên như 767d824 cho runIf(true), skipIf(false), test.skip(false):
    // trả đủ 4 trường {title, line, state: 'conditional', condition} và bị cả luật tests lẫn queue từ chối.
    const constCondSrc = [
      "it.runIf(true)('const runIf true', () => {});",
      "describe.skipIf(false)('suite', () => { it('const skipIf false', () => {}); });",
      "test('const body skip false', () => { test.skip(false); });",
      "it.runIf(HAS_POSTGRES && true)('const and atom', () => {});",
    ].join('\n');
    const constCondCases = readCases(constCondSrc);
    assert.deepEqual(constCondCases, [
      { title: 'const runIf true', line: 1, state: 'conditional', condition: 'true' },
      { title: 'const skipIf false', line: 2, state: 'conditional', condition: '!(false)' },
      { title: 'const body skip false', line: 3, state: 'conditional', condition: '!(false)' },
      { title: 'const and atom', line: 4, state: 'conditional', condition: 'HAS_POSTGRES&&true' },
    ]);

    for (const c of constCondCases) {
      const testsErr = checkTraceability({
        requirements: ['FR-M1-01'],
        groups: {
          m1: {
            'FR-M1-01': {
              status: 'due',
              conditions: [
                {
                  id: 'FR-M1-01.c',
                  text: 'Hằng điều kiện bị từ chối ở tests',
                  tests: [{ file: 'q.test.ts', title: c.title }],
                },
              ],
            },
          },
        },
        casesOf: () => constCondCases,
      });
      assert.deepEqual(
        ruleIds(testsErr),
        [{ rule: 'test-condition', id: 'FR-M1-01.c' }],
        `Luật tests phải báo test-condition cho: ${c.title}`,
      );

      const queueErr = checkTraceability({
        ...baseReq,
        casesOf: (file) =>
          file === 'a.test.ts' ? [{ title: 'passes', line: 1, state: 'run' }] : constCondCases,
        queues,
        exempt: {
          errorCodes: {},
          queueCases: { 'email.process': { file: 'q.test.ts', title: c.title } },
        },
      });
      assert.deepEqual(
        ruleIds(queueErr),
        [{ rule: 'queue', id: 'email.process' }],
        `Luật queue phải báo lỗi cho: ${c.title}`,
      );
    }
  });

  it('T06c-14: exempt-stale, shape của exempt, độc lập từng nguồn và thứ tự lỗi', () => {
    const errorCodes = [{ name: 'SAMPLE_CODES', codes: ['CODE_TESTED', 'CODE_UNCOVERED'] }];
    const testCodes = new Set(['CODE_TESTED']);
    const queues = [{ key: 'EMAIL_PROCESS', name: 'email.process' }];
    const validQueueCases = { 'email.process': { file: 'a.test.ts', title: 'passes' } };

    const staleCases = [
      [
        'miễn mã đã có ca',
        {
          errorCodes: { CODE_TESTED: 'chờ #390', CODE_UNCOVERED: 'chờ #390' },
          queueCases: validQueueCases,
        },
        [{ rule: 'exempt-stale', id: 'CODE_TESTED' }],
      ],
      [
        'miễn mã không tồn tại',
        {
          errorCodes: { CODE_GONE: 'chờ #390', CODE_UNCOVERED: 'chờ #390' },
          queueCases: validQueueCases,
        },
        [{ rule: 'exempt-stale', id: 'CODE_GONE' }],
      ],
      [
        'khai hàng đợi không còn trong nguồn',
        {
          errorCodes: { CODE_UNCOVERED: 'chờ #390' },
          queueCases: {
            ...validQueueCases,
            'old.queue': { file: 'a.test.ts', title: 'passes' },
          },
        },
        [{ rule: 'exempt-stale', id: 'old.queue' }],
      ],
      [
        'lý do trống',
        { errorCodes: { CODE_UNCOVERED: '' }, queueCases: validQueueCases },
        [{ rule: 'exempt-stale', id: 'CODE_UNCOVERED' }],
      ],
      [
        'lý do chỉ khoảng trắng',
        { errorCodes: { CODE_UNCOVERED: '   ' }, queueCases: validQueueCases },
        [{ rule: 'exempt-stale', id: 'CODE_UNCOVERED' }],
      ],
      [
        'lý do không có #',
        { errorCodes: { CODE_UNCOVERED: 'chờ issue 390' }, queueCases: validQueueCases },
        [{ rule: 'exempt-stale', id: 'CODE_UNCOVERED' }],
      ],
      [
        'lý do #0',
        { errorCodes: { CODE_UNCOVERED: 'chờ #0' }, queueCases: validQueueCases },
        [{ rule: 'exempt-stale', id: 'CODE_UNCOVERED' }],
      ],
      [
        'lý do #01',
        { errorCodes: { CODE_UNCOVERED: 'chờ #01' }, queueCases: validQueueCases },
        [{ rule: 'exempt-stale', id: 'CODE_UNCOVERED' }],
      ],
      [
        'lý do #12a dính chữ',
        { errorCodes: { CODE_UNCOVERED: 'chờ #12a' }, queueCases: validQueueCases },
        [{ rule: 'exempt-stale', id: 'CODE_UNCOVERED' }],
      ],
    ];

    for (const [label, exempt, expected] of staleCases) {
      const errors = checkTraceability({
        ...baseReq,
        errorCodes,
        testCodes,
        queues,
        exempt,
      });
      assert.deepEqual(ruleIds(errors), expected, `Sai lỗi exempt-stale cho ca: ${label}`);
    }

    // Bản miễn hợp lệ phải xanh (kiểm cả số issue nhiều chữ số #390 và 1 chữ số #1).
    for (const validReason of ['chờ bổ sung ca (#390)', 'chờ #1']) {
      assert.deepEqual(
        checkTraceability({
          ...baseReq,
          errorCodes,
          testCodes,
          queues,
          exempt: { errorCodes: { CODE_UNCOVERED: validReason }, queueCases: validQueueCases },
        }),
        [],
        `Lý do hợp lệ "${validReason}" phải xanh`,
      );
    }

    // Nhiều trường lạ ở gốc -> đúng một lỗi shape, chỉ nêu khóa lạ đầu tiên (extraA), không liệt kê extraB.
    const multiExtra = checkTraceability({
      ...baseReq,
      errorCodes,
      testCodes,
      queues,
      exempt: { errorCodes: {}, queueCases: validQueueCases, extraA: 1, extraB: 2 },
    });
    assert.deepEqual(ruleIds(multiExtra), [{ rule: 'shape', id: 'exempt' }]);
    assert.equal(multiExtra[0].message.includes('extraA'), true);
    assert.equal(multiExtra[0].message.includes('extraB'), false);

    // Tệp miễn sai nhiều chỗ cấu trúc -> đúng một lỗi shape nêu chỗ đầu tiên, bỏ qua luật dùng exempt nhưng vẫn kiểm m1.
    const multiShape = checkTraceability({
      requirements: ['FR-M1-01'],
      groups: { m1: {} },
      casesOf: () => [],
      errorCodes,
      testCodes: new Set(),
      queues,
      exempt: {
        errorCodes: { CODE_UNCOVERED: 123 },
        queueCases: { 'email.process': { file: '/bad', title: '' } },
        extraA: true,
        extraB: false,
      },
    });
    assert.equal(multiShape.length, 2);
    assert.deepEqual(
      multiShape.map(({ rule, id }) => ({ rule, id })),
      [
        { rule: 'shape', id: 'exempt' },
        { rule: 'missing', id: 'FR-M1-01' },
      ],
    );
    assert.equal(multiShape[0].message.includes('extraA'), true);
    assert.equal(multiShape[0].message.includes('extraB'), false);
    assert.equal(multiShape[0].message.includes('CODE_UNCOVERED'), false);
    assert.equal(multiShape[0].message.includes('email.process'), false);

    // Nhiều lỗi cấu trúc độc lập không có khóa lạ -> chỉ nêu vị trí đầu tiên (errorCodes), không nêu queueCases.
    const multiFieldShape = checkTraceability({
      ...baseReq,
      errorCodes,
      testCodes,
      queues,
      exempt: { errorCodes: [], queueCases: null },
    });
    assert.deepEqual(ruleIds(multiFieldShape), [{ rule: 'shape', id: 'exempt' }]);
    assert.equal(multiFieldShape[0].message.includes('errorCodes'), true);
    assert.equal(multiFieldShape[0].message.includes('queueCases'), false);

    // Nhiều lỗi trong errorCodes và queueCases -> chỉ nêu mã đầu tiên (CODE_A), không nêu CODE_B hay q.a.
    const multiEntryShape = checkTraceability({
      ...baseReq,
      errorCodes,
      testCodes,
      queues,
      exempt: {
        errorCodes: { CODE_A: 123, CODE_B: 456 },
        queueCases: { 'q.a': { file: '', title: '' } },
      },
    });
    assert.deepEqual(ruleIds(multiEntryShape), [{ rule: 'shape', id: 'exempt' }]);
    assert.equal(multiEntryShape[0].message.includes('CODE_A'), true);
    assert.equal(multiEntryShape[0].message.includes('CODE_B'), false);
    assert.equal(multiEntryShape[0].message.includes('q.a'), false);

    // Từng vế sai của checkExemptShape (gồm null ở gốc và file là mảng để không crash TypeError).
    const badExempts = [
      ['gốc null', null],
      ['gốc mảng', []],
      ['trường lạ ở gốc', { errorCodes: {}, queueCases: {}, extra: 1 }],
      ['errorCodes là mảng', { errorCodes: [], queueCases: {} }],
      ['queueCases là null', { errorCodes: {}, queueCases: null }],
      ['lý do không phải chuỗi', { errorCodes: { CODE_UNCOVERED: 123 }, queueCases: {} }],
      [
        'queueCases có file là mảng',
        { errorCodes: {}, queueCases: { 'email.process': { file: ['a.test.ts'], title: 'passes' } } },
      ],
      [
        'queueCases thiếu title',
        { errorCodes: {}, queueCases: { 'email.process': { file: 'a.test.ts' } } },
      ],
    ];
    for (const [label, badExempt] of badExempts) {
      const errs = checkTraceability({
        ...baseReq,
        errorCodes,
        testCodes,
        queues,
        exempt: badExempt,
      });
      assert.deepEqual(
        ruleIds(errs),
        [{ rule: 'shape', id: 'exempt' }],
        `Phải báo đúng một lỗi shape cho exempt: ${label}`,
      );
    }

    // Thứ tự lỗi: truy vết -> error-code -> queue -> exempt-stale.
    const ordered = checkTraceability({
      requirements: ['FR-M1-01'],
      groups: { m1: {} },
      casesOf: () => [],
      errorCodes: [{ name: 'SAMPLE_CODES', codes: ['MISS_CODE'] }],
      testCodes: new Set(),
      queues: [{ key: 'Q1', name: 'q.one' }],
      exempt: {
        errorCodes: { STALE_CODE: 'chờ #390' },
        queueCases: { 'stale.queue': { file: 'a.test.ts', title: 'passes' } },
      },
    });
    assert.deepEqual(ruleIds(ordered), [
      { rule: 'missing', id: 'FR-M1-01' },
      { rule: 'error-code', id: 'MISS_CODE' },
      { rule: 'queue', id: 'q.one' },
      { rule: 'exempt-stale', id: 'STALE_CODE' },
      { rule: 'exempt-stale', id: 'stale.queue' },
    ]);

    // Độc lập từng nguồn: thiếu queues vẫn kiểm error-code và exempt-stale phần mã lỗi; thiếu testCodes vẫn kiểm queue và exempt-stale phần hàng đợi.
    const noQueues = checkTraceability({
      ...baseReq,
      errorCodes: [{ name: 'SAMPLE_CODES', codes: ['MISS_CODE'] }],
      testCodes: new Set(),
      exempt: {
        errorCodes: { STALE_CODE: 'chờ #390' },
        queueCases: { 'old.queue': { file: 'a.test.ts', title: 'passes' } },
      },
    });
    assert.deepEqual(ruleIds(noQueues), [
      { rule: 'error-code', id: 'MISS_CODE' },
      { rule: 'exempt-stale', id: 'STALE_CODE' },
    ]);

    const noTestCodes = checkTraceability({
      ...baseReq,
      errorCodes: [{ name: 'SAMPLE_CODES', codes: ['MISS_CODE'] }],
      queues: [{ key: 'Q1', name: 'q.one' }],
      exempt: {
        errorCodes: { STALE_CODE: 'chờ #390' },
        queueCases: { 'old.queue': { file: 'a.test.ts', title: 'passes' } },
      },
    });
    assert.deepEqual(ruleIds(noTestCodes), [
      { rule: 'queue', id: 'q.one' },
      { rule: 'exempt-stale', id: 'old.queue' },
    ]);
  });
});

describe('T06c-15 CLI — bốn nguồn mới, tệp miễn và hai lỗi độc lập', () => {
  function createMinimalCliRepo(root) {
    mkdirSync(path.join(root, 'traceability'), { recursive: true });
    mkdirSync(path.join(root, 'packages', 'shared', 'src'), { recursive: true });
    mkdirSync(path.join(root, 'apps', 'api', 'test', 'helpers'), { recursive: true });
    mkdirSync(path.join(root, 'apps', 'api', 'src', 'jobs'), { recursive: true });
    mkdirSync(path.join(root, 'scripts'), { recursive: true });

    const specFile = path.join(root, 'spec.md');
    const dataDir = path.join(root, 'traceability');
    writeFileSync(specFile, '| FR-M1-01 | Kiểm CLI | P1 |\n');
    writeFileSync(path.join(root, 'real.test.ts'), "it('real test', () => {});\n");
    writeFileSync(
      path.join(dataDir, 'm1.json'),
      JSON.stringify(
        {
          'FR-M1-01': {
            status: 'due',
            conditions: [
              {
                id: 'FR-M1-01.ok',
                text: 'Ca thật',
                tests: [{ file: 'real.test.ts', title: 'real test' }],
              },
            ],
          },
        },
        null,
        2,
      ),
    );
    writeFileSync(
      path.join(root, 'packages', 'shared', 'src', 'api.ts'),
      "export const SAMPLE_ERROR_CODES = ['SAMPLE_ERR', 'HELPER_ERR'] as const;\n",
    );
    writeFileSync(
      path.join(root, 'apps', 'api', 'test', 'sample.test.ts'),
      "it('covers sample', () => { expect('SAMPLE_ERR').toBeTruthy(); });\n",
    );
    writeFileSync(
      path.join(root, 'apps', 'api', 'test', 'helpers', 'err-helper.ts'),
      "export function errCode() { return 'HELPER_ERR'; }\n",
    );
    writeFileSync(
      path.join(root, 'apps', 'api', 'src', 'jobs', 'job-queue.ts'),
      "export const QUEUES = { SAMPLE: 'sample.queue' } as const;\n",
    );
    writeFileSync(
      path.join(root, 'scripts', 'traceability-exempt.json'),
      JSON.stringify(
        {
          errorCodes: {},
          queueCases: {
            'sample.queue': { file: 'real.test.ts', title: 'real test' },
          },
        },
        null,
        2,
      ),
    );
    return { specFile, dataDir };
  }

  function stderrRuleIds(stderr) {
    return stderr
      .trim()
      .split(/\r?\n/)
      .filter(Boolean)
      .map((line) => line.split(' ').slice(0, 2).join(' '));
  }

  it('T06c-15a: kho tạm hợp lệ thoát 0; từng lỗi nguồn đơn báo đúng một dòng (id rule), thoát 1 và --report in cùng lỗi thoát 0', async () => {
    const baseDir = mkdtempSync(path.join(os.tmpdir(), 'vpm-trace-06c-base-'));
    try {
      const { specFile, dataDir } = createMinimalCliRepo(baseDir);
      const ok = await runCliAsync(['--spec', specFile, '--dir', dataDir], baseDir);
      assert.equal(ok.status, 0, `Kho hợp lệ phải thoát 0, stderr: ${ok.stderr}`);
      assert.equal(ok.stderr.trim(), '');
    } finally {
      rmSync(baseDir, { recursive: true, force: true });
    }

    const singleCases = [
      [
        'thiếu api.ts',
        (dir) => rmSync(path.join(dir, 'packages', 'shared', 'src', 'api.ts')),
        'error-codes input',
      ],
      [
        'api.ts 0 mảng',
        (dir) =>
          writeFileSync(
            path.join(dir, 'packages', 'shared', 'src', 'api.ts'),
            'export const NOT_A_LIST = 1;\n',
          ),
        'error-codes input',
      ],
      [
        'api.ts có mảng 0 mã',
        (dir) =>
          writeFileSync(
            path.join(dir, 'packages', 'shared', 'src', 'api.ts'),
            "export const SAMPLE_ERROR_CODES = ['SAMPLE_ERR', 'HELPER_ERR'] as const;\nexport const EMPTY_CODES = [] as const;\n",
          ),
        'error-codes input',
      ],
      [
        'api.ts có ...KHAC_CODES',
        (dir) =>
          writeFileSync(
            path.join(dir, 'packages', 'shared', 'src', 'api.ts'),
            "export const SAMPLE_ERROR_CODES = [...KHAC_CODES, 'SAMPLE_ERR'] as const;\n",
          ),
        'error-codes input',
      ],
      [
        'thiếu thư mục apps/api/test',
        (dir) => rmSync(path.join(dir, 'apps', 'api', 'test'), { recursive: true, force: true }),
        'api-tests input',
      ],
      [
        '0 tệp kiểm thử .ts trong apps/api/test',
        (dir) => {
          rmSync(path.join(dir, 'apps', 'api', 'test', 'sample.test.ts'));
          rmSync(path.join(dir, 'apps', 'api', 'test', 'helpers', 'err-helper.ts'));
          writeFileSync(path.join(dir, 'apps', 'api', 'test', 'readme.txt'), 'not ts\n');
        },
        'api-tests input',
      ],
      [
        'thiếu job-queue.ts',
        (dir) => rmSync(path.join(dir, 'apps', 'api', 'src', 'jobs', 'job-queue.ts')),
        'queues input',
      ],
      [
        'job-queue.ts 0 hàng đợi',
        (dir) =>
          writeFileSync(
            path.join(dir, 'apps', 'api', 'src', 'jobs', 'job-queue.ts'),
            'export const QUEUES = {} as const;\n',
          ),
        'queues input',
      ],
      [
        'job-queue.ts giá trị là biến',
        (dir) =>
          writeFileSync(
            path.join(dir, 'apps', 'api', 'src', 'jobs', 'job-queue.ts'),
            "const Q = 'sample.queue';\nexport const QUEUES = { SAMPLE: Q } as const;\n",
          ),
        'queues input',
      ],
      [
        'thiếu traceability-exempt.json',
        (dir) => rmSync(path.join(dir, 'scripts', 'traceability-exempt.json')),
        'exempt input',
      ],
      [
        'tệp miễn sai JSON',
        (dir) =>
          writeFileSync(path.join(dir, 'scripts', 'traceability-exempt.json'), '{bad json'),
        'exempt shape',
      ],
      [
        'tệp miễn gốc là mảng',
        (dir) => writeFileSync(path.join(dir, 'scripts', 'traceability-exempt.json'), '[]'),
        'exempt shape',
      ],
      [
        'tệp miễn gốc là null',
        (dir) => writeFileSync(path.join(dir, 'scripts', 'traceability-exempt.json'), 'null'),
        'exempt shape',
      ],
      [
        'tệp miễn có trường lạ',
        (dir) =>
          writeFileSync(
            path.join(dir, 'scripts', 'traceability-exempt.json'),
            JSON.stringify({
              errorCodes: {},
              queueCases: { 'sample.queue': { file: 'real.test.ts', title: 'real test' } },
              extra: true,
            }),
          ),
        'exempt shape',
      ],
      [
        'tệp miễn khóa lặp',
        (dir) =>
          writeFileSync(
            path.join(dir, 'scripts', 'traceability-exempt.json'),
            '{"errorCodes":{},"errorCodes":{},"queueCases":{"sample.queue":{"file":"real.test.ts","title":"real test"}}}',
          ),
        'exempt duplicate',
      ],
      [
        'tệp miễn thiếu errorCodes',
        (dir) =>
          writeFileSync(
            path.join(dir, 'scripts', 'traceability-exempt.json'),
            JSON.stringify({
              queueCases: { 'sample.queue': { file: 'real.test.ts', title: 'real test' } },
            }),
          ),
        'exempt shape',
      ],
      [
        'tệp miễn thiếu queueCases',
        (dir) =>
          writeFileSync(
            path.join(dir, 'scripts', 'traceability-exempt.json'),
            JSON.stringify({ errorCodes: {} }),
          ),
        'exempt shape',
      ],
      [
        'tệp miễn errorCodes là mảng',
        (dir) =>
          writeFileSync(
            path.join(dir, 'scripts', 'traceability-exempt.json'),
            JSON.stringify({
              errorCodes: [],
              queueCases: { 'sample.queue': { file: 'real.test.ts', title: 'real test' } },
            }),
          ),
        'exempt shape',
      ],
      [
        'tệp miễn queueCases là mảng',
        (dir) =>
          writeFileSync(
            path.join(dir, 'scripts', 'traceability-exempt.json'),
            JSON.stringify({ errorCodes: {}, queueCases: [] }),
          ),
        'exempt shape',
      ],
      [
        'tệp miễn errorCodes là null',
        (dir) =>
          writeFileSync(
            path.join(dir, 'scripts', 'traceability-exempt.json'),
            JSON.stringify({
              errorCodes: null,
              queueCases: { 'sample.queue': { file: 'real.test.ts', title: 'real test' } },
            }),
          ),
        'exempt shape',
      ],
      [
        'tệp miễn lý do là số',
        (dir) =>
          writeFileSync(
            path.join(dir, 'scripts', 'traceability-exempt.json'),
            JSON.stringify({
              errorCodes: { SAMPLE_ERR: 390 },
              queueCases: { 'sample.queue': { file: 'real.test.ts', title: 'real test' } },
            }),
          ),
        'exempt shape',
      ],
      [
        'mục queueCases không phải đối tượng',
        (dir) =>
          writeFileSync(
            path.join(dir, 'scripts', 'traceability-exempt.json'),
            JSON.stringify({
              errorCodes: {},
              queueCases: { 'sample.queue': null },
            }),
          ),
        'exempt shape',
      ],
      [
        'mục queueCases thiếu title',
        (dir) =>
          writeFileSync(
            path.join(dir, 'scripts', 'traceability-exempt.json'),
            JSON.stringify({
              errorCodes: {},
              queueCases: { 'sample.queue': { file: 'real.test.ts' } },
            }),
          ),
        'exempt shape',
      ],
      [
        'mục queueCases có trường lạ',
        (dir) =>
          writeFileSync(
            path.join(dir, 'scripts', 'traceability-exempt.json'),
            JSON.stringify({
              errorCodes: {},
              queueCases: { 'sample.queue': { file: 'real.test.ts', title: 'real test', line: 1 } },
            }),
          ),
        'exempt shape',
      ],
      [
        'mục queueCases có file rỗng',
        (dir) =>
          writeFileSync(
            path.join(dir, 'scripts', 'traceability-exempt.json'),
            JSON.stringify({
              errorCodes: {},
              queueCases: { 'sample.queue': { file: '', title: 'real test' } },
            }),
          ),
        'exempt shape',
      ],
      [
        'mục queueCases có file chứa dấu gạch ngược',
        (dir) =>
          writeFileSync(
            path.join(dir, 'scripts', 'traceability-exempt.json'),
            JSON.stringify({
              errorCodes: {},
              queueCases: { 'sample.queue': { file: 'a\\real.test.ts', title: 'real test' } },
            }),
          ),
        'exempt shape',
      ],
      [
        'mục queueCases có file bắt đầu bằng /',
        (dir) =>
          writeFileSync(
            path.join(dir, 'scripts', 'traceability-exempt.json'),
            JSON.stringify({
              errorCodes: {},
              queueCases: { 'sample.queue': { file: '/real.test.ts', title: 'real test' } },
            }),
          ),
        'exempt shape',
      ],
      [
        'mục queueCases có file bắt đầu bằng ./',
        (dir) =>
          writeFileSync(
            path.join(dir, 'scripts', 'traceability-exempt.json'),
            JSON.stringify({
              errorCodes: {},
              queueCases: { 'sample.queue': { file: './real.test.ts', title: 'real test' } },
            }),
          ),
        'exempt shape',
      ],
      [
        'mục queueCases có title rỗng',
        (dir) =>
          writeFileSync(
            path.join(dir, 'scripts', 'traceability-exempt.json'),
            JSON.stringify({
              errorCodes: {},
              queueCases: { 'sample.queue': { file: 'real.test.ts', title: '' } },
            }),
          ),
        'exempt shape',
      ],
    ];

    let nextIndex = 0;
    async function worker() {
      while (nextIndex < singleCases.length) {
        const current = nextIndex++;
        const [label, mutate, expectedLine] = singleCases[current];
        const workDir = mkdtempSync(path.join(os.tmpdir(), 'vpm-trace-06c-'));
        try {
          const { specFile, dataDir } = createMinimalCliRepo(workDir);
          mutate(workDir);

          // Mỗi worker chạy tuần tự cặp thường/--report -> 4 worker, tối đa 4 tiến trình CLI cùng lúc.
          const normal = await runCliAsync(['--spec', specFile, '--dir', dataDir], workDir);
          const report = await runCliAsync(
            ['--report', '--spec', specFile, '--dir', dataDir],
            workDir,
          );
          const normalText = normal.stderr.replace(/\r\n/g, '\n').trim();
          const reportText = report.stderr.replace(/\r\n/g, '\n').trim();
          const normalLines = normalText ? normalText.split('\n') : [];

          assert.equal(normal.status, 1, `Chế độ thường phải thoát 1 cho ca: ${label}`);
          assert.equal(
            normalLines.length,
            1,
            `Chế độ thường phải in đúng một dòng cho ca: ${label}, stderr: ${normal.stderr}`,
          );
          assert.equal(
            normalLines[0].startsWith(`${expectedLine} `),
            true,
            `Chế độ thường sai id/rule cho ca: ${label}, stderr: ${normal.stderr}`,
          );
          assert.equal(
            normalLines[0].slice(expectedLine.length + 1).trim().length > 0,
            true,
            `Chế độ thường thiếu câu báo cho ca: ${label}, stderr: ${normal.stderr}`,
          );

          assert.equal(report.status, 0, `--report phải thoát 0 cho ca: ${label}`);
          assert.equal(
            reportText,
            normalText,
            `--report phải in nguyên vẹn cùng stderr cho ca: ${label}`,
          );
        } finally {
          rmSync(workDir, { recursive: true, force: true });
        }
      }
    }
    await Promise.all(Array.from({ length: 4 }, () => worker()));
  });

  it('T06c-15b: ba ca hai lỗi độc lập in đúng cả hai theo đúng thứ tự', () => {
    // 1) Thiếu job-queue.ts + một mã lỗi không có ca.
    {
      const workDir = mkdtempSync(path.join(os.tmpdir(), 'vpm-trace-06c-pair1-'));
      try {
        const { specFile, dataDir } = createMinimalCliRepo(workDir);
        rmSync(path.join(workDir, 'apps', 'api', 'src', 'jobs', 'job-queue.ts'));
        writeFileSync(
          path.join(workDir, 'packages', 'shared', 'src', 'api.ts'),
          "export const SAMPLE_ERROR_CODES = ['SAMPLE_ERR', 'HELPER_ERR', 'UNCOVERED_ERR'] as const;\n",
        );
        const res = runCli(['--spec', specFile, '--dir', dataDir], workDir);
        assert.equal(res.status, 1);
        assert.deepEqual(stderrRuleIds(res.stderr), [
          'queues input',
          'UNCOVERED_ERR error-code',
        ]);
        assert.match(res.stderr, /UNCOVERED_ERR error-code .*SAMPLE_ERROR_CODES/);
      } finally {
        rmSync(workDir, { recursive: true, force: true });
      }
    }

    // 2) 0 tệp kiểm thử + một hàng đợi không có dòng miễn.
    {
      const workDir = mkdtempSync(path.join(os.tmpdir(), 'vpm-trace-06c-pair2-'));
      try {
        const { specFile, dataDir } = createMinimalCliRepo(workDir);
        rmSync(path.join(workDir, 'apps', 'api', 'test', 'sample.test.ts'));
        rmSync(path.join(workDir, 'apps', 'api', 'test', 'helpers', 'err-helper.ts'));
        writeFileSync(
          path.join(workDir, 'scripts', 'traceability-exempt.json'),
          JSON.stringify({ errorCodes: {}, queueCases: {} }),
        );
        const res = runCli(['--spec', specFile, '--dir', dataDir], workDir);
        assert.equal(res.status, 1);
        assert.deepEqual(stderrRuleIds(res.stderr), ['api-tests input', 'sample.queue queue']);
      } finally {
        rmSync(workDir, { recursive: true, force: true });
      }
    }

    // 3) --spec không có + một mã lỗi không có ca.
    {
      const workDir = mkdtempSync(path.join(os.tmpdir(), 'vpm-trace-06c-pair3-'));
      try {
        const { dataDir } = createMinimalCliRepo(workDir);
        writeFileSync(
          path.join(workDir, 'packages', 'shared', 'src', 'api.ts'),
          "export const SAMPLE_ERROR_CODES = ['SAMPLE_ERR', 'HELPER_ERR', 'UNCOVERED_ERR'] as const;\n",
        );
        const res = runCli(['--spec', path.join(workDir, 'missing.md'), '--dir', dataDir], workDir);
        assert.equal(res.status, 1);
        assert.deepEqual(stderrRuleIds(res.stderr), ['spec input', 'UNCOVERED_ERR error-code']);
        assert.match(res.stderr, /UNCOVERED_ERR error-code .*SAMPLE_ERROR_CODES/);
      } finally {
        rmSync(workDir, { recursive: true, force: true });
      }
    }
  });

  it('T06c-16: bỏ pending, trường pr bị từ chối bằng shape, summarize và --report không còn cột Chờ', () => {
    const casesOf = () => [{ title: 'passes', line: 1, state: 'run' }];

    const pendingErr = checkTraceability({
      requirements: ['FR-M2-01'],
      groups: { m2: { 'FR-M2-01': { status: 'pending', pr: '06b' } } },
      casesOf,
    });
    assert.deepEqual(ruleIds(pendingErr), [{ rule: 'shape', id: 'FR-M2-01' }]);

    const prOnDueErr = checkTraceability({
      requirements: ['FR-M1-01'],
      groups: {
        m1: {
          'FR-M1-01': {
            status: 'due',
            pr: '06c',
            conditions: [
              { id: 'FR-M1-01.ok', text: 'Có ca', tests: [{ file: 'a.test.ts', title: 'passes' }] },
            ],
          },
        },
      },
      casesOf,
    });
    assert.deepEqual(ruleIds(prOnDueErr), [{ rule: 'shape', id: 'FR-M1-01' }]);

    const prOnLaterErr = checkTraceability({
      requirements: ['FR-M6-01'],
      groups: { m6: { 'FR-M6-01': { status: 'later', phase: 'GĐ3', pr: '06c' } } },
      casesOf,
    });
    assert.deepEqual(ruleIds(prOnLaterErr), [{ rule: 'shape', id: 'FR-M6-01' }]);

    const summary = summarize({
      m1: { 'FR-M1-01': { status: 'later', phase: 'GĐ3' } },
    });
    assert.deepEqual(summary, [{ group: 'm1', met: 0, gap: 0, later: 1 }]);
    assert.equal(Object.hasOwn(summary[0], 'pending'), false);

    const workDir = mkdtempSync(path.join(os.tmpdir(), 'vpm-trace-06c-report-'));
    try {
      const { specFile, dataDir } = createMinimalCliRepo(workDir);
      writeFileSync(
        specFile,
        ['| FR-M1-01 | Yêu cầu M1 | P1 |', '| FR-M2-01 | Yêu cầu M2 | P1 |'].join('\n') + '\n',
      );
      writeFileSync(
        path.join(dataDir, 'm1.json'),
        JSON.stringify(
          {
            'FR-M1-01': {
              status: 'due',
              conditions: [
                {
                  id: 'FR-M1-01.ok1',
                  text: 'Ca thật 1',
                  tests: [{ file: 'real.test.ts', title: 'real test' }],
                },
                {
                  id: 'FR-M1-01.ok2',
                  text: 'Ca thật 2',
                  tests: [{ file: 'real.test.ts', title: 'real test' }],
                },
                { id: 'FR-M1-01.gap', text: 'Chưa có ca M1', gap: '#390' },
                { id: 'FR-M1-01.later', text: 'Để sau M1', later: 'GĐ3' },
              ],
            },
          },
          null,
          2,
        ),
      );
      writeFileSync(
        path.join(dataDir, 'm2.json'),
        JSON.stringify(
          {
            'FR-M2-01': {
              status: 'due',
              conditions: [
                { id: 'FR-M2-01.gap1', text: 'Chưa có ca M2a', gap: '#390' },
                { id: 'FR-M2-01.gap2', text: 'Chưa có ca M2b', gap: '#390' },
                { id: 'FR-M2-01.later', text: 'Để sau M2', later: 'GĐ4' },
              ],
            },
          },
          null,
          2,
        ),
      );
      const report = runCli(['--report', '--spec', specFile, '--dir', dataDir], workDir);
      assert.equal(report.status, 0);
      assert.equal(report.stderr.trim(), '');
      assert.equal(
        report.stdout.replace(/\r\n/g, '\n'),
        [
          'Nhóm   | Đạt | Thiếu | Sau',
          '-------|-----|-------|----',
          'm1     |   2 |     1 |   1',
          'm2     |   0 |     2 |   1',
          '-------|-----|-------|----',
          'Tổng   |   2 |     3 |   2',
          '',
          'Danh sách gap (3):',
          '- FR-M1-01.gap (#390): Chưa có ca M1',
          '- FR-M2-01.gap1 (#390): Chưa có ca M2a',
          '- FR-M2-01.gap2 (#390): Chưa có ca M2b',
          '',
        ].join('\n'),
      );
    } finally {
      rmSync(workDir, { recursive: true, force: true });
    }
  });
});
