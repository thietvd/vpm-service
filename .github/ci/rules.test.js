import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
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

test('một tệp khác tài liệu, ở vị trí nào cũng phải chạy đủ', () => {
  for (const file of [
    'apps/api/src/main.ts',
    'apps/web/README.md',
    'deploy/README.md',
    '.github/workflows/ci.yml',
    '.github/ci/rules.js',
    '.github/PULL_REQUEST_TEMPLATE.md',
    'docs/plans/so-do.svg',
    'docs/plans/a.md.ts',
    'docs-cu/a.md',
    'apps/docs/a.md',
    'apps/REVIEW.md',
    'pnpm-lock.yaml',
    'docs/test-emails/README.md',
    'docs/test-emails/expected.json',
    'docs/thiet-ke/giao-dien/DESIGN.md',
    'docs/thiet-ke/giao-dien/README.md',
  ]) {
    assert.equal(pr([file]), 'full', file);
    assert.equal(pr([file, 'docs/plans/a.md', 'docs/plans/b.md']), 'full', file);
    assert.equal(pr(['docs/plans/a.md', file, 'docs/plans/b.md']), 'full', file);
    assert.equal(pr(['docs/plans/a.md', 'docs/plans/b.md', file]), 'full', file);
  }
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
    [[event, 'gd2/1'], 'docs/a.md\0docs/b.md\n.ts\0', 'full'],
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
    for (const mode of ['full', 'docs']) {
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
    for (const mode of ['full', 'docs']) {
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

test('ci.yml: job tổng luôn chạy, chờ đủ job, dùng luật của nhánh đích', () => {
  for (const total of ['check', 'web']) {
    const block = jobs[total];
    assert.match(block, /^ {4}if: always\(\)$/m, total);
    assert.ok(block.includes(`needs: [scope, ${NEEDED[total].join(', ')}]`), total);
    assert.ok(block.includes('NEEDS: ${{ toJSON(needs) }}'), total);
    assert.ok(block.includes(`node "$rules" verdict ${total}`), total);
  }
  for (const job of ['scope', 'check', 'web']) {
    assert.ok(jobs[job].includes('git show HEAD^1:.github/ci/rules.js >"$rules"'), job);
    assert.ok(jobs[job].includes('fetch-depth: 2'), job);
  }
});
