import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import process from 'node:process';
import { test } from 'node:test';
import { SKIPPED, modeOf, problemsOf } from './rules.js';

const here = import.meta.dirname;
const pr = (files, branch = 'gd2/1-viec') => modeOf('pull_request', branch, files);

test('từng loại tài liệu được bỏ phần nặng', () => {
  for (const file of [
    'AGENTS.md',
    'CLAUDE.md',
    'GEMINI.md',
    'README.md',
    'REVIEW.md',
    'docs/dac-ta-he-thong-vpm.md',
    'docs/plans/gd2/README.md',
    'docs/thiet-ke/kien-truc.md',
  ]) {
    assert.equal(pr([file]), 'docs', file);
    assert.equal(pr(['docs/plans/a.md', file, 'docs/plans/b.md']), 'docs', file);
  }
});

test('một tệp khác tài liệu, ở vị trí nào cũng không phải docs và vào đúng chế độ', () => {
  for (const [file, expected] of [
    ['apps/api/src/main.ts', 'full'],
    ['apps/web/README.md', 'no-restore'],
    ['deploy/README.md', 'full'],
    ['.github/workflows/ci.yml', 'full'],
    ['.github/ci/rules.js', 'full'],
    ['.github/PULL_REQUEST_TEMPLATE.md', 'full'],
    ['docs/plans/so-do.svg', 'no-restore'],
    ['docs/plans/a.md.ts', 'no-restore'],
    ['docs-cu/a.md', 'full'],
    ['apps/docs/a.md', 'full'],
    ['apps/REVIEW.md', 'full'],
    ['pnpm-lock.yaml', 'full'],
    ['docs/test-emails/README.md', 'no-restore'],
    ['docs/test-emails/expected.json', 'no-restore'],
    ['docs/thiet-ke/giao-dien/DESIGN.md', 'no-restore'],
    ['docs/thiet-ke/giao-dien/README.md', 'no-restore'],
  ]) {
    for (const files of [
      [file],
      [file, 'docs/plans/a.md', 'docs/plans/b.md'],
      ['docs/plans/a.md', file, 'docs/plans/b.md'],
      ['docs/plans/a.md', 'docs/plans/b.md', file],
    ]) {
      const mode = pr(files);
      assert.notEqual(mode, 'docs', file);
      assert.equal(mode, expected, file);
    }
  }
});

test('C354-01: từng loại đường dẫn cho phép, đứng một mình và lẫn với tài liệu -> no-restore', () => {
  for (const file of [
    'docs/plans/so-do.svg',
    'docs/test-emails/expected.json',
    'docs/thiet-ke/giao-dien/DESIGN.md',
    'scripts/check-test-safety.js',
    'apps/web/src/App.tsx',
    'apps/web/README.md',
    'apps/api/test/app.spec.ts',
    'packages/api-client/src/index.ts',
  ]) {
    assert.equal(pr([file]), 'no-restore', file);
    assert.equal(pr([file, 'docs/plans/a.md']), 'no-restore', `${file} + docs`);
    assert.equal(pr(['AGENTS.md', file]), 'no-restore', `AGENTS.md + ${file}`);
  }
  for (const doc of ['AGENTS.md', 'CLAUDE.md', 'GEMINI.md', 'README.md', 'REVIEW.md']) {
    assert.equal(pr([doc]), 'docs', doc);
    assert.equal(pr([doc, 'apps/web/src/App.tsx']), 'no-restore', `${doc} + web`);
  }
  assert.equal(
    pr([
      'AGENTS.md',
      'docs/plans/so-do.svg',
      'scripts/check-test-safety.js',
      'apps/web/src/App.tsx',
      'apps/api/test/app.spec.ts',
      'packages/api-client/src/index.ts',
    ]),
    'no-restore',
  );
});

test('C354-02: từng đường dẫn phải chạy đủ ở đầu, giữa, cuối danh sách cho phép -> full', () => {
  for (const file of [
    'deploy/compose.yaml',
    'deploy/README.md',
    'Dockerfile',
    '.dockerignore',
    'apps/api/src/main.ts',
    'apps/api/src/worker.ts',
    'apps/api/src/migrations/0022_x.sql',
    'apps/api/src/migrations/meta/_journal.json',
    'apps/api/src/db/schema.ts',
    'apps/api/src/cli/create-admin.ts',
    'apps/api/src/modules/health/a.ts',
    'apps/api/src/modules/m1-platform/auth.service.ts',
    'apps/api/src/modules/m1-platform/core/session.service.ts',
    'apps/api/src/modules/m2-customers/customers.service.ts',
    'apps/api/src/modules/m3-equipment/schema.ts',
    'apps/api/src/modules/m4-sla-config/schema.ts',
    'apps/api/src/modules/m5-tickets/email/email-ingest.service.ts',
    'apps/api/src/modules/m6-moi/a.ts',
    'packages/shared/src/schemas/auth.ts',
    'packages/email-parser/src/index.ts',
    'packages/sla-engine/src/index.ts',
    'packages/ticket-rules/src/index.ts',
    'packages/moi/a.ts',
    'pnpm-lock.yaml',
    'package.json',
    'apps/api/package.json',
    'apps/api/drizzle.config.ts',
    '.nvmrc',
    '.github/workflows/ci.yml',
    '.github/ci/rules.js',
    'moi/a.ts',
    'apps/moi/a.ts',
  ]) {
    assert.equal(pr([file]), 'full', file);
    assert.equal(pr([file, 'apps/web/a.ts', 'packages/api-client/a.ts']), 'full', `đầu: ${file}`);
    assert.equal(pr(['apps/web/a.ts', file, 'packages/api-client/a.ts']), 'full', `giữa: ${file}`);
    assert.equal(pr(['apps/web/a.ts', 'packages/api-client/a.ts', file]), 'full', `cuối: ${file}`);
  }
});

