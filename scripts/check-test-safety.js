// Node thuần. Nhận diện lời gọi thay vì tìm từ trên từng dòng (có TSX và chuỗi nhiều dòng).
import console from 'node:console';
import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import process from 'node:process';

const baseline = 'scripts/check-test-safety.baseline.json';
const hints = {
  'sensitive-expect': 'So trong bộ nhớ rồi dùng expectSafe với boolean và thông điệp cố định.',
  'fixed-wait': 'Chờ tín hiệu hoàn tất hoặc dùng createDeferred.',
  'password-fill': 'Dùng fillSecret trong e2e/real/fixture.ts.',
};
const matchers = new Set([
  'toEqual',
  'toStrictEqual',
  'toMatchObject',
  'toContain',
  'toContainEqual',
  'toHaveProperty',
  'toHaveLength',
  'toBe',
  'toHaveText',
  'toHaveValue',
  'toContainText',
]);
const sensitive =
  /^(password|passwd|csrf|token|secret|bios|tempPassword|oldVal|newVal|old_value|new_value|allItems|snapshot|price)$/i;
const skipped = new Set(['node_modules', 'dist', '.git', 'reference', '.pnpm-store']);

function* tests(dir = '') {
  for (const entry of readdirSync(dir || '.', { withFileTypes: true })) {
    const file = dir + entry.name;
    if (entry.isDirectory()) {
      if (!skipped.has(entry.name)) yield* tests(file + '/');
    } else if (entry.isFile() && (/\.test\.tsx?$/.test(file) || /(^|\/)e2e\/.*\.ts$/.test(file))) {
      yield file;
    }
  }
}

// Giữ chuỗi thành một phần tử để dấu phẩy và ngoặc bên trong không chia tách đối số.
const tokenPattern =
  /\/\/[^\n]*|\/\*[\s\S]*?\*\/|(?<=[(=:,![]\s*)\/(?:\\.|[^/\\\r\n])+\/[a-z]*|'(?:\\[\s\S]|[^'\\\r\n])*'|"(?:\\[\s\S]|[^"\\\r\n])*"|\x60(?:\\[\s\S]|[^\x60\\])*\x60|[\w$]+|===?|!==?|=>|&&|\|\||\?\?|\?\.|[^\s]/g;
const closing = new Map([
  ['(', ')'],
  ['[', ']'],
  ['{', '}'],
]);

function tokenize(source) {
  const tokens = [];
  const lines = [];
  const ignore = new Set();
  const ends = new Map();
  const stack = [];
  let line = 1;
  let offset = 0;
  for (const match of source.matchAll(tokenPattern)) {
    const token = match[0];
    for (; offset < match.index; offset++) if (source[offset] === '\n') line++;
    if (token.startsWith('//') || token.startsWith('/*')) {
      if (/^\/\/\s*test-safety-ignore:\s*\S/.test(token) && lines.at(-1) !== line)
        ignore.add(line + 1);
      continue;
    }
    if (closing.has(token)) stack.push(tokens.length);
    if (closing.get(tokens[stack.at(-1)]) === token) ends.set(stack.pop(), tokens.length);
    tokens.push(token);
    lines.push(line);
  }
  return { tokens, lines, ends, ignore };
}

// Chia ở dấu phẩy ngoài cùng, kể cả khi callback chứa lời gọi hoặc đối tượng lồng nhau.
function args(tokens, ends, open) {
  const result = [];
  let start = open + 1;
  for (let i = start; i <= ends.get(open); i++) {
    if (tokens[i] === ',' || i === ends.get(open)) {
      if (i > start) result.push(tokens.slice(start, i));
      start = i + 1;
    }
    i = ends.get(i) ?? i;
  }
  return result;
}

function safeResult(expr) {
  let depth = 0;
  const outer = [];
  for (const [index, token] of expr.entries()) {
    if (closing.has(token)) depth++;
    else if ([')', ']', '}'].includes(token)) depth--;
    else if (depth === 0) {
      if (token === '&&' || token === '||') {
        return safeResult(expr.slice(0, index)) && safeResult(expr.slice(index + 1));
      }
      outer.push(token);
    }
  }
  if (!outer.length && expr[0] === '(' && expr.at(-1) === ')') return safeResult(expr.slice(1, -1));
  if (outer.some((t) => ['?', '??', '=>'].includes(t))) return false;
  if (outer.some((t) => ['===', '!==', '==', '!='].includes(t))) return true;
  if (['!', 'typeof'].includes(outer[0]) && !outer.includes('+')) return true;
  if (expr.at(-1) === 'length' && ['.', '?.'].includes(expr.at(-2)) && !outer.includes('+'))
    return true;
  return (
    expr.at(-1) === ')' &&
    (outer.at(-1) === 'Boolean' ||
      [
        'every',
        'some',
        'includes',
        'has',
        'test',
        'startsWith',
        'endsWith',
        'isArray',
        'isFinite',
        'isInteger',
        'isSafeInteger',
      ].includes(outer.at(-1)))
  );
}

