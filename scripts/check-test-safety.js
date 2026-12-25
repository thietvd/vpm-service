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
  'unsafe-safe-message': 'Truyền chuỗi cố định làm thông điệp cuối của helper expectSafe.',
  'request-header-expect': 'So header hoặc request trong bộ nhớ rồi dùng expectSafe với boolean.',
  'custom-deep-equal': 'Dùng expectSafeEqual thay cho hàm so sánh sâu tự viết.',
};
const safeHelpers = new Set([
  'expectSafe',
  'expectSafeEqual',
  'expectSafeThrow',
  'expectSafeRejects',
  'expectK7Invalidated',
  'expectK7Untouched',
]);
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
  /^(password|passwd|csrf|token|secret|bios|oldVal|newVal|old_value|new_value|allItems|snapshot|price|tempPassword|csrf_token|password_hash|token_hash|bios_password_enc|biosPasswordEnc|(?:temp|bios|current|new|old)_password|(?:cost|list|sales|settlement)_price)$/i;
// Ranh giới từ camelCase để không khớp passwordless, tokenizer hoặc cờ snake_case.
const camelSensitive =
  /^(?:[pP]assword|[pP]asswd|[tT]oken|[sS]ecret|[pP]rice)[A-Z]|(?:Password|Passwd|Token|Secret|Price|Pwd(?:Input)?)$/;
const locators = new Set([
  'getByLabel',
  'getByLabelText',
  'getByRole',
  'locator',
  'getByPlaceholder',
  'getByTestId',
]);
const passwordLabel = /password|mật\s+khẩu/i;
const skipped = new Set(['node_modules', 'dist', '.git', 'reference', '.pnpm-store']);

function* tests(dir = '') {
  for (const entry of readdirSync(dir || '.', { withFileTypes: true })) {
    const file = dir + entry.name;
    if (entry.isDirectory()) {
      if (!skipped.has(entry.name)) yield* tests(file + '/');
    } else if (
      entry.isFile() &&
      (/\.test\.tsx?$/.test(file) || /(^|\/)e2e\/.*\.tsx?$/.test(file))
    ) {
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

function tokenize(source, interpolation = false) {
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
    if (interpolation && !stack.length) return { tokens, size: match.index + token.length };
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
  if (outer.some((t) => ['===', '!==', '==', '!=', 'in', 'instanceof'].includes(t))) return true;
  if (outer.includes('+')) return false;
  if (['!', 'typeof'].includes(outer[0])) return true;
  // Mã HTTP của Supertest và Playwright, kể cả khi đã gửi CSRF trong header.
  if (expr.at(-1) === 'status' && expr.at(-2) === '.') return true;
  if (expr.slice(-4).join(' ') === '. status ( )') return true;
  if (['length', 'disabled'].includes(expr.at(-1)) && ['.', '?.'].includes(expr.at(-2)))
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
        // Các hàm trả về boolean trong bộ kiểm thử API.
        'verifyPassword',
        'workbookContainsAny',
        'sameAuditRows',
        'hasExactPrices',
      ].includes(outer.at(-1)))
  );
}

// Dùng lại bộ tách token để bỏ qua cả ngoặc trong chuỗi và chú thích của nội suy.
function unsafeTemplate(token, check = unsafe) {
  for (let i = 1; i < token.length - 1; i++) {
    if (token[i] === '\\') {
      i++;
      continue;
    }
    if (!token.startsWith('${', i)) continue;
    const { tokens, size } = tokenize(token.slice(i + 1, -1), true);
    if (check(tokens.slice(1, size ? -1 : undefined))) return true;
    if (size) i += size;
  }
  return false;
}

function passwordLocator(expr, open) {
  // Testing Library cho phép getByLabelText<HTMLInputElement>(...).
  if (expr[open] === '<' && expr[open + 2] === '>') open += 3;
  if (expr[open] !== '(') return false;
  let depth = 1;
  for (let j = open + 1; j < expr.length; j++) {
    if (expr[j] === '(') depth++;
    if (expr[j] === ')' && --depth === 0) return false;
    if (passwordLabel.test(expr[j])) return true;
  }
  return false;
}