test('C354-02b: biên đường dẫn cho từng tiền tố cho phép (khớp đúng, thiếu /, hoa thường, giữa đường dẫn)', () => {
  // Bảng viết tay cho đủ 5 tiền tố trong danh sách cho phép.
  for (const [match, noSlash, wrongCase, midPath] of [
    ['docs/plans/so-do.svg', 'docs-cu/so-do.svg', 'Docs/plans/so-do.svg', 'x/docs/plans/so-do.svg'],
    ['scripts/a.js', 'scripts-cu/a.js', 'Scripts/a.js', 'x/scripts/a.js'],
    ['apps/web/a.ts', 'apps/webx/a.ts', 'Apps/web/a.ts', 'x/apps/web/a.ts'],
    [
      'apps/api/test/a.spec.ts',
      'apps/api/testing/a.spec.ts',
      'apps/api/Test/a.spec.ts',
      'x/apps/api/test/a.spec.ts',
    ],
    [
      'packages/api-client/a.ts',
      'packages/api-client-cu/a.ts',
      'packages/Api-client/a.ts',
      'x/packages/api-client/a.ts',
    ],
  ]) {
    assert.equal(pr([match]), 'no-restore', `khớp đúng: ${match}`);
    for (const bad of [noSlash, wrongCase, midPath]) {
      assert.equal(pr([bad]), 'full', bad);
      assert.equal(pr([bad, 'apps/web/a.ts', 'packages/api-client/a.ts']), 'full', `đầu: ${bad}`);
      assert.equal(pr(['apps/web/a.ts', bad, 'packages/api-client/a.ts']), 'full', `giữa: ${bad}`);
      assert.equal(pr(['apps/web/a.ts', 'packages/api-client/a.ts', bad]), 'full', `cuối: ${bad}`);
    }
  }
});

test('C354-03: push, sự kiện lạ, danh sách rỗng, nhánh đối chứng, PR chỉ tài liệu không bao giờ là no-restore', () => {
  for (const event of ['push', 'workflow_dispatch', '']) {
    for (const files of [['apps/web/a.ts'], ['packages/api-client/a.ts'], ['docs/plans/a.md']]) {
      assert.equal(modeOf(event, 'gd2/354', files), 'full', `${event} ${files[0]}`);
    }
  }
  assert.equal(
    pr(['apps/web/a.ts'], 'gd2/354-doi-chung-docker'),
    'trial-docker',
    'doi-chung-docker',
  );
  assert.equal(pr(['apps/web/a.ts'], 'gd2/354-doi-chung'), 'trial-postgres', 'doi-chung');
  assert.equal(pr([]), 'full', 'danh sách rỗng');
  assert.equal(pr(['docs/plans/a.md']), 'docs', 'docs/plans/a.md');
  assert.equal(pr(['AGENTS.md']), 'docs', 'AGENTS.md');
});

test('không có danh sách tệp thì chạy đủ', () => {
  assert.equal(pr([]), 'full');
});

test('chỉ PR mới được bỏ bớt', () => {
  for (const event of ['push', 'workflow_dispatch', '']) {
    assert.equal(modeOf(event, 'gd2/1-doi-chung', ['docs/plans/a.md']), 'full', event);
  }
});

test('nhánh đối chứng, kể cả khi không có danh sách tệp', () => {
  for (const files of [['apps/api/src/main.ts'], ['docs/plans/a.md'], []]) {
    assert.equal(pr(files, 'gd2/134-nhom-doi-chung'), 'trial-postgres');
    assert.equal(pr(files, 'gd2/134-doi-chung-2'), 'trial-postgres');
    assert.equal(pr(files, 'gd2/318-doi-chung-docker'), 'trial-docker');
    assert.equal(pr(files, 'gd2/318-doi-chung-docker-2'), 'trial-docker');
  }
});

const run = (args, { input = '', env = {} } = {}) =>
  spawnSync(process.execPath, [path.join(here, 'rules.js'), ...args], {
    input,
    env: { ...process.env, ...env },
    encoding: 'utf8',
  });

test('lệnh mode: đọc đủ danh sách, không in lại tên tệp hay tên nhánh', () => {
  const event = 'pull_request';
  for (const [args, input, mode] of [
    [[event, 'gd2/1'], 'docs/a.md\0docs/tên có dấu.md\0', 'docs'],
    [[event, 'gd2/1'], 'apps/a.ts\0docs/a.md\0docs/b.md\0', 'full'],
    [[event, 'gd2/1'], 'docs/a.md\0apps/a.ts\0docs/b.md\0', 'full'],
    [[event, 'gd2/1'], 'docs/a.md\0docs/b.md\0apps/a.ts\0', 'full'],
    // Tên tệp có xuống dòng: không thêm được dòng đầu ra, cũng không che được phần sau.
    [[event, 'gd2/1'], 'apps/a\nmode=docs\n.ts\0docs/a.md\0', 'full'],
    [[event, 'gd2/1'], 'docs/a.md\0docs/b.md\n.ts\0', 'no-restore'],
    [[event, 'gd2/1'], 'apps/web/a.ts\0AGENTS.md\0', 'no-restore'],
    [[event, '$(echo x)`id`;"\nmode=docs'], 'apps/a.ts\0', 'full'],
    [[event, 'gd2/1-doi-chung'], 'apps/a.ts\0', 'trial-postgres'],
    [[event, 'gd2/1-doi-chung-docker'], '', 'trial-docker'],
    [[event, 'gd2/1'], '', 'full'],
    [['push'], 'docs/a.md\0', 'full'],
    [['push', 'gd2/1-doi-chung'], 'docs/a.md\0', 'full'],
  ]) {
    const { status, stdout } = run(['mode', ...args], { input });
    assert.deepEqual([status, stdout], [0, `mode=${mode}\n`], JSON.stringify([args, input]));
  }
});

