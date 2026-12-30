// Đọc ca của một tệp kiểm thử mà bảng truy vết khai báo.
import nodeFs from 'node:fs';
import path from 'node:path';
import { readCases } from './traceability-rules.js';

const SKIPPED_DIRS = new Set(['node_modules', 'dist', '.git', 'reference', '.pnpm-store']);
const TEST_FILE_RE = /(\.test\.(tsx?|js)|\.spec\.tsx?)$/;

function isAllowedTestFile(file) {
  if (!TEST_FILE_RE.test(file)) return false;
  return !file.split('/').some((seg) => SKIPPED_DIRS.has(seg));
}

/** @returns {ReturnType<typeof readCases> | null} null khi không phải tệp kiểm thử nằm trong kho */
export function readCasesOf(rootDir, file, fs = nodeFs) {
  if (!isAllowedTestFile(file)) return null;
  try {
    // Xét tệp đích thật, vì liên kết trong kho có thể dẫn ra ngoài hoặc vào thư mục bị bỏ qua.
    const real = fs.realpathSync.native(path.resolve(rootDir, file));
    const rel = path.relative(fs.realpathSync.native(rootDir), real);
    if (rel === '..' || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel)) return null;
    if (!isAllowedTestFile(rel.split(path.sep).join('/'))) return null;
    // Đọc một ống lệnh thì treo mãi, nên phải kiểm trước khi đọc.
    if (!fs.statSync(real).isFile()) return null;
    return readCases(fs.readFileSync(real, 'utf8'), file);
  } catch {
    return null;
  }
}
