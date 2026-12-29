// Luật thuần kiểm tra truy vết yêu cầu đặc tả → ca kiểm thử (không đọc tệp).
import { args, tokenize } from './test-source.js';

const REQUIREMENT_LINE_RE = /^\|\s*(FR-[A-Z0-9]+-\d+[a-z]?)\s*\|/;
const REQUIREMENT_ID_RE = /^FR-([A-Z0-9]+)-\d+[a-z]?$/;
const PHASE_RE = /^GĐ[3-7]$/;
const ISSUE_REF_RE = /^#[1-9]\d*$/;
const VALID_PENDING_PRS = new Set(['06b', '06c']);

const GROUP_ORDER = [
  'm1',
  'm2',
  'm3',
  'm4',
  'm5',
  'm6',
  'm7',
  'm8',
  'm9',
  'm10',
  'm11',
  'app',
];

const OFF_MODIFIERS = new Set(['skip', 'todo', 'fails', 'fixme']);
const CONDITIONAL_MODIFIERS = new Set(['skipIf', 'runIf']);
const PARAM_MODIFIERS = new Set(['each', 'for']);
const EXEC_MODIFIERS = new Set(['concurrent', 'sequential', 'serial', 'parallel']);
const INVALID_PREV_TOKENS = new Set([
  '.',
  '?.',
  'function',
  'class',
  'const',
  'let',
  'var',
  'import',
  'export',
  'typeof',
  'new',
]);

const ALLOWED_CONDITION_ATOMS = new Set([
  'HAS_POSTGRES',
  "process.env['TEST_DATABASE_URL']",
  "process.platform==='win32'",
  "process.platform!=='win32'",
]);

/** @returns {string[]} mã yêu cầu theo thứ tự, giữ cả mã lặp */
export function readRequirements(specText) {
  const result = [];
  for (const line of specText.split(/\r?\n/)) {
    const match = REQUIREMENT_LINE_RE.exec(line);
    if (match) result.push(match[1]);
  }
  return result;
}

function decodeTitle(titleTokens) {
  if (!titleTokens || titleTokens.length !== 1) return null;
  const raw = titleTokens[0];
  if (raw.length < 2) return null;
  const quote = raw[0];
  if ((quote !== "'" && quote !== '"' && quote !== '`') || raw.at(-1) !== quote) return null;

  const inner = raw.slice(1, -1);
  let out = '';
  for (let i = 0; i < inner.length; i++) {
    const ch = inner[i];
    if (ch !== '\\') {
      out += ch;
      continue;
    }
    if (i + 1 >= inner.length) return null;
    const next = inner[i + 1];
    if (next === "'" || next === '"' || next === '`' || next === '\\') {
      out += next;
      i += 1;
    } else if (next === 'n') {
      out += '\n';
      i += 1;
    } else if (next === 't') {
      out += '\t';
      i += 1;
    } else if (next === 'u') {
      const hex = inner.slice(i + 2, i + 6);
      if (!/^[0-9a-fA-F]{4}$/.test(hex)) return null;
      out += String.fromCharCode(Number.parseInt(hex, 16));
      i += 5;
    } else {
      return null;
    }
  }
  return out;
}

function skipGenericArgs(tokens, ends, start) {
  let depth = 1;
  let j = start;
  while (depth > 0 && ++j < tokens.length) {
    if (ends.has(j)) {
      j = ends.get(j);
      continue;
    }
    if (tokens[j] === '<') depth++;
    else if (tokens[j] === '>') depth--;
  }
  return depth === 0 ? j + 1 : -1;
}