// Chỉ miễn phép so cụ thể trên số đếm, cờ và nhãn lỗi. Không miễn tên biến
// nếu nó xuất hiện trong DTO, đối số khác hoặc ở vế phải của matcher.
function safeMeasurement(expr, matcher, expected) {
  const value = expr.join(' ');
  if (matcher === 'toContain') {
    return /^document \. getElementById \( \w+ErrId (?:! )?\) \??\. textContent$/.test(value);
  }
  if (matcher !== 'toBe' || expected.length !== 1) return false;
  if (value === 'passwordPosts') return /^\d+$/.test(expected[0].join(' '));
  if (value === 'summary . leakedSecret') return /^(true|false)$/.test(expected[0].join(' '));
  return /^[\w$]+ \. length(?: \+ [\w$]+ \. length)+$/.test(value);
}

function unsafe(expr, property = false) {
  if (safeResult(expr)) return false;
  return expr.some((token, i) => {
    if (locators.has(token) && passwordLocator(expr, i + 1)) return true;
    if (/^['"\x60]/.test(token)) {
      if (token.startsWith('\x60') && /\$\{/.test(token)) {
        return unsafeTemplate(token);
      }
      const field = expr[i - 1] === '[' && /^[\w$)\]]/.test(expr[i - 2] ?? '');
      if (!property && !field && expr[i + 1] !== ':') return false;
      token = token.slice(1, -1);
    }
    return sensitive.test(token) || camelSensitive.test(token);
  });
}

