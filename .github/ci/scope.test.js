import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import process from 'node:process';
import { test } from 'node:test';
import { scopeOf } from './scope.js';

const FULL = { mergeable: true, static: true, tests: true, postgres: true, docker: true };
const DOCS = { mergeable: true, static: true, tests: false, postgres: false, docker: false };
const ONLY_POSTGRES = {
  mergeable: false,
  static: false,
  tests: false,
  postgres: true,
  docker: false,
};
const ONLY_DOCKER = {
  mergeable: false,
  static: false,
  tests: false,
  postgres: false,
  docker: true,
};

const pr = (files, branch = 'gd2/1-viec') => scopeOf('pull_request', branch, files);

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
    assert.deepEqual(pr([file]), DOCS, file);
    assert.deepEqual(pr(['docs/plans/a.md', file, 'docs/plans/b.md']), DOCS, file);
  }
});

test('một tệp khác tài liệu, ở vị trí nào cũng phải chạy đủ', () => {
  for (const file of [
    'apps/api/src/main.ts',
    'apps/web/README.md',
    'deploy/README.md',
    '.github/workflows/ci.yml',
    '.github/ci/scope.js',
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
  ]) {
    assert.deepEqual(pr([file]), FULL, file);
    assert.deepEqual(pr([file, 'docs/plans/a.md', 'docs/plans/b.md']), FULL, file);
    assert.deepEqual(pr(['docs/plans/a.md', file, 'docs/plans/b.md']), FULL, file);
    assert.deepEqual(pr(['docs/plans/a.md', 'docs/plans/b.md', file]), FULL, file);
  }
});

test('không có danh sách tệp thì chạy đủ', () => {
  assert.deepEqual(pr([]), FULL);
});

test('chỉ PR mới được bỏ bớt', () => {
  for (const event of ['push', 'workflow_dispatch', '']) {
    assert.deepEqual(scopeOf(event, 'gd2/1-doi-chung', ['docs/plans/a.md']), FULL, event);
  }
});

test('nhánh đối chứng chỉ chạy một job kiểm thử và không gộp được', () => {
  for (const files of [['apps/api/src/main.ts'], ['docs/plans/a.md'], []]) {
    assert.deepEqual(pr(files, 'gd2/134-nhom-doi-chung'), ONLY_POSTGRES);
    assert.deepEqual(pr(files, 'gd2/134-doi-chung-2'), ONLY_POSTGRES);
    assert.deepEqual(pr(files, 'gd2/318-doi-chung-docker'), ONLY_DOCKER);
    assert.deepEqual(pr(files, 'gd2/318-doi-chung-docker-2'), ONLY_DOCKER);
  }
});

const here = import.meta.dirname;
const cli = (args, input) => {
  const run = spawnSync(process.execPath, [path.join(here, 'scope.js'), ...args], {
    input,
    encoding: 'utf8',
  });
  assert.equal(run.status, 0);
  return run.stdout;
};
const lines = (scope) =>
  Object.entries(scope)
    .map(([name, value]) => `${name}=${value}\n`)
    .join('');

test('chạy bằng dòng lệnh: đọc đủ danh sách, không in lại tên tệp hay tên nhánh', () => {
  const event = 'pull_request';
  assert.equal(cli([event, 'gd2/1'], 'docs/a.md\0docs/tên có dấu.md\0'), lines(DOCS));
  assert.equal(cli([event, 'gd2/1'], 'apps/a.ts\0docs/a.md\0docs/b.md\0'), lines(FULL));
  assert.equal(cli([event, 'gd2/1'], 'docs/a.md\0docs/b.md\0apps/a.ts\0'), lines(FULL));
  // Tên tệp có xuống dòng không thêm được dòng đầu ra.
  assert.equal(cli([event, 'gd2/1'], 'apps/a\ntests=false\n.ts\0docs/a.md\0'), lines(FULL));
  assert.equal(cli([event, '$(echo x)`id`;"\ntests=false'], 'apps/a.ts\0'), lines(FULL));
  assert.equal(cli([event, 'gd2/1-doi-chung'], 'apps/a.ts\0'), lines(ONLY_POSTGRES));
  assert.equal(cli([event, 'gd2/1'], ''), lines(FULL));
  assert.equal(cli(['push'], ''), lines(FULL));
});

const verdict = (args, env = {}) =>
  spawnSync('bash', ['verdict.sh', ...args], {
    cwd: here,
    env: { ...process.env, MERGEABLE: 'true', SCOPE_RESULT: 'success', ...env },
  }).status;

test('job tổng: đúng phần phải chạy thì đạt', () => {
  assert.equal(verdict(['a:true:success', 'b:true:success']), 0);
  assert.equal(verdict(['a:true:success', 'b:false:skipped']), 0);
});

test('job tổng: từng job sai một mình cũng không đạt', () => {
  for (const result of ['failure', 'cancelled', 'skipped', '']) {
    assert.equal(verdict([`a:true:${result}`, 'b:true:success']), 1, `đầu ${result}`);
    assert.equal(verdict(['a:true:success', `b:true:${result}`]), 1, `cuối ${result}`);
  }
  for (const result of ['failure', 'cancelled', 'success', '']) {
    assert.equal(verdict(['a:true:success', `b:false:${result}`]), 1, `được bỏ ${result}`);
  }
  // Không có cờ, hay cờ lạ: phải chạy.
  assert.equal(verdict(['a::skipped']), 1);
  assert.equal(verdict(['a:x:skipped']), 1);
  assert.equal(verdict([]), 1);
});

test('job tổng: job scope hỏng hay nhánh đối chứng thì không đạt', () => {
  for (const SCOPE_RESULT of ['failure', 'cancelled', 'skipped', '']) {
    assert.equal(verdict(['a:true:success'], { SCOPE_RESULT }), 1, SCOPE_RESULT);
  }
  for (const MERGEABLE of ['false', '']) {
    assert.equal(verdict(['a:true:success'], { MERGEABLE }), 1, MERGEABLE);
  }
});