function parseCallChain(tokens, ends, start) {
  const root = tokens[start];
  if (root !== 'it' && root !== 'test' && root !== 'describe') return null;
  if (INVALID_PREV_TOKENS.has(tokens[start - 1])) return null;

  let kind = 'case';
  let j = start + 1;
  if (root === 'describe') {
    kind = 'describe';
  } else if (root === 'test' && tokens[j] === '.' && tokens[j + 1] === 'describe') {
    kind = 'describe';
    j += 2;
  }

  let off = false;
  let only = false;
  const conditions = [];

  while (tokens[j] === '.') {
    const mod = tokens[j + 1];
    if (!mod) return null;
    if (OFF_MODIFIERS.has(mod)) {
      off = true;
      j += 2;
    } else if (mod === 'only') {
      only = true;
      j += 2;
    } else if (CONDITIONAL_MODIFIERS.has(mod)) {
      const openCond = j + 2;
      if (tokens[openCond] !== '(' || !ends.has(openCond)) return null;
      const closeCond = ends.get(openCond);
      conditions.push(tokens.slice(openCond + 1, closeCond).join(''));
      j = closeCond + 1;
    } else if (PARAM_MODIFIERS.has(mod)) {
      j += 2;
      if (tokens[j] === '<') {
        j = skipGenericArgs(tokens, ends, j);
        if (j === -1) return null;
      }
      if (tokens[j]?.startsWith('`')) {
        j += 1;
      } else if (tokens[j] === '(' && ends.has(j)) {
        j = ends.get(j) + 1;
      } else {
        return null;
      }
    } else if (EXEC_MODIFIERS.has(mod)) {
      j += 2;
    } else {
      return null;
    }
  }

  if (tokens[j] !== '(' || !ends.has(j)) return null;
  const open = j;
  const close = ends.get(open);
  if (tokens[close + 1] === '{') return null;
  const callArgs = args(tokens, ends, open);
  if (callArgs.length === 0) return null;

  return { kind, open, close, callArgs, off, only, conditions };
}

/**
 * condition: biểu thức trong skipIf, runIf; có hai lớp thì nối bằng "&&". Chỉ có khi state là 'conditional'.
 * @returns {{ title: string|null, line: number, state: 'run'|'conditional'|'off', condition?: string }[]}
 */
export function readCases(sourceText) {
  const { tokens, lines, ends } = tokenize(sourceText.replace(/\r\n/g, '\n'));
  const describeStack = [];
  const rawCases = [];
  let fileHasOnly = false;

  for (let i = 0; i < tokens.length; i++) {
    while (describeStack.length > 0 && describeStack.at(-1).close < i) {
      describeStack.pop();
    }
    const call = parseCallChain(tokens, ends, i);
    if (!call) continue;

    if (call.only) fileHasOnly = true;

    if (call.kind === 'describe') {
      describeStack.push({
        close: call.close,
        off: call.off,
        only: call.only,
        conditions: call.conditions,
      });
      continue;
    }

    const isOff = call.off || describeStack.some((d) => d.off);
    const isOnly = call.only || describeStack.some((d) => d.only);
    const conditions = [
      ...describeStack.flatMap((d) => d.conditions),
      ...call.conditions,
    ];

    rawCases.push({
      title: decodeTitle(call.callArgs[0]),
      line: lines[i],
      isOff,
      isOnly,
      conditions,
    });
  }

  return rawCases.map(({ title, line, isOff, isOnly, conditions }) => {
    if (isOff || (fileHasOnly && !isOnly)) {
      return { title, line, state: 'off' };
    }
    if (conditions.length > 0) {
      return { title, line, state: 'conditional', condition: conditions.join('&&') };
    }
    return { title, line, state: 'run' };
  });
}