function fixedMessage(arg) {
  if (arg?.length !== 1) return false;
  const [token] = arg;
  // Định danh trơn (tham số helper, hằng thông điệp) được phép; chỉ chặn ghép chuỗi và nội suy.
  return (
    /^['"]/.test(token) ||
    (token.startsWith('`') && !token.includes('${')) ||
    /^[A-Za-z_$][\w$]*$/.test(token)
  );
}

function requestSubject(expr, matcher) {
  if (expr.length === 1 && ['calls', 'requests', 'fetchCalls'].includes(expr[0])) {
    return matcher !== 'toHaveLength';
  }
  // Chỉ lấy mã trạng thái, cờ ok hoặc độ dài của phản hồi thì không in header.
  const last = expr[expr.length - 1];
  if (['.', '?.'].includes(expr[expr.length - 2]) && ['status', 'ok', 'length'].includes(last)) {
    return false;
  }
  return expr.some(
    (token, i) =>
      (token === 'getHeader' && expr[i + 1] === '(') ||
      (token === 'headers' && ['.', '?.'].includes(expr[i - 1]) && i === expr.length - 1) ||
      /x-csrf-token/i.test(token) ||
      (token.startsWith('`') && unsafeTemplate(token, requestSubject)),
  );
}

// Chỉ xét phần khai báo, tránh nhầm lời gọi hay biến nhận một hàm có sẵn.
function deepEqualDeclaration(t, ends, i) {
  if (!/^(?:is)?deep.?equal$|^isEqual$/i.test(t[i])) return;
  if (t[i - 1] === 'function') return i;
  if (t[i - 1] !== 'const') return;
  let j = i + 1;
  if (t[j] === ':') {
    while (j < t.length && !['=', ';'].includes(t[j])) j = (ends.get(j) ?? j) + 1;
  }
  if (t[j] !== '=') return;
  j++;
  if (t[j] === 'async') j++;
  if (t[j] === '<') {
    let depth = 1;
    while (depth && ++j < t.length) {
      if (t[j] === '<') depth++;
      if (t[j] === '>') depth--;
    }
    j++;
  }
  if (t[j] === '(' && ends.has(j)) j = ends.get(j) + 1;
  else if (/^[\w$]+$/.test(t[j])) j++;
  else return;
  if (t[j] === ':') {
    while (j < t.length && !['=>', ';'].includes(t[j])) j = (ends.get(j) ?? j) + 1;
  }
  if (t[j] === '=>') return j;
}

function scan(file) {
  const source = readFileSync(file, 'utf8').replace(/\r\n/g, '\n');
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
    const declaration = deepEqualDeclaration(t, ends, i);
    if (declaration !== undefined) report(i - 1, declaration, 'custom-deep-equal');
    const modifier = name === 'expect' && t[i + 1] === '.' ? t[i + 2] : undefined;
    let open = ['soft', 'poll'].includes(modifier) ? i + 3 : i + 1;
    // Bỏ qua tham số kiểu `expectSafeEqual<T>(...)` để vẫn kiểm thông điệp.
    if (safeHelpers.has(name) && t[open] === '<') {
      let depth = 1;
      while (depth && ++open < t.length) {
        if (t[open] === '<') depth++;
        if (t[open] === '>') depth--;
      }
      open++;
    }
    if (t[open] !== '(' || !ends.has(open)) continue;
    const end = ends.get(open);
    if (safeHelpers.has(name) && t[i - 1] !== 'function') {
      if (!fixedMessage(args(t, ends, open).at(-1))) report(i, end, 'unsafe-safe-message');
    } else if (name === 'expect') {
      let j = end + 1;
      while (t[j] === '.' && ['not', 'resolves', 'rejects'].includes(t[j + 1])) j += 2;
      const params = args(t, ends, open);
      const matcher = t[j] === '.' && ends.has(j + 2) ? t[j + 1] : undefined;
      if (requestSubject(params[0] ?? [], matcher)) {
        report(i, matcher ? ends.get(j + 2) : end, 'request-header-expect');
      }
      if (!matchers.has(matcher)) continue;
      const expected = args(t, ends, j + 2);
      const property = matcher === 'toHaveProperty';
      const absentField =
        property &&
        t.slice(end + 1, j).includes('not') &&
        expected.length === 1 &&
        expected[0].length === 1 &&
        /^['"]/.test(expected[0].at(0));
      if (
        params.some((arg, k) => {
          if (k !== 0) return unsafe(arg);
          if (modifier === 'poll') {
            const start = arg[0] === 'async' ? 1 : 0;
            if (arg.slice(start, start + 3).join(' ') === '( ) =>')
              return unsafe(arg.slice(start + 3));
          }
          return unsafe(arg) && !safeMeasurement(arg, matcher, expected);
        }) ||
        (!absentField && expected.some((arg, k) => unsafe(arg, property && k === 0)))
      ) {
        report(i, ends.get(j + 2), 'sensitive-expect');
      }
    } else if (name === 'waitForTimeout') {
      report(i, end, 'fixed-wait');
    } else if (
      name === 'setTimeout' &&
      (!['.', '?.'].includes(t[i - 1]) ||
        ['window', 'globalThis', 'global', 'self'].includes(t[i - 2]))
    ) {
      const params = args(t, ends, open);
      // timers/promises nhận thời gian ở đối số đầu, timer có callback nhận ở vị trí thứ hai.
      if (
        params
          .slice(0, 2)
          .some(
            (delay) => /^[\d_()+*/.-]+$/.test(delay.join('')) && delay.some((s) => /^\d/.test(s)),
          )
      ) {
        report(i, end, 'fixed-wait');
      }
    } else if (name === 'fill' && t[i - 1] === '.') {
      // Chỉ xét chuỗi locator trực tiếp, không xét giá trị điền.
      let j = i - 2;
      while (t[j] === ')') {
        let k = j - 1;
        while (k >= 0 && ends.get(k) !== j) k--;
        if (k < 1) break;
        if (locators.has(t[k - 1]) && passwordLocator(t, k)) {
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
