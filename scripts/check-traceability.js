// Kiểm tra truy vết yêu cầu đặc tả → ca kiểm thử và in báo cáo (--report).
import console from 'node:console';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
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
const requirements = readRequirements(readFileSync(specPath, 'utf8'));

const groups = {};
const duplicateKeys = [];
const parseErrors = [];

if (existsSync(dataDir)) {
  const files = readdirSync(dataDir, { withFileTypes: true })
    .filter((entry) => entry.isFile() && entry.name.endsWith('.json'))
    .map((entry) => entry.name)
    .sort();

  for (const name of files) {
    const group = name.slice(0, -'.json'.length);
    const fullPath = path.join(dataDir, name);
    const raw = readFileSync(fullPath, 'utf8');
    for (const id of findDuplicateJsonKeys(raw)) {
      duplicateKeys.push({ group, id });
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
}

function casesOf(file) {
  const resolved = path.resolve(rootDir, file);
  const rel = path.relative(rootDir, resolved);
  if (rel.startsWith('..') || path.isAbsolute(rel)) return null;
  if (!existsSync(resolved)) return null;
  return readCases(readFileSync(resolved, 'utf8'));
}

if (reportMode) {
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