/** Tìm khóa cấp 1 bị lặp trong văn bản JSON (JSON.parse nuốt mất khóa trước). */
export function findDuplicateJsonKeys(jsonText) {
  const seen = new Set();
  const duplicates = [];
  const reported = new Set();
  let depth = 0;
  let i = 0;

  while (i < jsonText.length) {
    const ch = jsonText[i];
    if (ch === '{') {
      depth++;
      i++;
    } else if (ch === '}') {
      depth--;
      i++;
    } else if (ch === '"') {
      let end = i + 1;
      while (end < jsonText.length) {
        if (jsonText[end] === '\\') {
          end += 2;
          continue;
        }
        if (jsonText[end] === '"') break;
        end++;
      }
      const raw = jsonText.slice(i, end + 1);
      let next = end + 1;
      while (next < jsonText.length && /\s/.test(jsonText[next])) next++;
      if (depth === 1 && jsonText[next] === ':') {
        try {
          const key = JSON.parse(raw);
          if (seen.has(key)) {
            if (!reported.has(key)) {
              reported.add(key);
              duplicates.push(key);
            }
          } else {
            seen.add(key);
          }
        } catch {
          // Để JSON.parse bên ngoài báo lỗi cú pháp.
        }
      }
      i = end + 1;
    } else {
      i++;
    }
  }

  return duplicates;
}

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function expectedGroupOf(reqId) {
  const match = REQUIREMENT_ID_RE.exec(reqId);
  return match ? match[1].toLowerCase() : null;
}

export function orderedGroupNames(groups) {
  const keys = Object.keys(groups);
  const rank = (name) => {
    const idx = GROUP_ORDER.indexOf(name);
    return idx === -1 ? GROUP_ORDER.length : idx;
  };
  return keys.sort((a, b) => {
    const diff = rank(a) - rank(b);
    return diff !== 0 ? diff : a.localeCompare(b);
  });
}

function wrapsWholeExpr(expr) {
  let depth = 0;
  let quote = null;
  for (let i = 0; i < expr.length; i++) {
    const ch = expr[i];
    if (quote) {
      if (ch === '\\') {
        i++;
      } else if (ch === quote) {
        quote = null;
      }
      continue;
    }
    if (ch === "'" || ch === '"' || ch === '`') {
      quote = ch;
    } else if (ch === '(') {
      depth++;
    } else if (ch === ')') {
      depth--;
      if (depth === 0 && i < expr.length - 1) return false;
    }
  }
  return depth === 0;
}

function splitTopLevelLogical(expr) {
  const parts = [];
  let depth = 0;
  let quote = null;
  let start = 0;
  for (let i = 0; i < expr.length; i++) {
    const ch = expr[i];
    if (quote) {
      if (ch === '\\') {
        i++;
      } else if (ch === quote) {
        quote = null;
      }
      continue;
    }
    if (ch === "'" || ch === '"' || ch === '`') {
      quote = ch;
    } else if (ch === '(' || ch === '[' || ch === '{') {
      depth++;
    } else if (ch === ')' || ch === ']' || ch === '}') {
      depth--;
    } else if (
      depth === 0 &&
      ((ch === '&' && expr[i + 1] === '&') || (ch === '|' && expr[i + 1] === '|'))
    ) {
      parts.push(expr.slice(start, i));
      start = i + 2;
      i++;
    }
  }
  parts.push(expr.slice(start));
  return parts;
}

function isAllowedCondition(expr) {
  let s = expr.trim();
  if (!s) return false;
  for (;;) {
    if (s.startsWith('!')) {
      s = s.slice(1);
      continue;
    }
    if (s.startsWith('(') && s.endsWith(')') && wrapsWholeExpr(s)) {
      s = s.slice(1, -1);
      continue;
    }
    break;
  }
  if (!s) return false;
  const parts = splitTopLevelLogical(s);
  if (parts.length > 1) return parts.every(isAllowedCondition);
  return ALLOWED_CONDITION_ATOMS.has(s);
}

function levenshtein(a, b) {
  const m = a.length;
  const n = b.length;
  const prev = Array.from({ length: n + 1 }, (_, j) => j);
  const curr = new Array(n + 1);
  for (let i = 1; i <= m; i++) {
    curr[0] = i;
    for (let j = 1; j <= n; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      curr[j] = Math.min(prev[j] + 1, curr[j - 1] + 1, prev[j - 1] + cost);
    }
    for (let j = 0; j <= n; j++) prev[j] = curr[j];
  }
  return prev[n];
}

