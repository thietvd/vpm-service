import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import process from 'node:process';
import { test } from 'node:test';
import { modeOf, problemsOf } from './rules.js';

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
    ['apps/api/src/main.ts', 'no-restore'],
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
    'apps/web/src/App.tsx',
    'apps/web/README.md',
    'packages/shared/src/index.ts',
    'apps/api/test/app.spec.ts',
    'scripts/check-test-safety.js',
    'apps/api/src/main.ts',
    'apps/api/src/modules/m1-platform/auth.service.ts',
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
      'apps/web/src/App.tsx',
      'packages/shared/src/index.ts',
      'apps/api/test/app.spec.ts',
      'scripts/check-test-safety.js',
      'apps/api/src/main.ts',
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
    'apps/api/src/migrations/0022_x.sql',
    'apps/api/src/migrations/meta/_journal.json',
    'apps/api/src/db/schema.ts',
    'apps/api/src/cli/create-admin.ts',
    'pnpm-lock.yaml',
    'package.json',
    'apps/api/package.json',
    'apps/api/drizzle.config.ts',
    '.nvmrc',
    '.github/workflows/ci.yml',
    '.github/ci/rules.js',
    'moi/a.ts',
    'apps/moi/a.ts',
    'Apps/web/a.ts',
    'apps/webx/a.ts',
    'x/apps/web/a.ts',
    'x/apps/api/src/a.ts',
    'Apps/api/src/a.ts',
    'apps/api/srcx/a.ts',
  ]) {
    assert.equal(pr([file]), 'full', file);
    assert.equal(pr([file, 'apps/web/a.ts', 'packages/shared/a.ts']), 'full', `đầu: ${file}`);
    assert.equal(pr(['apps/web/a.ts', file, 'packages/shared/a.ts']), 'full', `giữa: ${file}`);
    assert.equal(pr(['apps/web/a.ts', 'packages/shared/a.ts', file]), 'full', `cuối: ${file}`);
  }
});