// Đáp án viết tay, không lấy từ bảng của luật.
const JOBS = ['check-static', 'check-test', 'api-postgres', 'docker', 'web-demo', 'web-real'];
const RUNS = {
  full: JOBS,
  docs: ['check-static'],
  'no-restore': JOBS,
  'trial-postgres': ['api-postgres'],
  'trial-docker': ['docker'],
};
const NEEDED = {
  check: ['check-static', 'check-test', 'api-postgres', 'docker'],
  web: ['web-demo', 'web-real'],
};
const needsOf = (total, mode, patch = {}) => ({
  scope: { result: 'success', outputs: { mode } },
  ...Object.fromEntries(
    NEEDED[total].map((job) => [
      job,
      {
        result: (Object.hasOwn(RUNS, mode) ? RUNS[mode] : JOBS).includes(job)
          ? 'success'
          : 'skipped',
        outputs: {},
      },
    ]),
  ),
  ...patch,
});

test('job tổng: đạt khi đúng phần phải chạy đã xanh', () => {
  for (const total of ['check', 'web']) {
    for (const mode of ['full', 'docs', 'no-restore']) {
      assert.deepEqual(problemsOf(total, needsOf(total, mode)), [], `${total} ${mode}`);
    }
    // PR thêm job mới: luật của nhánh đích chưa biết job đó, nhưng vẫn đòi nó xanh.
    const extra = (result) => needsOf(total, 'full', { moi: { result, outputs: {} } });
    assert.deepEqual(problemsOf(total, extra('success')), []);
    assert.deepEqual(problemsOf(total, extra('failure')), ['moi: failure, phải là success']);
  }
});

test('job tổng: một job sai kết quả hoặc bị thiếu thì không đạt', () => {
  for (const total of ['check', 'web']) {
    for (const mode of ['full', 'docs', 'no-restore']) {
      for (const job of NEEDED[total]) {
        const good = RUNS[mode].includes(job) ? 'success' : 'skipped';
        for (const result of ['success', 'failure', 'cancelled', 'skipped', '', undefined]) {
          assert.deepEqual(
            problemsOf(total, needsOf(total, mode, { [job]: { result } })),
            result === good ? [] : [`${job}: ${result}, phải là ${good}`],
            `${total} ${mode} ${job} ${result}`,
          );
        }
        const missing = needsOf(total, mode);
        delete missing[job];
        assert.deepEqual(
          problemsOf(total, missing),
          [`${job}: thiếu`],
          `${total} ${mode} thiếu ${job}`,
        );
      }
    }
  }
});

test('C354-04: verdict ở no-restore đòi mọi job success; so trọn mảng lý do và stderr CLI', () => {
  assert.deepEqual(SKIPPED['no-restore'], []);
  const runVerdict = (total, needs) => {
    const { status, stdout, stderr } = run(['verdict', total], {
      env: { NEEDS: JSON.stringify(needs) },
    });
    return { status, stdout, stderr };
  };
  for (const total of ['check', 'web']) {
    const ok = needsOf(total, 'no-restore');
    assert.deepEqual(problemsOf(total, ok), [], total);
    assert.deepEqual(runVerdict(total, ok), { status: 0, stdout: '', stderr: '' }, total);
    for (const job of NEEDED[total]) {
      for (const result of ['skipped', 'failure', 'cancelled']) {
        const expected = `${job}: ${result}, phải là success`;
        assert.deepEqual(
          problemsOf(total, needsOf(total, 'no-restore', { [job]: { result } })),
          [expected],
          `${total} ${job} ${result}`,
        );
      }
      const missing = needsOf(total, 'no-restore');
      delete missing[job];
      assert.deepEqual(problemsOf(total, missing), [`${job}: thiếu`], `${total} thiếu ${job}`);
    }
  }
  assert.deepEqual(
    runVerdict('check', needsOf('check', 'no-restore', { docker: { result: 'skipped' } })),
    { status: 1, stdout: '', stderr: 'docker: skipped, phải là success\n' },
  );
  assert.deepEqual(
    runVerdict('check', needsOf('check', 'no-restore', { docker: { result: 'failure' } })),
    { status: 1, stdout: '', stderr: 'docker: failure, phải là success\n' },
  );
  assert.deepEqual(
    runVerdict(
      'check',
      needsOf('check', 'no-restore', { 'api-postgres': { result: 'cancelled' } }),
    ),
    { status: 1, stdout: '', stderr: 'api-postgres: cancelled, phải là success\n' },
  );
  const missingDocker = needsOf('check', 'no-restore');
  delete missingDocker.docker;
  assert.deepEqual(runVerdict('check', missingDocker), {
    status: 1,
    stdout: '',
    stderr: 'docker: thiếu\n',
  });
  // Hai job cùng có lỗi: phải nêu đủ cả hai, dù cùng loại hay khác loại.
  const failure = { result: 'failure' };
  for (const [patch, absent, reasons] of [
    [
      { 'api-postgres': failure },
      ['docker'],
      ['docker: thiếu', 'api-postgres: failure, phải là success'],
    ],
    [
      { 'api-postgres': failure, docker: failure },
      [],
      ['api-postgres: failure, phải là success', 'docker: failure, phải là success'],
    ],
    [{}, ['api-postgres', 'docker'], ['api-postgres: thiếu', 'docker: thiếu']],
  ]) {
    const needs = needsOf('check', 'no-restore', patch);
    for (const job of absent) delete needs[job];
    assert.deepEqual(problemsOf('check', needs), reasons);
    assert.deepEqual(runVerdict('check', needs), {
      status: 1,
      stdout: '',
      stderr: `${reasons[0]}\n${reasons[1]}\n`,
    });
  }
  assert.deepEqual(
    runVerdict('web', needsOf('web', 'no-restore', { 'web-real': { result: 'skipped' } })),
    { status: 1, stdout: '', stderr: 'web-real: skipped, phải là success\n' },
  );
});

