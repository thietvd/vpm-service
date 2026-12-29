// Chọn phần CI phải chạy. Đọc danh sách tệp đã đổi từ stdin (ngăn bằng NUL, như `git diff -z`), in
// `scope=<giá trị>` cho $GITHUB_OUTPUT. Không chắc thì chạy đủ.
//
//   git diff --name-only --no-renames -z HEAD^1 HEAD | node scripts/ci-scope.js <sự kiện> [tên nhánh]
//
//   du              mọi job
//   tai-lieu        chỉ có tài liệu: bỏ kiểm thử, dựng và e2e; vẫn chạy lint
//   dc-postgres     nhánh đối chứng (tên có `doi-chung`): chỉ job api-postgres
//   dc-docker       nhánh đối chứng có `doi-chung-docker` trong tên: chỉ job docker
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

export function scopeOf(event, branch, files) {
  // Lượt chạy sau khi gộp luôn chạy đủ.
  if (event !== 'pull_request') return 'du';
  if (branch.includes('khong-dung-docker')) return 'dc-docker';
  if (branch.includes('khong-dung')) return 'dc-postgres';
  return files.length > 0 && files.every(isDoc) ? 'tai-lieu' : 'du';
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  let input = '';
  for await (const chunk of process.stdin) input += chunk;
  const files = input.split('\0').filter(Boolean);
  console.log(`scope=${scopeOf(process.argv[2] ?? '', process.argv[3] ?? '', files)}`);
}
