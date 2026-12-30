// Kiểm tra truy vết yêu cầu đặc tả → ca kiểm thử và in báo cáo (--report).
import console from 'node:console';
import { readdirSync, readFileSync, realpathSync, statSync } from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import {
  checkTraceability,
  findDuplicateJsonKeys,
  orderedGroupNames,
  readCases,
  readRequirements,
  summarize,
} from './traceability-rules.js';

const SKIPPED_DIRS = new Set(['node_modules', 'dist', '.git', 'reference', '.pnpm-store']);
const TEST_FILE_RE = /(\.test\.(tsx?|js)|\.spec\.tsx?)$/;

function isAllowedTestFile(file) {
  if (!TEST_FILE_RE.test(file)) return false;
  return !file.split('/').some((seg) => SKIPPED_DIRS.has(seg));
}

function readArgValue(argv, flag, fallback) {
  const index = argv.indexOf(flag);
  if (index === -1 || index + 1 >= argv.length) return fallback;
  return argv[index + 1];
}

const argv = process.argv.slice(2);
const reportMode = argv.includes('--report');
const specPath = readArgValue(argv, '--spec', 'docs/dac-ta-he-thong-vpm.md');
const dataDir = readArgValue(argv, '--dir', 'scripts/traceability');

const rootDir = path.resolve('.');
const inputErrors = [];
let requirements = null;

try {
  const st = statSync(specPath);
  if (!st.isFile()) {
    throw new Error('đường dẫn đặc tả không phải tệp thường');
  }
  requirements = readRequirements(readFileSync(specPath, 'utf8'));
} catch (error) {
  const detail = error instanceof Error ? error.message : String(error);
  inputErrors.push({
    rule: 'input',
    id: 'spec',
    message: `Không đọc được tệp đặc tả "${specPath}": ${detail}`,
  });
}

const groups = {};
const duplicateKeys = [];
const parseErrors = [];

try {
  const dirStat = statSync(dataDir);
  if (!dirStat.isDirectory()) {
    throw new Error('đường dẫn dữ liệu truy vết không phải thư mục');
  }
  const files = readdirSync(dataDir, { withFileTypes: true })
    .filter((entry) => entry.isFile() && entry.name.endsWith('.json'))
    .map((entry) => entry.name)
    .sort();

  for (const name of files) {
    const group = name.slice(0, -'.json'.length);
    const fullPath = path.join(dataDir, name);
    let raw;
    try {
      raw = readFileSync(fullPath, 'utf8');
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      inputErrors.push({
        rule: 'input',
        id: group,
        message: `Không đọc được tệp ${dataDir}/${name}: ${detail}`,
      });
      continue;
    }
    for (const dupPath of findDuplicateJsonKeys(raw)) {
      duplicateKeys.push({ group, path: dupPath });
    }
    try {
      groups[group] = JSON.parse(raw);
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      parseErrors.push({
        rule: 'shape',
        id: group,
        message: `Tệp ${dataDir}/${name} sai cú pháp JSON: ${detail}`,
      });
    }
  }
} catch (error) {
  const detail = error instanceof Error ? error.message : String(error);
  inputErrors.push({
    rule: 'input',
    id: 'dir',
    message: `Không đọc được thư mục dữ liệu "${dataDir}": ${detail}`,
  });
}

function casesOf(file) {
  if (!isAllowedTestFile(file)) return null;
  try {
    // Xét tệp đích thật, vì liên kết trong kho có thể dẫn ra ngoài hoặc vào thư mục bị bỏ qua.
    const real = realpathSync.native(path.resolve(rootDir, file));
    const rel = path.relative(realpathSync.native(rootDir), real);
    if (rel === '..' || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel)) return null;
    if (!isAllowedTestFile(rel.split(path.sep).join('/'))) return null;
    if (!statSync(real).isFile()) return null;
    return readCases(readFileSync(real, 'utf8'), file);
  } catch {
    return null;
  }
}

if (reportMode) {
  for (const { id, rule, message } of [...inputErrors, ...parseErrors]) {
    console.error(`${id} ${rule} ${message}`);
  }
  const rows = summarize(groups);
  const totals = { met: 0, gap: 0, later: 0, pending: 0 };
  console.log('Nhóm   | Đạt | Thiếu | Sau | Chờ');
  console.log('-------|-----|-------|-----|----');
  for (const row of rows) {
    totals.met += row.met;
    totals.gap += row.gap;
    totals.later += row.later;
    totals.pending += row.pending;
    console.log(
      `${row.group.padEnd(6)} | ${String(row.met).padStart(3)} | ${String(row.gap).padStart(5)} | ${String(row.later).padStart(3)} | ${String(row.pending).padStart(3)}`,
    );
  }
  console.log('-------|-----|-------|-----|----');
  console.log(
    `${'Tổng'.padEnd(6)} | ${String(totals.met).padStart(3)} | ${String(totals.gap).padStart(5)} | ${String(totals.later).padStart(3)} | ${String(totals.pending).padStart(3)}`,
  );

  const gaps = [];
  for (const group of orderedGroupNames(groups)) {
    const entries = groups[group];
    if (!entries || typeof entries !== 'object') continue;
    for (const entry of Object.values(entries)) {
      if (entry?.status !== 'due' || !Array.isArray(entry.conditions)) continue;
      for (const cond of entry.conditions) {
        if (cond && typeof cond === 'object' && Object.hasOwn(cond, 'gap')) {
          gaps.push({ id: cond.id, gap: cond.gap, text: cond.text });
        }
      }
    }
  }
  console.log('');
  console.log(`Danh sách gap (${gaps.length}):`);
  for (const item of gaps) {
    console.log(`- ${item.id} (${item.gap}): ${item.text}`);
  }
} else {
  const errors =
    requirements === null
      ? [...inputErrors, ...parseErrors]
      : [
          ...inputErrors,
          ...parseErrors,
          ...checkTraceability({ requirements, groups, casesOf, duplicateKeys }),
        ];
  for (const { id, rule, message } of errors) {
    console.error(`${id} ${rule} ${message}`);
  }
  if (errors.length > 0) {
    process.exitCode = 1;
  } else {
    console.log(`traceability — 0 lỗi (${requirements.length} yêu cầu).`);
  }
}