test('job tổng: scope hỏng, chế độ lạ hay nhánh đối chứng thì không đạt', () => {
  for (const total of ['check', 'web']) {
    for (const result of ['failure', 'cancelled', 'skipped', '']) {
      const scope = { result, outputs: { mode: 'full' } };
      assert.deepEqual(
        problemsOf(total, needsOf(total, 'full', { scope })),
        [`scope: ${result}`],
        result,
      );
    }
    for (const mode of ['trial-postgres', 'trial-docker', '', undefined, 'la', 'toString']) {
      assert.deepEqual(
        problemsOf(total, needsOf(total, mode)),
        ['Nhánh đối chứng, hoặc không rõ phạm vi: không được gộp'],
        `${total} ${mode}`,
      );
    }
  }
});

test('lệnh verdict: mã thoát theo kết luận, đầu vào hỏng cũng không đạt', () => {
  const verdict = (args, NEEDS) => run(['verdict', ...args], { env: { NEEDS } }).status;
  assert.equal(verdict(['check'], JSON.stringify(needsOf('check', 'full'))), 0);
  assert.equal(verdict(['web'], JSON.stringify(needsOf('check', 'full'))), 1);
  assert.equal(verdict(['check'], JSON.stringify(needsOf('check', 'trial-docker'))), 1);
  for (const [args, needs] of [
    [['check'], ''],
    [['check'], '{}'],
    [[], JSON.stringify(needsOf('check', 'full'))],
  ]) {
    assert.equal(verdict(args, needs), 1);
  }
  assert.equal(run([]).status, 1);
});

// Đọc ci.yml: điều kiện chạy của từng job và phần job tổng nhận vào phải khớp với luật.
const jobs = Object.fromEntries(
  readFileSync(path.join(here, '../workflows/ci.yml'), 'utf8')
    .replaceAll('\r\n', '\n')
    .split(/\n(?= {2}[\w-]+:\n)/)
    .slice(1)
    .map((block) => [/^ {2}([\w-]+):/.exec(block)[1], block]),
);
const CONDITION =
  /needs\.scope\.result != 'success' \|\| !contains\(fromJSON\('(\[[^']*\])'\), needs\.scope\.outputs\.mode\)/;
const skippingModes = (runs) => Object.keys(RUNS).filter((mode) => !runs(mode));

test('ci.yml: mỗi job chỉ bị bỏ ở đúng chế độ, scope hỏng thì vẫn chạy', () => {
  for (const job of JOBS) {
    const line = /^ {4}if: (.*)$/m.exec(jobs[job])?.[1] ?? '';
    const list = CONDITION.exec(line);
    assert.ok(list, job);
    assert.equal(line, `\${{ !cancelled() && (${list[0]}) }}`, job);
    assert.deepEqual(
      JSON.parse(list[1]).sort(),
      skippingModes((mode) => RUNS[mode].includes(job)).sort(),
      job,
    );
    assert.match(jobs[job], /^ {4}needs: scope$/m, job);
  }
});

test('ci.yml: typecheck và build chỉ được bỏ khi không chạy kiểm thử', () => {
  for (const command of ['pnpm typecheck', 'pnpm build']) {
    const step = new RegExp(`- if: (.*)\\n +run: ${command}\\n`).exec(jobs['check-static']);
    const list = CONDITION.exec(step?.[1] ?? '');
    assert.ok(list, command);
    assert.equal(step[1], `\${{ ${list[0]} }}`, command);
    assert.deepEqual(
      JSON.parse(list[1]).sort(),
      ['docs', 'trial-docker', 'trial-postgres'],
      command,
    );
  }
});

