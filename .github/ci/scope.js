// Chọn phần CI phải chạy. Đọc danh sách tệp đã đổi từ stdin (ngăn bằng NUL, như `git diff -z`), in các dòng
// cho $GITHUB_OUTPUT. Cờ nào là `false` thì phần đó được bỏ; thiếu cờ hay giá trị lạ thì phải chạy.
//
//   git diff --name-only --no-renames -z HEAD^1 HEAD | node scope.js <sự kiện> [tên nhánh]
//
// CI chạy bản của nhánh đích chứ không phải bản trong PR, để PR không tự miễn kiểm thử cho mình.
import { Buffer } from 'node:buffer';
import console from 'node:console';
import process from 'node:process';
import { pathToFileURL } from 'node:url';

const ROOT_DOCS = new Set(['AGENTS.md', 'CLAUDE.md', 'GEMINI.md', 'README.md', 'REVIEW.md']);
// Trong docs/ có hai chỗ mã đọc tới: bộ thư mẫu của bộ đọc email, và DESIGN.md sinh ra màu của web.
const READ_BY_CODE = ['docs/test-emails/', 'docs/thiet-ke/giao-dien/'];

function isDoc(file) {
  if (ROOT_DOCS.has(file)) return true;
  return (
    file.startsWith('docs/') &&
    file.endsWith('.md') &&
    !READ_BY_CODE.some((prefix) => file.startsWith(prefix))
  );
}

const ALL = { mergeable: true, static: true, tests: false, postgres: false, docker: false };
// Nhánh đối chứng cố ý phá mã: chỉ chạy job cần xem, và không bao giờ được gộp.
const TRIAL = { mergeable: false, static: false, tests: false, postgres: false, docker: false };

/** `static`: lint, typecheck, build. `tests`: kiểm thử đơn vị và web. PR tài liệu vẫn chạy lint. */
export function scopeOf(event, branch, files) {
  // Lượt chạy sau khi gộp luôn chạy đủ.
  if (event !== 'pull_request') return ALL;
  if (branch.includes('thu-rieng-docker')) return { ...TRIAL, docker: true };
  if (branch.includes('thu-rieng')) return { ...TRIAL, postgres: true };
  if (files.length > 0 && files.every(isDoc)) {
    return { ...ALL, tests: false, postgres: false, docker: false };
  }
  return ALL;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const chunks = [];
  for await (const chunk of process.stdin) chunks.push(chunk);
  const files = Buffer.concat(chunks).toString('utf8').split('\0').filter(Boolean);
  const scope = scopeOf(process.argv[2] ?? '', process.argv[3] ?? '', files);
  for (const [name, value] of Object.entries(scope)) console.log(`${name}=${value}`);
}