function closestTitle(target, cases) {
  const unique = [...new Set(cases.map((c) => c.title).filter((t) => typeof t === 'string'))];
  let best = null;
  let bestDist = Infinity;
  for (const candidate of unique) {
    const dist = levenshtein(target, candidate);
    if (dist < bestDist || (dist === bestDist && best !== null && candidate < best)) {
      bestDist = dist;
      best = candidate;
    }
  }
  return best;
}

/**
 * @param {{ requirements: string[], groups: Record<string, object>, casesOf: (file: string) => ReturnType<typeof readCases> | null, duplicateKeys?: { group: string, id: string }[] }} input
 * @returns {{ rule: string, id: string, message: string }[]} rỗng là đạt
 */
export function checkTraceability({ requirements, groups, casesOf, duplicateKeys = [] }) {
  const errors = [];
  const reqSet = new Set();
  const dupSpecReported = new Set();

  for (const reqId of requirements) {
    if (reqSet.has(reqId)) {
      if (!dupSpecReported.has(reqId)) {
        dupSpecReported.add(reqId);
        errors.push({
          rule: 'duplicate',
          id: reqId,
          message: `Mã yêu cầu ${reqId} bị lặp trong đặc tả; xóa hoặc đổi mã lặp.`,
        });
      }
    } else {
      reqSet.add(reqId);
    }
  }

  for (const { group, id } of duplicateKeys) {
    errors.push({
      rule: 'duplicate',
      id,
      message: `Khóa ${id} bị lặp trong cùng tệp scripts/traceability/${group}.json; giữ một khai báo duy nhất.`,
    });
  }

  const groupNames = orderedGroupNames(groups);
  const locations = new Map();
  for (const group of groupNames) {
    const entries = groups[group];
    if (!isPlainObject(entries)) continue;
    for (const reqId of Object.keys(entries)) {
      if (!locations.has(reqId)) locations.set(reqId, []);
      locations.get(reqId).push(group);
    }
  }

  for (const reqId of reqSet) {
    if (!locations.has(reqId)) {
      const expected = expectedGroupOf(reqId);
      errors.push({
        rule: 'missing',
        id: reqId,
        message: `Thiếu ${reqId} trong scripts/traceability/${expected ?? '<nhóm>'}.json; khai báo trạng thái cho mã này.`,
      });
    }
  }

  const dupCrossReported = new Set();
  const seenConditionIds = new Set();
  const caseCache = new Map();
  const loadCases = (file) => {
    if (!caseCache.has(file)) caseCache.set(file, casesOf(file));
    return caseCache.get(file);
  };

  for (const group of groupNames) {
    const entries = groups[group];
    if (!isPlainObject(entries)) {
      errors.push({
        rule: 'shape',
        id: group,
        message: `Tệp nhóm ${group} phải là đối tượng JSON.`,
      });
      continue;
    }

    for (const [reqId, entry] of Object.entries(entries)) {
      if (!reqSet.has(reqId)) {
        errors.push({
          rule: 'unknown',
          id: reqId,
          message: `Mã ${reqId} trong ${group}.json không có trong đặc tả; xóa hoặc sửa đúng mã.`,
        });
        continue;
      }

      const locs = locations.get(reqId);
      if (locs.length > 1) {
        if (dupCrossReported.has(reqId)) continue;
        dupCrossReported.add(reqId);
        errors.push({
          rule: 'duplicate',
          id: reqId,
          message: `Mã ${reqId} xuất hiện ở nhiều tệp (${locs.join(', ')}); chỉ giữ ở ${expectedGroupOf(reqId)}.json.`,
        });
      } else {
        const expected = expectedGroupOf(reqId);
        if (expected && expected !== group) {
          errors.push({
            rule: 'duplicate',
            id: reqId,
            message: `Mã ${reqId} đang nằm sai nhóm (${group}.json); chuyển sang ${expected}.json.`,
          });
        }
      }

      if (!isPlainObject(entry)) {
        errors.push({
          rule: 'shape',
          id: reqId,
          message: `Giá trị của ${reqId} phải là đối tượng JSON.`,
        });
        continue;
      }

      const { status } = entry;
      if (status !== 'due' && status !== 'pending' && status !== 'later') {
        errors.push({
          rule: 'shape',
          id: reqId,
          message: `status của ${reqId} phải là "due", "pending" hoặc "later".`,
        });
        continue;
      }

      const allowedKeys =
        status === 'due'
          ? new Set(['status', 'conditions'])
          : status === 'pending'
            ? new Set(['status', 'pr'])
            : new Set(['status', 'phase']);

      const extraKeys = Object.keys(entry).filter((k) => !allowedKeys.has(k));
      if (extraKeys.length > 0) {
        errors.push({
          rule: 'shape',
          id: reqId,
          message: `Trường không hợp lệ ở ${reqId}: ${extraKeys.join(', ')}; xóa trường thừa.`,
        });
      }

      if (status === 'pending') {
        if (!VALID_PENDING_PRS.has(entry.pr)) {
          errors.push({
            rule: 'shape',
            id: reqId,
            message: `${reqId} ở trạng thái pending cần pr là "06b" hoặc "06c".`,
          });
        }
        continue;
      }

      if (status === 'later') {
        if (typeof entry.phase !== 'string' || !PHASE_RE.test(entry.phase)) {
          errors.push({
            rule: 'shape',
            id: reqId,
            message: `${reqId} ở trạng thái later cần phase từ "GĐ3" đến "GĐ7".`,
          });
        }
        continue;
      }

      // status === 'due'
      if (!Array.isArray(entry.conditions) || entry.conditions.length === 0) {
        errors.push({
          rule: 'shape',
          id: reqId,
          message: `${reqId} ở trạng thái due phải có mảng conditions không rỗng.`,
        });
        continue;
      }

      for (const cond of entry.conditions) {
        if (!isPlainObject(cond)) {
          errors.push({
            rule: 'shape',
            id: reqId,
            message: `Mỗi phần tử trong conditions của ${reqId} phải là đối tượng JSON.`,
          });
          continue;
        }

        const validId =
          typeof cond.id === 'string' &&
          cond.id.startsWith(`${reqId}.`) &&
          cond.id.length > reqId.length + 1;
        const condId = validId ? cond.id : reqId;

        if (!validId) {
          errors.push({
            rule: 'shape',
            id: reqId,
            message: `Mã điều kiện "${String(cond.id ?? '')}" phải bắt đầu bằng "${reqId}." và có phần đuôi.`,
          });
        } else if (seenConditionIds.has(cond.id)) {
          errors.push({
            rule: 'shape',
            id: cond.id,
            message: `Mã điều kiện ${cond.id} bị lặp; đặt mã duy nhất.`,
          });
        } else {
          seenConditionIds.add(cond.id);
        }

        const condAllowedKeys = new Set(['id', 'text', 'tests', 'gap', 'later']);
        const condExtra = Object.keys(cond).filter((k) => !condAllowedKeys.has(k));
        if (condExtra.length > 0) {
          errors.push({
            rule: 'shape',
            id: condId,
            message: `Trường lạ trong điều kiện ${condId}: ${condExtra.join(', ')}.`,
          });
        }

        if (typeof cond.text !== 'string' || cond.text.trim().length === 0) {
          errors.push({
            rule: 'shape',
            id: condId,
            message: `Điều kiện ${condId} thiếu câu mô tả text không rỗng.`,
          });
        }

        const modes = ['tests', 'gap', 'later'].filter((k) => Object.hasOwn(cond, k));
        if (modes.length !== 1) {
          errors.push({
            rule: 'shape',
            id: condId,
            message: `Điều kiện ${condId} phải có đúng một trong ba trường: tests, gap hoặc later.`,
          });
          continue;
        }

        const mode = modes[0];
        if (mode === 'gap') {
          if (typeof cond.gap !== 'string' || !ISSUE_REF_RE.test(cond.gap)) {
            errors.push({
              rule: 'shape',
              id: condId,
              message: `Trường gap của ${condId} phải có dạng #<số issue dương> (không dùng #0).`,
            });
          }
          continue;
        }

        if (mode === 'later') {
          if (typeof cond.later !== 'string' || !PHASE_RE.test(cond.later)) {
            errors.push({
              rule: 'shape',
              id: condId,
              message: `Trường later của ${condId} phải là giai đoạn từ "GĐ3" đến "GĐ7".`,
            });
          }
          continue;
        }

        // mode === 'tests'
        if (!Array.isArray(cond.tests) || cond.tests.length === 0) {
          errors.push({
            rule: 'shape',
            id: condId,
            message: `Trường tests của ${condId} phải là mảng không rỗng.`,
          });
          continue;
        }

        for (const ref of cond.tests) {
          if (
            !isPlainObject(ref) ||
            Object.keys(ref).some((k) => k !== 'file' && k !== 'title') ||
            typeof ref.file !== 'string' ||
            ref.file.length === 0 ||
            ref.file.includes('\\') ||
            ref.file.startsWith('/') ||
            ref.file.startsWith('./') ||
            typeof ref.title !== 'string' ||
            ref.title.length === 0
          ) {
            errors.push({
              rule: 'shape',
              id: condId,
              message: `Mục tests của ${condId} phải gồm đúng { file (dùng "/"), title } không rỗng.`,
            });
            continue;
          }

          const cases = loadCases(ref.file);
          if (cases === null) {
            errors.push({
              rule: 'test-missing',
              id: condId,
              message: `Không tìm thấy tệp kiểm thử "${ref.file}"; kiểm tra lại đường dẫn.`,
            });
            continue;
          }

          const matches = cases.filter((c) => c.title === ref.title);
          if (matches.length === 0) {
            const suggestion = closestTitle(ref.title, cases);
            const hint = suggestion ? ` Gần nhất: "${suggestion}".` : '';
            errors.push({
              rule: 'test-missing',
              id: condId,
              message: `Không tìm thấy ca "${ref.title}" trong ${ref.file}.${hint}`,
            });
          } else if (matches.length > 1) {
            errors.push({
              rule: 'test-ambiguous',
              id: condId,
              message: `Có ${matches.length} ca cùng tiêu đề "${ref.title}" trong ${ref.file}; chọn ca khác hoặc đổi tiêu đề cho duy nhất.`,
            });
          } else {
            const found = matches[0];
            if (found.state === 'off') {
              errors.push({
                rule: 'test-off',
                id: condId,
                message: `Ca "${ref.title}" (${ref.file}:${found.line}) đang bị tắt (skip/todo/fails/fixme/only); bật lại hoặc đổi ca.`,
              });
            } else if (found.state === 'conditional') {
              if (!isAllowedCondition(found.condition ?? '')) {
                errors.push({
                  rule: 'test-condition',
                  id: condId,
                  message: `Ca "${ref.title}" (${ref.file}:${found.line}) có điều kiện "${found.condition}" ngoài danh sách cho phép.`,
                });
              }
            }
          }
        }
      }
    }
  }

  return errors;
}

/**
 * met, gap: số điều kiện. later: số điều kiện và số yêu cầu `later`. pending: số yêu cầu.
 * @returns {{ group: string, met: number, gap: number, later: number, pending: number }[]}
 */
export function summarize(groups) {
  return orderedGroupNames(groups).map((group) => {
    let met = 0;
    let gap = 0;
    let later = 0;
    let pending = 0;
    const entries = groups[group];
    if (isPlainObject(entries)) {
      for (const entry of Object.values(entries)) {
        if (!isPlainObject(entry)) continue;
        if (entry.status === 'pending') {
          pending++;
        } else if (entry.status === 'later') {
          later++;
        } else if (entry.status === 'due' && Array.isArray(entry.conditions)) {
          for (const cond of entry.conditions) {
            if (!isPlainObject(cond)) continue;
            if (Object.hasOwn(cond, 'tests')) met++;
            else if (Object.hasOwn(cond, 'gap')) gap++;
            else if (Object.hasOwn(cond, 'later')) later++;
          }
        }
      }
    }
    return { group, met, gap, later, pending };
  });
}