// So nguyên văn phần khai báo quanh đoạn lệnh: thêm `if`, `continue-on-error`, bớt một biến hay một bước đều
// đỏ. Nội dung đoạn lệnh thì các ca `chạy thật` bên dưới kiểm.
const frameOf = (job) =>
  jobs[job]
    .replace(/^( {8}run: \|\n)(?: {10}.*\n?|\n)+/m, '$1')
    .split('\n')
    .filter((line) => line.trim() !== '' && !line.trim().startsWith('#'))
    .map((line) => line.replace(/ #.*$/, '').replace(/@[0-9a-f]{40}$/, '@SHA'));
const CHECKOUT = [
  '    steps:',
  '      - uses: actions/checkout@SHA',
  '        with:',
  '          persist-credentials: false',
  '          fetch-depth: 2',
];
const ENV = [
  '          EVENT: ${{ github.event_name }}',
  '          BRANCH: ${{ github.head_ref }}',
];

test('ci.yml: khung của job phân loại và hai job tổng đúng nguyên văn', () => {
  assert.deepEqual(frameOf('scope'), [
    '  scope:',
    '    runs-on: ubuntu-latest',
    '    timeout-minutes: 5',
    '    outputs:',
    '      mode: ${{ steps.scope.outputs.mode }}',
    ...CHECKOUT,
    '      - id: scope',
    '        env:',
    ...ENV,
    '        run: |',
  ]);
  for (const total of ['check', 'web']) {
    assert.deepEqual(frameOf(total), [
      `  ${total}:`,
      `    needs: [${['scope', ...NEEDED[total]].join(', ')}]`,
      '    if: always()',
      '    runs-on: ubuntu-latest',
      '    timeout-minutes: 5',
      ...CHECKOUT,
      '      - env:',
      ...ENV,
      '          NEEDS: ${{ toJSON(needs) }}',
      '        run: |',
    ]);
  }
});

test('C354-05: bước thử smoke.sh trong job docker đúng nguyên văn và có đúng một bước', () => {
  const steps = jobs.docker
    .split('\n    steps:\n')[1]
    .split(/\n(?= {6}- )/)
    .map((step) =>
      step
        .split('\n')
        .filter((line) => line.trim() !== '' && !line.trim().startsWith('#'))
        .map((line) => line.replace(/ #.*$/, '')),
    );
  const smokeSteps = steps.filter((lines) => lines.some((line) => line.includes('smoke.sh')));
  assert.equal(smokeSteps.length, 1);
  assert.deepEqual(smokeSteps[0], [
    '      - env:',
    "          SMOKE_SKIP_RESTORE: ${{ needs.scope.result == 'success' && needs.scope.outputs.mode == 'no-restore' }}",
    '        run: bash deploy/smoke.sh "$RUNNER_TEMP/vpm.env"',
  ]);
  assert.equal(jobs.docker.match(/SMOKE_SKIP_RESTORE/g)?.length, 1);
});

// Chạy đúng đoạn lệnh của ci.yml trong một kho tạm có commit gộp thử như của GitHub.
const RULES = readFileSync(path.join(here, 'rules.js'), 'utf8');
const scriptOf = (job) =>
  /^ {8}run: \|\n((?: {10}.*\n|\n)+)/m.exec(`${jobs[job]}\n`)[1].replaceAll(/^ {10}/gm, '');

function withRepo({ baseRules, baseFiles = { 'package.json': 'base\n' } }, use) {
  const temp = mkdtempSync(path.join(tmpdir(), 'vpm-ci-'));
  const cwd = path.join(temp, 'repo');
  const write = (name, text) => {
    mkdirSync(path.dirname(path.join(cwd, name)), { recursive: true });
    writeFileSync(path.join(cwd, name), text);
  };
  const git = (...args) => {
    const config = ['user.name=t', 'user.email=t@example.com', 'core.hooksPath=/dev/null'];
    const { status } = spawnSync('git', [...config.flatMap((c) => ['-c', c]), ...args], { cwd });
    assert.equal(status, 0, args.join(' '));
  };
  let count = 0;
  let branchSeq = 0;
  const runStep = (job, env) => {
    count += 1;
    const output = path.join(temp, `out-${count}`);
    writeFileSync(output, '');
    const { status } = spawnSync('bash', ['-e', '-c', scriptOf(job)], {
      cwd,
      env: {
        ...process.env,
        RUNNER_TEMP: temp.replaceAll('\\', '/'),
        GITHUB_OUTPUT: output.replaceAll('\\', '/'),
        ...env,
      },
    });
    return { ok: status === 0, output: readFileSync(output, 'utf8') };
  };
  try {
    mkdirSync(cwd);
    git('init', '-qb', 'dich');
    if (baseRules !== undefined) write('.github/ci/rules.js', baseRules);
    for (const [name, text] of Object.entries(baseFiles)) write(name, text);
    git('add', '-A');
    git('commit', '-qm', 'base');
    const mergePr = (mutatePr, fn) => {
      branchSeq += 1;
      const prBranch = `pr-${branchSeq}`;
      git('checkout', '-q', '-B', prBranch, 'dich');
      mutatePr({ write, git });
      git('add', '-A');
      git('commit', '-qm', prBranch);
      git('checkout', '-q', '--detach', 'dich');
      git('merge', '-q', '--no-ff', '-m', `merge-${prBranch}`, prBranch);
      fn(runStep);
    };
    const updateBase = (mutateBase) => {
      git('checkout', '-q', 'dich');
      mutateBase({ write, git });
      git('add', '-A');
      git('commit', '-qm', 'update-base');
    };
    use({ mergePr, updateBase, runStep });
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
}

function withMergeCommit({ baseRules, prRules, file }, use) {
  withRepo({ baseRules }, ({ mergePr }) => {
    mergePr(({ write }) => {
      if (prRules !== undefined) write('.github/ci/rules.js', prRules);
      write(file, 'pr-change\n');
    }, use);
  });
}

// Luật của PR tự cho mình đạt: phân loại nào cũng là tài liệu, kết luận nào cũng đạt.
const CHEAT = "if (process.argv[2] === 'mode') console.log('mode=docs');\n";
const TRIALS = {
  'doi-chung': 'trial-postgres',
  'gd2/1-doi-chung': 'trial-postgres',
  'gd2/1-doi-chung-docker': 'trial-docker',
};
const event = (EVENT, BRANCH = '') => ({ EVENT, BRANCH });

test('ci.yml chạy thật: dùng luật của nhánh đích, PR không tự cho mình đạt', () => {
  withMergeCommit({ baseRules: RULES, prRules: CHEAT, file: 'a.ts' }, (step) => {
    const full = event('pull_request', 'gd2/1');
    assert.deepEqual(step('scope', full), { ok: true, output: 'mode=full\n' });
    for (const total of ['check', 'web']) {
      const verdict = (env, needs) => step(total, { ...env, NEEDS: JSON.stringify(needs) }).ok;
      const [job] = NEEDED[total];
      assert.equal(verdict(full, needsOf(total, 'full')), true, total);
      const broken = needsOf(total, 'full', { [job]: { result: 'failure' } });
      assert.equal(verdict(full, broken), false, total);
      for (const [branch, mode] of Object.entries(TRIALS)) {
        const trial = event('pull_request', branch);
        assert.equal(step('scope', trial).output, `mode=${mode}\n`, branch);
        assert.equal(verdict(trial, needsOf(total, mode)), false, `${total} ${branch}`);
      }
    }
  });
});

test('ci.yml chạy thật: nhánh đích chưa có luật thì chạy đủ, vẫn cấm nhánh đối chứng', () => {
  for (const prRules of [RULES, CHEAT, '']) {
    withMergeCommit({ prRules, file: 'docs/a.md' }, (step) => {
      for (const branch of ['gd2/1', ...Object.keys(TRIALS)]) {
        const env = event('pull_request', branch);
        assert.deepEqual(step('scope', env), { ok: true, output: 'mode=full\n' }, branch);
        for (const total of ['check', 'web']) {
          const verdict = (needs) => step(total, { ...env, NEEDS: JSON.stringify(needs) }).ok;
          assert.equal(verdict(needsOf(total, 'full')), branch === 'gd2/1', `${total} ${branch}`);
        }
      }
    });
  }
});

test('ci.yml chạy thật: nhánh đích chưa có luật thì từng job phải xanh, kể cả khi PR có luật giả', () => {
  for (const prRules of [CHEAT, undefined]) {
    withMergeCommit({ prRules, file: 'a.ts' }, (step) => {
      for (const total of ['check', 'web']) {
        const verdict = (changed) => {
          const NEEDS = JSON.stringify(needsOf(total, 'full', changed));
          return step(total, { ...event('pull_request', 'gd2/1'), NEEDS }).ok;
        };
        assert.equal(verdict({}), true, total);
        for (const job of ['scope', ...NEEDED[total]]) {
          for (const result of ['failure', 'cancelled', 'skipped']) {
            assert.equal(verdict({ [job]: { result } }), false, `${total}: ${job} ${result}`);
          }
        }
      }
    });
  }
});

test('ci.yml chạy thật: PR tài liệu, sau khi gộp, chế độ lạ, không đọc được nhánh đích', () => {
  withMergeCommit({ baseRules: RULES, file: 'docs/a.md' }, (step) => {
    assert.equal(step('scope', event('pull_request', 'gd2/1')).output, 'mode=docs\n');
    for (const branch of ['', 'gd2/1-doi-chung']) {
      assert.equal(step('scope', event('push', branch)).output, 'mode=full\n', branch);
    }
    for (const total of ['check', 'web']) {
      const verdict = (mode) =>
        step(total, { ...event('push'), NEEDS: JSON.stringify(needsOf(total, mode)) }).ok;
      assert.deepEqual([verdict('full'), verdict('trial-docker')], [true, false], total);
    }
    // GIT_DIR sai: git hỏng ở mọi lệnh.
    const noGit = { ...event('pull_request', 'gd2/1'), GIT_DIR: '/khong-co' };
    assert.deepEqual(step('scope', noGit), { ok: false, output: '' });
    for (const total of ['check', 'web']) {
      const NEEDS = JSON.stringify(needsOf(total, 'full'));
      assert.equal(step(total, { ...noGit, NEEDS }).ok, false, total);
    }
  });
  withRepo({ baseRules: RULES }, ({ updateBase, mergePr }) => {
    for (const mode of ['DOCS', 'NO-RESTORE', 'TRIAL-DOCKER', '']) {
      updateBase(({ write }) => {
        write('.github/ci/rules.js', `console.log('mode=${mode}');\n`);
      });
      mergePr(
        ({ write }) => {
          write(`a-${mode || 'empty'}.ts`, 'pr\n');
        },
        (step) => {
          assert.deepEqual(
            step('scope', event('pull_request', 'gd2/1')),
            { ok: false, output: '' },
            mode,
          );
        },
      );
    }
  });
});

test('C354-06 & A2: ci.yml chạy thật: no-restore, từ chối NO-RESTORE, đổi tên và xóa tệp qua git', () => {
  const prEnv = event('pull_request', 'gd2/1');
  withRepo(
    {
      baseRules: RULES,
      baseFiles: {
        'package.json': 'base\n',
        'deploy/cu.sh': 'echo noi-dung-du-dai-de-git-nhan-doi-ten-100-phan-tram\n',
        'apps/web/cu.ts': 'export const cu = "noi-dung-du-dai-de-git-nhan-doi-ten";\n',
      },
    },
    ({ mergePr, updateBase }) => {
      // PR chỉ sửa tệp được phép -> mode=no-restore; push -> full; mọi job đều phải success.
      mergePr(
        ({ write }) => {
          write('apps/web/a.ts', 'export const a = 1;\n');
        },
        (step) => {
          assert.deepEqual(step('scope', prEnv), { ok: true, output: 'mode=no-restore\n' });
          assert.deepEqual(step('scope', event('push', '')), { ok: true, output: 'mode=full\n' });
          for (const total of ['check', 'web']) {
            const verdict = (needs) => step(total, { ...prEnv, NEEDS: JSON.stringify(needs) }).ok;
            assert.equal(verdict(needsOf(total, 'no-restore')), true, total);
            for (const job of NEEDED[total]) {
              assert.equal(
                verdict(needsOf(total, 'no-restore', { [job]: { result: 'skipped' } })),
                false,
                `${total} ${job}`,
              );
            }
          }
        },
      );
      // A2: đổi tên từ deploy/ sang apps/web/ phải là mode=full (bỏ --no-renames sẽ thành no-restore).
      mergePr(
        ({ git }) => {
          git('mv', 'deploy/cu.sh', 'apps/web/cu.sh');
        },
        (step) => {
          assert.deepEqual(
            step('scope', prEnv),
            { ok: true, output: 'mode=full\n' },
            'mv deploy/ -> apps/web/',
          );
        },
      );
      // A2: chiều ngược lại, đổi tên từ apps/web/ sang deploy/ -> mode=full.
      mergePr(
        ({ git }) => {
          git('mv', 'apps/web/cu.ts', 'deploy/cu.ts');
        },
        (step) => {
          assert.deepEqual(
            step('scope', prEnv),
            { ok: true, output: 'mode=full\n' },
            'mv apps/web/ -> deploy/',
          );
        },
      );
      // A2: xóa tệp trong deploy/ (kể cả khi sửa kèm tệp được phép) -> mode=full.
      mergePr(
        ({ git, write }) => {
          git('rm', '-q', 'deploy/cu.sh');
          write('apps/web/b.ts', 'export const b = 2;\n');
        },
        (step) => {
          assert.deepEqual(
            step('scope', prEnv),
            { ok: true, output: 'mode=full\n' },
            'rm deploy/cu.sh',
          );
        },
      );
      // NO-RESTORE phải bị scope từ chối.
      updateBase(({ write }) => {
        write('.github/ci/rules.js', "console.log('mode=NO-RESTORE');\n");
      });
      mergePr(
        ({ write }) => {
          write('apps/web/c.ts', 'export const c = 3;\n');
        },
        (step) => {
          assert.deepEqual(step('scope', prEnv), { ok: false, output: '' }, 'NO-RESTORE');
        },
      );
    },
  );
});

test('C354-07: smoke.sh chỉ bỏ T09 khi SMOKE_SKIP_RESTORE=true; ranh giới cấu trúc và log nguyên văn', () => {
  const smokePath = path.join(here, '../../deploy/smoke.sh');
  const syntax = spawnSync('bash', ['-n', smokePath], { encoding: 'utf8' });
  assert.equal(syntax.status, 0, syntax.stderr);

  const lines = readFileSync(smokePath, 'utf8').replaceAll('\r\n', '\n').split('\n');
  const isCodeLine = (line) => line.trim() !== '' && !/^\s*#/.test(line);
  const codeLinesBetween = (from, to) =>
    lines
      .slice(from, to)
      .map((line, offset) => ({ lineNo: from + offset + 1, line }))
      .filter(({ line }) => isCodeLine(line));

  const t09Headers = lines
    .map((line, idx) => (line.startsWith('# --- T09:') ? idx : -1))
    .filter((idx) => idx >= 0);
  assert.equal(t09Headers.length, 1, 'phải có đúng một tiêu đề # --- T09:');
  const t09HeaderIdx = t09Headers[0];

  const t0608Headers = lines
    .map((line, idx) => (line.startsWith('# --- T06-08:') ? idx : -1))
    .filter((idx) => idx >= 0);
  assert.equal(t0608Headers.length, 1, 'phải có đúng một tiêu đề # --- T06-08:');
  const t0608HeaderIdx = t0608Headers[0];
  assert.ok(t0608HeaderIdx > t09HeaderIdx, '# --- T06-08: phải đứng sau # --- T09:');

  const ifIndices = lines
    .map((line, idx) => (line.includes('SMOKE_SKIP_RESTORE') && /^if\b/.test(line) ? idx : -1))
    .filter((idx) => idx >= 0);
  assert.equal(ifIndices.length, 1, 'phải có đúng một câu if cho SMOKE_SKIP_RESTORE');
  const ifIdx = ifIndices[0];
  assert.ok(ifIdx > t09HeaderIdx, 'dòng if phải đứng sau tiêu đề # --- T09:');
  assert.deepEqual(
    codeLinesBetween(t09HeaderIdx + 1, ifIdx),
    [],
    'dòng if phải là dòng lệnh đầu tiên sau tiêu đề # --- T09:',
  );

  const elseIdx = lines.indexOf('else', ifIdx + 1);
  assert.ok(elseIdx > ifIdx, 'phải có nhánh else cho khối T09');
  const skipBody = lines.slice(ifIdx + 1, elseIdx);

  let depth = 1;
  let fiIdx = -1;
  for (let i = elseIdx + 1; i < lines.length; i += 1) {
    if (/^if\b/.test(lines[i])) depth += 1;
    else if (lines[i] === 'fi') {
      depth -= 1;
      if (depth === 0) {
        fiIdx = i;
        break;
      }
    }
  }
  assert.ok(fiIdx > elseIdx, 'phải có fi đóng khối bọc T09');
  assert.ok(fiIdx < t0608HeaderIdx, 'fi đóng khối T09 phải đứng trước tiêu đề # --- T06-08:');
  assert.deepEqual(
    codeLinesBetween(fiIdx + 1, t0608HeaderIdx),
    [],
    'giữa fi đóng khối T09 và tiêu đề # --- T06-08: không được có dòng lệnh nào',
  );

  assert.equal(
    lines.filter((line) => isCodeLine(line) && /\$\{?SMOKE_SKIP_RESTORE/.test(line)).length,
    1,
    'chỉ câu if của khối T09 được đọc SMOKE_SKIP_RESTORE',
  );

  // Mọi dòng nhắc tới hàm này, viết kiểu nào cũng tính: định nghĩa, lần giữa chừng, lần cuối.
  assert.deepEqual(
    lines.filter((line) => isCodeLine(line) && line.includes('check_logs_have_no_secret')),
    [
      'check_logs_have_no_secret() {',
      "check_logs_have_no_secret 'trước khi dựng lại'",
      "check_logs_have_no_secret 'cuối cùng'",
    ],
    'kiểm nhật ký phải được gọi đúng hai lần, lần cuối đúng một lần',
  );

  // Chạy thật đoạn từ khối cuối tới hết tệp, các hàm thay bằng hàm giả ghi lại lời gọi.
  const lastHeaderIdx = lines.findIndex((line) => line.startsWith('# --- T06-04 (tiếp):'));
  assert.ok(lastHeaderIdx > t0608HeaderIdx, 'khối cuối phải là T06-04 (tiếp)');
  const stubs = [
    'COMPOSE=(compose) HTTPS_PORT=1 BASE_URL=http://gia',
    'check() { echo "$1"; }',
    'same() { echo "$1"; }',
    'check_headers() { echo headers; }',
    'header_of() { :; }',
    // LEAK=1: thấy bí mật trong nhật ký, như hàm thật thì đặt FAILED.
    'check_logs_have_no_secret() { echo "logs:$1"; [ "$LEAK" = 0 ] || FAILED=1; }',
  ];
  const steps = ['T06-04', 'T06-04', 'T06-04', 'headers', 'T06-04', 'T06-04', 'logs:cuối cùng'];
  for (const skip of ['true', 'false']) {
    for (const [failed, leak, status, result] of [
      ['0', '0', 0, 'KẾT QUẢ: ĐẠT'],
      ['1', '0', 1, 'KẾT QUẢ: CHƯA ĐẠT'],
      ['0', '1', 1, 'KẾT QUẢ: CHƯA ĐẠT'],
    ]) {
      const script = [
        ...stubs,
        `FAILED=${failed} LEAK=${leak}`,
        ...lines.slice(lastHeaderIdx),
      ].join('\n');
      const ran = spawnSync('bash', ['-uo', 'pipefail', '-c', script], {
        env: { ...process.env, SMOKE_SKIP_RESTORE: skip },
        encoding: 'utf8',
      });
      assert.deepEqual(
        { status: ran.status, stdout: ran.stdout, stderr: ran.stderr },
        { status, stdout: `${[...steps, result].join('\n')}\n`, stderr: '' },
        `đoạn cuối, SMOKE_SKIP_RESTORE=${skip}, FAILED=${failed}, LEAK=${leak}`,
      );
    }
  }

  const EXPECTED_SKIP_LOG =
    'Bỏ khối T09 (sao lưu, phục hồi CSDL) vì SMOKE_SKIP_RESTORE=true (PR không đụng phần liên quan).';
  const snippet = [
    lines[ifIdx],
    ...skipBody,
    '  echo __SKIPPED__',
    'else',
    '  echo __RAN__',
    'fi',
  ].join('\n');
  for (const [label, value, expectedStdout] of [
    ['không đặt', undefined, '__RAN__\n'],
    ['trống', '', '__RAN__\n'],
    ['false', 'false', '__RAN__\n'],
    ['TRUE', 'TRUE', '__RAN__\n'],
    ['1', '1', '__RAN__\n'],
    [' true ', ' true ', '__RAN__\n'],
    ['true ', 'true ', '__RAN__\n'],
    ['true x', 'true x', '__RAN__\n'],
    ['true', 'true', `${EXPECTED_SKIP_LOG}\n__SKIPPED__\n`],
  ]) {
    const env = { ...process.env };
    if (value === undefined) delete env.SMOKE_SKIP_RESTORE;
    else env.SMOKE_SKIP_RESTORE = value;
    const { status, stdout, stderr } = spawnSync('bash', ['-euo', 'pipefail', '-c', snippet], {
      env,
      encoding: 'utf8',
    });
    assert.deepEqual(
      { status, stdout, stderr },
      { status: 0, stdout: expectedStdout, stderr: '' },
      label,
    );
  }

  const t09Inside = [];
  const t09Outside = [];
  const t06Inside = [];
  const t06Outside = [];
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    if (!isCodeLine(line)) continue;
    const inWrapped = i > elseIdx && i < fiIdx;
    if (/\bT09-/.test(line)) (inWrapped ? t09Inside : t09Outside).push(i + 1);
    if (/\bT06-/.test(line)) (inWrapped ? t06Inside : t06Outside).push(i + 1);
  }
  assert.notEqual(t09Inside.length, 0, 'phải có mã T09- trong khối bọc');
  assert.deepEqual(t09Outside, [], 'mọi mã T09- phải nằm trong khối bọc');
  assert.notEqual(t06Outside.length, 0, 'phải có mã T06- ngoài khối bọc');
  assert.deepEqual(t06Inside, [], 'không mã T06- nào được nằm trong khối bọc');
});
