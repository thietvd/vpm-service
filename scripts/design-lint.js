// Kiểm DESIGN.md bằng linter của @google/design.md: đỏ khi có lỗi HOẶC cảnh báo.
// CLI `designmd lint` chỉ thoát 1 khi có lỗi; độ tương phản thấp và token mồ côi chỉ là cảnh báo.
import console from 'node:console';
import { readFileSync } from 'node:fs';
import process from 'node:process';
import { lint } from '@google/design.md/linter';

const file = process.argv[2] ?? 'docs/thiet-ke/giao-dien/DESIGN.md';
const report = lint(readFileSync(file, 'utf8'));
const findings = report.findings ?? [];
const bad = findings.filter((f) => f.severity === 'error' || f.severity === 'warning');

for (const f of bad) {
  console.error(`${f.severity}: [${f.rule ?? '?'}] ${f.message ?? JSON.stringify(f)}`);
}
console.log(`${file}: ${JSON.stringify(report.summary)}`);
process.exit(bad.length > 0 ? 1 : 0);
