// Hàm dùng chung để duyệt tệp kiểm thử, tách token và lấy đối số lời gọi.
import { readdirSync } from 'node:fs';

const skipped = new Set(['node_modules', 'dist', '.git', 'reference', '.pnpm-store']);

export function* tests(dir = '') {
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

export const closing = new Map([
  ['(', ')'],
  ['[', ']'],
  ['{', '}'],
]);

export function tokenize(source, interpolation = false) {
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
export function args(tokens, ends, open) {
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
