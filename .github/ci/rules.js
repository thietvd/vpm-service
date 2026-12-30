// Luật của CI: PR nào chạy phần nào, và job tổng `check`, `web` kết luận ra sao.
//
//   git diff --name-only --no-renames -z HEAD^1 HEAD | node rules.js mode <sự kiện> [tên nhánh]
//   NEEDS='<toJSON(needs)>' node rules.js verdict <check|web>
//
// CI chạy bản của nhánh đích chứ không phải bản trong PR, để PR không tự miễn kiểm thử hay tự cho mình đạt.
import { Buffer } from 'node:buffer';
import console from 'node:console';
import process from 'node:process';
import { pathToFileURL } from 'node:url';

const ROOT_DOCS = new Set(['AGENTS.md', 'CLAUDE.md', 'GEMINI.md', 'README.md', 'REVIEW.md']);
// Trong docs/ có hai chỗ mã đọc tới: bộ thư mẫu của bộ đọc email, và DESIGN.md sinh ra màu của web.
const READ_BY_CODE = ['docs/test-emails/', 'docs/thiet-ke/giao-dien/'];
// Vùng không liên quan tới sao lưu, phục hồi CSDL hay gói Docker: chạy đủ mọi job, chỉ bỏ khối T09.
const NO_RESTORE_PREFIXES = ['docs/', 'apps/web/', 'packages/', 'apps/api/test/', 'scripts/'];
// Trong apps/api/src/: CSDL, migration và CLI (khối T09 dùng create-admin) phải chạy đủ.
const API_SRC_FULL = ['apps/api/src/db/', 'apps/api/src/migrations/', 'apps/api/src/cli/'];

function isDoc(file) {
  if (ROOT_DOCS.has(file)) return true;
  return (
    file.startsWith('docs/') &&
    file.endsWith('.md') &&
    !READ_BY_CODE.some((prefix) => file.startsWith(prefix))
  );
}

function canSkipRestore(file) {
  if (isDoc(file)) return true;
  if (NO_RESTORE_PREFIXES.some((prefix) => file.startsWith(prefix))) return true;
  if (file.startsWith('apps/api/src/')) {
    return !API_SRC_FULL.some((prefix) => file.startsWith(prefix));
  }
  return false;
}

/** Job mỗi job tổng phải thấy trong `needs`. */
export const TOTALS = {
  check: ['check-static', 'check-test', 'api-postgres', 'docker'],
  web: ['web-demo', 'web-real'],
};

/** Mỗi chế độ bỏ job nào. Chế độ lạ hoặc trống: job nào cũng chạy, nhưng job tổng không đạt. */
export const SKIPPED = {
  full: [],
  docs: ['check-test', 'api-postgres', 'docker', 'web-demo', 'web-real'],
  'no-restore': [],
  // Nhánh đối chứng cố ý phá mã: chỉ chạy job cần xem, và không bao giờ được gộp.
  'trial-postgres': ['check-static', 'check-test', 'docker', 'web-demo', 'web-real'],
  'trial-docker': ['check-static', 'check-test', 'api-postgres', 'web-demo', 'web-real'],
};
const MERGEABLE = ['full', 'docs', 'no-restore'];

export function modeOf(event, branch, files) {
  // Lượt chạy sau khi gộp luôn chạy đủ.
  if (event !== 'pull_request') return 'full';
  if (branch.includes('doi-chung-docker')) return 'trial-docker';
  if (branch.includes('doi-chung')) return 'trial-postgres';
  if (files.length === 0) return 'full';
  if (files.every(isDoc)) return 'docs';
  if (files.every(canSkipRestore)) return 'no-restore';
  return 'full';
}

/** @returns {string[]} các lý do không đạt; rỗng là đạt */
export function problemsOf(total, needs) {
  const { scope, ...jobs } = needs;
  if (scope?.result !== 'success') return [`scope: ${scope?.result}`];
  const { mode } = scope.outputs;
  if (!MERGEABLE.includes(mode)) return ['Nhánh đối chứng, hoặc không rõ phạm vi: không được gộp'];
  const problems = TOTALS[total].filter((job) => !(job in jobs)).map((job) => `${job}: thiếu`);
  for (const [job, { result }] of Object.entries(jobs)) {
    const expected = SKIPPED[mode].includes(job) ? 'skipped' : 'success';
    if (result !== expected) problems.push(`${job}: ${result}, phải là ${expected}`);
  }
  return problems;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [command, ...args] = process.argv.slice(2);
  if (command === 'mode') {
    const chunks = [];
    for await (const chunk of process.stdin) chunks.push(chunk);
    const files = Buffer.concat(chunks).toString('utf8').split('\0').filter(Boolean);
    console.log(`mode=${modeOf(args[0] ?? '', args[1] ?? '', files)}`);
  } else if (command === 'verdict') {
    const problems = problemsOf(args[0], JSON.parse(process.env.NEEDS));
    for (const problem of problems) console.error(problem);
    if (problems.length > 0) process.exitCode = 1;
  } else {
    throw new Error('Lệnh phải là mode hoặc verdict');
  }
}
