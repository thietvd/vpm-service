// Kiểm tra truy vết yêu cầu đặc tả → ca kiểm thử và in báo cáo (--report).
import console from 'node:console';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { readApiTestCodes, readCasesOf } from './traceability-files.js';
import {
  checkExemptShape,
  checkTraceability,
  findDuplicateJsonKeys,
  orderedGroupNames,
  readErrorCodes,
  readQueues,
  readRequirements,
  summarize,
} from './traceability-rules.js';

function readArgValue(argv, flag, fallback) {
  const index = argv.indexOf(flag);
  if (index === -1 || index + 1 >= argv.length) return fallback;
  return argv[index + 1];
}

function readRegularFile(fullPath, label) {
  const st = statSync(fullPath);
  if (!st.isFile()) {
    throw new Error(`đường dẫn ${label} không phải tệp thường`);
  }
  return readFileSync(fullPath, 'utf8');
}

const argv = process.argv.slice(2);
const reportMode = argv.includes('--report');
const specPath = readArgValue(argv, '--spec', 'docs/dac-ta-he-thong-vpm.md');
const dataDir = readArgValue(argv, '--dir', 'scripts/traceability');

const rootDir = path.resolve('.');
const sourceErrors = [];
let requirements = null;

try {
  requirements = readRequirements(readRegularFile(specPath, 'đặc tả'));
} catch (error) {
  const detail = error instanceof Error ? error.message : String(error);
  sourceErrors.push({
    rule: 'input',
    id: 'spec',
    message: `Không đọc được tệp đặc tả "${specPath}": ${detail}`,
  });
}

const groups = {};
const duplicateKeys = [];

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
      sourceErrors.push({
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
      sourceErrors.push({
        rule: 'shape',
        id: group,
        message: `Tệp ${dataDir}/${name} sai cú pháp JSON: ${detail}`,
      });
    }
  }
} catch (error) {
  const detail = error instanceof Error ? error.message : String(error);
  sourceErrors.push({
    rule: 'input',
    id: 'dir',
    message: `Không đọc được thư mục dữ liệu "${dataDir}": ${detail}`,
  });
}

let errorCodes;
try {
  const apiPath = path.join(rootDir, 'packages', 'shared', 'src', 'api.ts');
  const parsed = readErrorCodes(readRegularFile(apiPath, 'packages/shared/src/api.ts'));
  if (parsed.length === 0) {
    throw new Error('không đọc được mảng *_CODES nào');
  }
  const emptyGroup = parsed.find((g) => g.codes.length === 0);
  if (emptyGroup) {
    throw new Error(`mảng ${emptyGroup.name} có 0 mã`);
  }
  errorCodes = parsed;
} catch (error) {
  const detail = error instanceof Error ? error.message : String(error);
  sourceErrors.push({
    rule: 'input',
    id: 'error-codes',
    message: `Không đọc được danh sách mã lỗi ở packages/shared/src/api.ts: ${detail}`,
  });
}

let testCodes;
try {
  testCodes = readApiTestCodes(rootDir);
} catch (error) {
  const detail = error instanceof Error ? error.message : String(error);
  sourceErrors.push({
    rule: 'input',
    id: 'api-tests',
    message: `Không đọc được mã lỗi trong apps/api/test: ${detail}`,
  });
}

let queues;
try {
  const queuePath = path.join(rootDir, 'apps', 'api', 'src', 'jobs', 'job-queue.ts');
  const parsed = readQueues(readRegularFile(queuePath, 'apps/api/src/jobs/job-queue.ts'));
  if (parsed.length === 0) {
    throw new Error('không đọc được hàng đợi nào trong QUEUES');
  }
  queues = parsed;
} catch (error) {
  const detail = error instanceof Error ? error.message : String(error);
  sourceErrors.push({
    rule: 'input',
    id: 'queues',
    message: `Không đọc được danh sách hàng đợi ở apps/api/src/jobs/job-queue.ts: ${detail}`,
  });
}

let exempt;
let exemptRaw = null;
try {
  const exemptPath = path.join(rootDir, 'scripts', 'traceability-exempt.json');
  exemptRaw = readRegularFile(exemptPath, 'scripts/traceability-exempt.json');
} catch (error) {
  const detail = error instanceof Error ? error.message : String(error);
  sourceErrors.push({
    rule: 'input',
    id: 'exempt',
    message: `Không đọc được tệp scripts/traceability-exempt.json: ${detail}`,
  });
}

if (exemptRaw !== null) {
  let parsedExempt;
  try {
    parsedExempt = JSON.parse(exemptRaw);
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    sourceErrors.push({
      rule: 'shape',
      id: 'exempt',
      message: `Tệp scripts/traceability-exempt.json sai cú pháp JSON: ${detail}`,
    });
  }
  if (parsedExempt !== undefined) {
    for (const dupPath of findDuplicateJsonKeys(exemptRaw)) {
      sourceErrors.push({
        rule: 'duplicate',
        id: 'exempt',
        message: `Khóa lặp tại ${dupPath} trong tệp scripts/traceability-exempt.json; giữ một khai báo duy nhất.`,
      });
    }
    const shapeErr = checkExemptShape(parsedExempt);
    if (shapeErr) {
      sourceErrors.push(shapeErr);
    } else {
      exempt = parsedExempt;
    }
  }
}

const casesOf = (file) => readCasesOf(rootDir, file);

if (reportMode) {
  for (const { id, rule, message } of sourceErrors) {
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
  const errors = [
    ...sourceErrors,
    ...checkTraceability({
      requirements,
      groups,
      casesOf,
      duplicateKeys,
      errorCodes,
      testCodes,
      queues,
      exempt,
    }),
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