function unsafe(expr, property = false) {
  if (safeResult(expr)) return false;
  return expr.some((token, i) => {
    if (/^['"\x60]/.test(token)) {
      if (token.startsWith('\x60') && /\$\{/.test(token)) {
        return [...token.matchAll(/\$\{([^}]+)\}/g)].some((m) => unsafe(tokenize(m[1]).tokens));
      }
      const field = expr[i - 1] === '[' && /^[\w$)\]]/.test(expr[i - 2] ?? '');
      if (!property && !field && expr[i + 1] !== ':') return false;
      token = token.slice(1, -1);
    }
    return (
      sensitive.test(token) ||
      /^(csrf_token|(?:temp|bios|current|new|old)_password|(?:cost|list|sales|settlement)_price)$/i.test(
        token,
      )
    );
  });
}

function scan(file) {
  const source = readFileSync(file, 'utf8');
  const { tokens: t, lines, ends, ignore } = tokenize(source);
  const findings = [];
  function report(start, end, rule) {
    const line = lines[start];
    if (ignore.has(line)) return;
    // Dấu vân tay của cả lời gọi đã chuẩn hóa, kể cả khi trải trên nhiều dòng.
    // Không ghi nguyên văn chuỗi vào baseline hoặc log.
    const code = t.slice(start, end + 1);
    const hash = createHash('sha256').update(JSON.stringify(code)).digest('hex');
    const snippet = code
      .map((s) => (/^['"\x60/]/.test(s) ? '…' : s))
      .join(' ')
      .slice(0, 160);
    findings.push({ file, line, rule, hash, snippet });
  }
  for (let i = 0; i < t.length; i++) {
    const name = t[i];
    const open = i + 1;
    if (t[open] !== '(' || !ends.has(open)) continue;
    const end = ends.get(open);
    if (name === 'expect') {
      let j = end + 1;
      while (t[j] === '.' && ['not', 'resolves', 'rejects'].includes(t[j + 1])) j += 2;
      if (t[j] !== '.' || !matchers.has(t[j + 1]) || !ends.has(j + 2)) continue;
      const expected = args(t, ends, j + 2);
      const property = t[j + 1] === 'toHaveProperty';
      if (
        property &&
        t.slice(end + 1, j).includes('not') &&
        expected.length === 1 &&
        /^['"]/.test(expected[0][0])
      )
        continue;
      if (
        args(t, ends, open).some((arg) => unsafe(arg)) ||
        expected.some((arg, k) => unsafe(arg, property && k === 0))
      ) {
        report(i, ends.get(j + 2), 'sensitive-expect');
      }
    } else if (name === 'waitForTimeout') {
      report(i, end, 'fixed-wait');
    } else if (name === 'setTimeout' && t[i - 2] !== 'test') {
      const params = args(t, ends, open);
      const delay = params[0]?.length === 1 && /^\d/.test(params[0][0]) ? params[0] : params[1];
      if (delay && /^\d[\d_]*(\.\d+)?$/.test(delay.join(''))) report(i, end, 'fixed-wait');
    } else if (name === 'fill' && t[i - 1] === '.') {
      // Chỉ xét chuỗi locator trực tiếp, không xét giá trị điền.
      let j = i - 2;
      while (t[j] === ')') {
        let k = j - 1;
        while (k >= 0 && ends.get(k) !== j) k--;
        if (k < 1) break;
        if (
          ['getByLabel', 'getByRole', 'locator', 'getByPlaceholder', 'getByTestId'].includes(
            t[k - 1],
          ) &&
          /password|mật\s+khẩu/i.test(t.slice(k + 1, j).join(' '))
        ) {
          report(k - 1, end, 'password-fill');
          break;
        }
        if (t[k - 2] !== '.') break;
        j = k - 3;
      }
    }
  }
  return findings;
}

const findings = [...tests()].sort().flatMap(scan);
const key = ({ file, rule, hash }) => JSON.stringify([file, rule, hash]);
if (process.argv.includes('--update-baseline')) {
  const entries = new Map();
  for (const { file, rule, hash, snippet } of findings) {
    const id = key({ file, rule, hash });
    if (!entries.has(id)) entries.set(id, { file, rule, hash, snippet, count: 0 });
    entries.get(id).count++;
  }
  writeFileSync(baseline, JSON.stringify([...entries.values()], null, 2) + '\n');
  console.log('Đã cập nhật nền. Soát từng thay đổi trước khi chấp nhận.');
}
const saved = existsSync(baseline) ? JSON.parse(readFileSync(baseline, 'utf8')) : [];
const remaining = new Map(saved.map((entry) => [key(entry), entry.count]));
let failures = 0;
for (const finding of findings) {
  const id = key(finding);
  if (remaining.get(id) > 0) {
    remaining.set(id, remaining.get(id) - 1);
    continue;
  }
  const { file, line, rule } = finding;
  console.error(`${file}:${line} ${rule} ${hints[rule]}`);
  failures++;
}
console.log(`test-safety — ${failures} mới, ${findings.length - failures} đã có trong nền.`);
console.log('Chỉ khi đã soát nợ cũ mới chạy node scripts/check-test-safety.js --update-baseline');
if (failures) process.exitCode = 1;
