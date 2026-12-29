import assert from 'node:assert/strict';
import { test } from 'node:test';
import { scopeOf } from './ci-scope.js';

const pr = (files, branch = 'gd2/1-viec') => scopeOf('pull_request', branch, files);

test('chỉ có tài liệu thì bỏ phần nặng', () => {
  assert.equal(pr(['docs/plans/gd2/README.md']), 'tai-lieu');
  assert.equal(pr(['docs/dac-ta-he-thong-vpm.md', 'AGENTS.md', 'REVIEW.md']), 'tai-lieu');
});

test('tài liệu mà mã đọc tới thì chạy đủ', () => {
  assert.equal(pr(['docs/test-emails/README.md']), 'du');
  assert.equal(pr(['docs/test-emails/expected.json']), 'du');
  assert.equal(pr(['docs/thiet-ke/giao-dien/DESIGN.md']), 'du');
});

test('lẫn một tệp không phải tài liệu thì chạy đủ', () => {
  for (const file of [
    'apps/api/src/main.ts',
    'apps/web/README.md',
    'deploy/README.md',
    '.github/workflows/ci.yml',
    '.github/PULL_REQUEST_TEMPLATE.md',
    'docs/plans/so-do.svg',
    'pnpm-lock.yaml',
  ]) {
    assert.equal(pr(['docs/plans/README.md', file]), 'du', file);
  }
});

test('không có danh sách tệp thì chạy đủ', () => {
  assert.equal(pr([]), 'du');
});

test('chỉ PR mới được bỏ bớt', () => {
  assert.equal(scopeOf('push', 'dev', ['docs/plans/README.md']), 'du');
  assert.equal(scopeOf('', '', ['docs/plans/README.md']), 'du');
});

test('nhánh đối chứng chỉ chạy một job, dù đổi tệp gì', () => {
  assert.equal(pr(['apps/api/src/main.ts'], 'gd2/134-nhom-khong-dung'), 'dc-postgres');
  assert.equal(pr(['docs/plans/README.md'], 'gd2/134-nhom-khong-dung'), 'dc-postgres');
  assert.equal(pr(['deploy/smoke.sh'], 'gd2/318-sao-luu-khong-dung-docker'), 'dc-docker');
});