test('C354-03: push, sự kiện lạ, danh sách rỗng, nhánh đối chứng, PR chỉ tài liệu không bao giờ là no-restore', () => {
  for (const event of ['push', 'workflow_dispatch', '']) {
    for (const files of [['apps/web/a.ts'], ['apps/api/src/main.ts'], ['docs/plans/a.md']]) {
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
    assert.equal(problemsOf(total, extra('success')).length, 0);
    assert.equal(problemsOf(total, extra('failure')).length, 1);
  }
});

test('job tổng: một job sai kết quả hoặc bị thiếu thì không đạt', () => {
  for (const total of ['check', 'web']) {
    for (const mode of ['full', 'docs', 'no-restore']) {
      for (const job of NEEDED[total]) {
        const good = RUNS[mode].includes(job) ? 'success' : 'skipped';
        for (const result of ['success', 'failure', 'cancelled', 'skipped', '', undefined]) {
          const problems = problemsOf(total, needsOf(total, mode, { [job]: { result } }));
          assert.equal(
            problems.length,
            result === good ? 0 : 1,
            `${total} ${mode} ${job} ${result}`,
          );
        }
        const missing = needsOf(total, mode);
        delete missing[job];
        assert.equal(problemsOf(total, missing).length, 1, `${total} ${mode} thiếu ${job}`);
      }
    }
  }
});

test('C354-04: verdict ở no-restore đòi mọi job success; từng job skipped, failure, thiếu đều không đạt', () => {
  const verdict = (total, needs) =>
    run(['verdict', total], { env: { NEEDS: JSON.stringify(needs) } }).status;
  for (const total of ['check', 'web']) {
    const ok = needsOf(total, 'no-restore');
    assert.deepEqual(problemsOf(total, ok), [], total);
    assert.equal(verdict(total, ok), 0, total);
    for (const job of NEEDED[total]) {
      assert.equal(
        problemsOf(total, needsOf(total, 'no-restore', { [job]: { result: 'skipped' } })).length,
        1,
      );
      assert.equal(
        problemsOf(total, needsOf(total, 'no-restore', { [job]: { result: 'failure' } })).length,
        1,
      );
      const missing = needsOf(total, 'no-restore');
      delete missing[job];
      assert.equal(problemsOf(total, missing).length, 1);
    }
  }
  assert.equal(
    verdict('check', needsOf('check', 'no-restore', { docker: { result: 'skipped' } })),
    1,
  );
  assert.equal(
    verdict('check', needsOf('check', 'no-restore', { docker: { result: 'failure' } })),
    1,
  );
});

test('job tổng: scope hỏng, chế độ lạ hay nhánh đối chứng thì không đạt', () => {
  for (const total of ['check', 'web']) {
    for (const result of ['failure', 'cancelled', 'skipped', '']) {
      const scope = { result, outputs: { mode: 'full' } };
      assert.equal(problemsOf(total, needsOf(total, 'full', { scope })).length, 1, result);
    }
    for (const mode of ['trial-postgres', 'trial-docker', '', undefined, 'la', 'toString']) {
      assert.equal(problemsOf(total, needsOf(total, mode)).length, 1, `${total} ${mode}`);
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

function withMergeCommit({ baseRules, prRules, file }, use) {
  const temp = mkdtempSync(path.join(tmpdir(), 'vpm-ci-'));
  const cwd = path.join(temp, 'repo');
  const write = (name, text) => {
    mkdirSync(path.dirname(path.join(cwd, name)), { recursive: true });
    writeFileSync(path.join(cwd, name), text);
  };
  const git = (...args) => {
    const config = ['user.name=t', 'user.email=t@example.com', 'core.hooksPath=/dev/null'];
    const { status } = spawnSync('git', [...config.flatMap((c) => ['-c', c]), ...args], { cwd });
    assert.equal(status, 0, args[0]);
  };
  const commit = (rules, name) => {
    if (rules !== undefined) write('.github/ci/rules.js', rules);
    write(name, 'x');
    git('add', '-A');
    git('commit', '-qm', 'x');
  };
  try {
    mkdirSync(cwd);
    git('init', '-qb', 'dich');
    commit(baseRules, 'package.json');
    git('checkout', '-qb', 'pr');
    commit(prRules, file);
    git('checkout', '-q', 'dich');
    git('merge', '-q', '--no-ff', '-m', 'x', 'pr');
    let count = 0;
    use((job, env) => {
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
    });
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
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
  for (const mode of ['DOCS', 'NO-RESTORE', 'TRIAL-DOCKER', '']) {
    const baseRules = `console.log('mode=${mode}');\n`;
    withMergeCommit({ baseRules, file: 'a.ts' }, (step) => {
      assert.deepEqual(
        step('scope', event('pull_request', 'gd2/1')),
        { ok: false, output: '' },
        mode,
      );
    });
  }
});

test('C354-06: ci.yml chạy thật: scope in mode=no-restore, từ chối NO-RESTORE', () => {
  withMergeCommit({ baseRules: RULES, file: 'apps/web/a.ts' }, (step) => {
    const prEnv = event('pull_request', 'gd2/1');
    assert.deepEqual(step('scope', prEnv), { ok: true, output: 'mode=no-restore\n' });
    assert.deepEqual(step('scope', event('push', '')), { ok: true, output: 'mode=full\n' });
    for (const total of ['check', 'web']) {
      const verdict = (needs) => step(total, { ...prEnv, NEEDS: JSON.stringify(needs) }).ok;
      assert.equal(verdict(needsOf(total, 'no-restore')), true, total);
      const [job] = NEEDED[total];
      assert.equal(
        verdict(needsOf(total, 'no-restore', { [job]: { result: 'skipped' } })),
        false,
        total,
      );
    }
  });
  withMergeCommit(
    { baseRules: "console.log('mode=NO-RESTORE');\n", file: 'apps/web/a.ts' },
    (step) => {
      assert.deepEqual(step('scope', event('pull_request', 'gd2/1')), { ok: false, output: '' });
    },
  );
});

test('C354-07: smoke.sh chỉ bỏ T09 khi SMOKE_SKIP_RESTORE=true; mọi T09- nằm trong, không T06- nào nằm trong', () => {
  const smokePath = path.join(here, '../../deploy/smoke.sh');
  const syntax = spawnSync('bash', ['-n', smokePath], { encoding: 'utf8' });
  assert.equal(syntax.status, 0, syntax.stderr);

  const lines = readFileSync(smokePath, 'utf8').replaceAll('\r\n', '\n').split('\n');
  const ifIndices = lines
    .map((line, idx) => (line.includes('SMOKE_SKIP_RESTORE') && /^if\b/.test(line) ? idx : -1))
    .filter((idx) => idx >= 0);
  assert.equal(ifIndices.length, 1, 'phải có đúng một câu if cho SMOKE_SKIP_RESTORE');
  const ifIdx = ifIndices[0];
  const elseIdx = lines.indexOf('else', ifIdx + 1);
  assert.ok(elseIdx > ifIdx, 'phải có nhánh else cho khối T09');
  const skipBody = lines.slice(ifIdx + 1, elseIdx);
  assert.ok(
    skipBody.some((line) => /^\s*echo\b/.test(line)),
    'nhánh bỏ phải in log giải thích',
  );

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

  const snippet = [lines[ifIdx], ...skipBody, '  echo SKIPPED', 'else', '  echo RAN', 'fi'].join(
    '\n',
  );
  for (const [label, value, expected] of [
    ['không đặt', undefined, 'RAN'],
    ['trống', '', 'RAN'],
    ['false', 'false', 'RAN'],
    ['TRUE', 'TRUE', 'RAN'],
    ['1', '1', 'RAN'],
    ['true', 'true', 'SKIPPED'],
  ]) {
    const env = { ...process.env };
    if (value === undefined) delete env.SMOKE_SKIP_RESTORE;
    else env.SMOKE_SKIP_RESTORE = value;
    const { status, stdout, stderr } = spawnSync('bash', ['-euo', 'pipefail', '-c', snippet], {
      env,
      encoding: 'utf8',
    });
    assert.equal(status, 0, `${label}: ${stderr}`);
    const outLines = stdout.trim().split('\n');
    assert.equal(outLines.at(-1), expected, `${label}: ${stdout}`);
    if (expected === 'SKIPPED') {
      assert.ok(
        outLines.length >= 2 && outLines[0].includes('T09'),
        `log bỏ phải nêu rõ T09: ${stdout}`,
      );
    } else {
      assert.equal(outLines.length, 1, `chạy đủ không được in log bỏ: ${stdout}`);
    }
  }

  const t09Inside = [];
  const t09Outside = [];
  const t06Inside = [];
  const t06Outside = [];
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    if (/^\s*#/.test(line)) continue;
    const inWrapped = i > elseIdx && i < fiIdx;
    if (/\bT09-/.test(line)) (inWrapped ? t09Inside : t09Outside).push(i + 1);
    if (/\bT06-/.test(line)) (inWrapped ? t06Inside : t06Outside).push(i + 1);
  }
  assert.ok(t09Inside.length > 0, 'phải có mã T09- trong khối bọc');
  assert.deepEqual(t09Outside, [], 'mọi mã T09- phải nằm trong khối bọc');
  assert.ok(t06Outside.length > 0, 'phải có mã T06- ngoài khối bọc');
  assert.deepEqual(t06Inside, [], 'không mã T06- nào được nằm trong khối bọc');
});
