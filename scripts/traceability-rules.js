// Luật thuần kiểm tra truy vết yêu cầu đặc tả → ca kiểm thử (không đọc tệp).
import ts from 'typescript';

const REQUIREMENT_LINE_RE = /^\|\s*(FR-[A-Z0-9]+-\d+[a-z]?)\s*\|/;
const APPENDIX_B_HEADING_RE = /^##\s+Phụ lục B\b/;
const REQUIREMENT_ID_RE = /^FR-([A-Z0-9]+)-\d+[a-z]?$/;
const PHASE_RE = /^GĐ[3-7]$/;
const ISSUE_REF_RE = /^#[1-9]\d*$/;
const EXEMPT_ISSUE_RE = /#[1-9]\d*\b/;
const TEST_CODE_RE = /^(?:\d{3} )?([A-Z][A-Z0-9_]*)(?= |$)/;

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
const BODY_SKIP_METHODS = new Set(['skip', 'fixme', 'fail']);

const PG_ATOM = 'postgres';
const WIN_ATOM = 'win32';
/** `HAS_POSTGRES` là `Boolean(process.env['TEST_DATABASE_URL'])`, nên hai cách viết là cùng một điều kiện. */
const ALLOWED_CONDITION_ATOMS = new Map([
  ['HAS_POSTGRES', { atom: PG_ATOM, value: true }],
  ["process.env['TEST_DATABASE_URL']", { atom: PG_ATOM, value: true }],
  ["process.platform==='win32'", { atom: WIN_ATOM, value: true }],
  ["process.platform!=='win32'", { atom: WIN_ATOM, value: false }],
]);
/** Mọi môi trường chạy kiểm thử có thể có. */
const CONDITION_ENVS = [true, false].flatMap((postgres) =>
  [true, false].map((win32) => ({ [PG_ATOM]: postgres, [WIN_ATOM]: win32 })),
);

const notExpr = (expr) => `!(${expr})`;
const andExpr = (parts) =>
  parts.length === 1 ? parts[0] : parts.map((part) => `(${part})`).join('&&');

/** @returns {string[]} mã yêu cầu theo thứ tự, giữ cả mã lặp, dừng ở tiêu đề Phụ lục B */
export function readRequirements(specText) {
  const result = [];
  for (const line of specText.split(/\r?\n/)) {
    if (APPENDIX_B_HEADING_RE.test(line)) break;
    const match = REQUIREMENT_LINE_RE.exec(line);
    if (match) result.push(match[1]);
  }
  return result;
}

function decodeRawChunk(inner) {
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

function decodeTitleNode(expr, sf, sourceText) {
  if (!expr) return null;
  if (ts.isStringLiteral(expr) || ts.isNoSubstitutionTemplateLiteral(expr)) {
    const raw = sourceText.slice(expr.getStart(sf), expr.getEnd());
    if (raw.length < 2) return null;
    return decodeRawChunk(raw.slice(1, -1));
  }
  if (ts.isTemplateExpression(expr)) {
    const headRaw = sourceText.slice(expr.head.getStart(sf), expr.head.getEnd());
    if (!headRaw.startsWith('`') || !headRaw.endsWith('${')) return null;
    const headText = decodeRawChunk(headRaw.slice(1, -2));
    if (headText === null) return null;
    let out = headText;
    for (const span of expr.templateSpans) {
      const exprText = sourceText.slice(span.expression.getStart(sf), span.expression.getEnd());
      out += `\${${exprText}}`;
      const litRaw = sourceText.slice(span.literal.getStart(sf), span.literal.getEnd());
      const inner = ts.isTemplateMiddle(span.literal)
        ? litRaw.slice(1, -2)
        : litRaw.slice(1, -1);
      const decoded = decodeRawChunk(inner);
      if (decoded === null) return null;
      out += decoded;
    }
    return out;
  }
  return null;
}

function compactExpr(node, sf, sourceText) {
  const raw = sourceText.slice(node.getStart(sf), node.getEnd());
  const scanner = ts.createScanner(ts.ScriptTarget.Latest, true, ts.LanguageVariant.Standard, raw);
  const parts = [];
  for (;;) {
    const token = scanner.scan();
    if (token === ts.SyntaxKind.EndOfFileToken) break;
    parts.push(scanner.getTokenText());
  }
  return parts.join('');
}

function unwrapExpr(node) {
  let cur = node;
  while (
    cur &&
    (ts.isParenthesizedExpression(cur) ||
      ts.isAsExpression(cur) ||
      ts.isSatisfiesExpression(cur) ||
      ts.isTypeAssertionExpression(cur))
  ) {
    cur = cur.expression;
  }
  return cur;
}

function constantBoolExpr(node) {
  if (!node) return null;
  const inner = unwrapExpr(node);
  if (!inner) return null;
  if (inner.kind === ts.SyntaxKind.TrueKeyword) return true;
  if (inner.kind === ts.SyntaxKind.FalseKeyword) return false;
  if (ts.isPrefixUnaryExpression(inner) && inner.operator === ts.SyntaxKind.ExclamationToken) {
    const sub = constantBoolExpr(inner.operand);
    return sub === null ? null : !sub;
  }
  return null;
}

function isLiteralEmptyArray(node) {
  const inner = unwrapExpr(node);
  return Boolean(inner && ts.isArrayLiteralExpression(inner) && inner.elements.length === 0);
}

function findCallbackArg(callArgs) {
  for (let i = callArgs.length - 1; i >= 1; i--) {
    const arg = unwrapExpr(callArgs[i]);
    if (arg && (ts.isArrowFunction(arg) || ts.isFunctionExpression(arg))) {
      return arg;
    }
  }
  return null;
}

function parseTestOrDescribeCall(callExpr, sf, sourceText) {
  if (callExpr.arguments.length === 0) return null;

  const steps = [];
  let cur = callExpr.expression;
  while (cur) {
    if (ts.isIdentifier(cur)) {
      steps.push({ type: 'root', name: cur.text, node: cur });
      break;
    }
    if (ts.isPropertyAccessExpression(cur)) {
      steps.push({ type: 'prop', name: cur.name.text });
      cur = cur.expression;
    } else if (ts.isCallExpression(cur) && ts.isPropertyAccessExpression(cur.expression)) {
      steps.push({ type: 'callMod', name: cur.expression.name.text, args: cur.arguments });
      cur = cur.expression.expression;
    } else if (ts.isTaggedTemplateExpression(cur) && ts.isPropertyAccessExpression(cur.tag)) {
      steps.push({ type: 'tagMod', name: cur.tag.name.text, template: cur.template });
      cur = cur.tag.expression;
    } else {
      return null;
    }
  }

  steps.reverse();
  const root = steps[0];
  if (!root || root.type !== 'root') return null;
  if (root.name !== 'it' && root.name !== 'test' && root.name !== 'describe') return null;

  let kind = 'case';
  let startIndex = 1;
  if (root.name === 'describe') {
    kind = 'describe';
  } else if (
    root.name === 'test' &&
    steps[1]?.type === 'prop' &&
    steps[1].name === 'describe'
  ) {
    kind = 'describe';
    startIndex = 2;
  }

  let off = false;
  let only = false;
  const conditions = [];
  const paramNodes = [];

  for (let i = startIndex; i < steps.length; i++) {
    const step = steps[i];
    if (step.type === 'prop') {
      if (OFF_MODIFIERS.has(step.name)) {
        off = true;
      } else if (step.name === 'only') {
        only = true;
      } else if (!EXEC_MODIFIERS.has(step.name)) {
        return null;
      }
    } else if (step.type === 'callMod') {
      if (CONDITIONAL_MODIFIERS.has(step.name)) {
        if (step.args.length === 0) return null;
        const expr = compactExpr(step.args[0], sf, sourceText);
        conditions.push(step.name === 'skipIf' ? notExpr(expr) : expr);
      } else if (PARAM_MODIFIERS.has(step.name)) {
        if (step.args.length === 0) return null;
        if (isLiteralEmptyArray(step.args[0])) off = true;
        for (const arg of step.args) paramNodes.push(arg);
      } else {
        return null;
      }
    } else if (step.type === 'tagMod') {
      if (!PARAM_MODIFIERS.has(step.name)) return null;
      paramNodes.push(step.template);
    } else {
      return null;
    }
  }

  const line = sf.getLineAndCharacterOfPosition(root.node.getStart(sf)).line + 1;
  return { kind, line, callArgs: callExpr.arguments, off, only, conditions, paramNodes };
}

function inspectBodyRuntimeModifiers(bodyNode, sf, sourceText) {
  let bodyOff = false;
  const bodyConditions = [];

  function walk(node, branches) {
    if (!node) return;
    if (
      ts.isFunctionDeclaration(node) ||
      ts.isFunctionExpression(node) ||
      ts.isArrowFunction(node) ||
      ts.isClassDeclaration(node) ||
      ts.isClassExpression(node)
    ) {
      return;
    }

    if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression)) {
      const recv = node.expression.expression;
      const method = node.expression.name.text;
      if (ts.isIdentifier(recv) && recv.text === 'test') {
        if (BODY_SKIP_METHODS.has(method)) {
          const first = unwrapExpr(node.arguments[0]);
          const isAlways = !first || first.kind === ts.SyntaxKind.TrueKeyword;
          const skipParts = [
            ...branches,
            ...(isAlways ? [] : [compactExpr(node.arguments[0], sf, sourceText)]),
          ];
          if (skipParts.length === 0) bodyOff = true;
          else bodyConditions.push(notExpr(andExpr(skipParts)));
          return;
        }
        if (method === 'step') {
          const stepFn = findCallbackArg(node.arguments);
          if (stepFn) walk(stepFn.body, branches);
          return;
        }
      }
    }

    if (ts.isIfStatement(node)) {
      const condText = compactExpr(node.expression, sf, sourceText);
      walk(node.thenStatement, [...branches, condText]);
      if (node.elseStatement) walk(node.elseStatement, [...branches, notExpr(condText)]);
      return;
    }

    ts.forEachChild(node, (child) => walk(child, branches));
  }

  walk(bodyNode, []);
  return { bodyOff, bodyConditions };
}

function scriptKindOf(fileName) {
  if (fileName.endsWith('.tsx')) return ts.ScriptKind.TSX;
  if (fileName.endsWith('.jsx')) return ts.ScriptKind.JSX;
  if (/\.[cm]?js$/.test(fileName)) return ts.ScriptKind.JS;
  return ts.ScriptKind.TS;
}

function resolveEntryState(isOff, isOnly, hasOnlyDescendant, conditions, fileHasOnly) {
  if (isOff || (fileHasOnly && !isOnly && !hasOnlyDescendant)) {
    return { state: 'off' };
  }
  if (conditions.length > 0) {
    return { state: 'conditional', condition: andExpr(conditions) };
  }
  return { state: 'run' };
}

function isRunnableCodeEntry(entry) {
  return (
    entry.state === 'run' ||
    (entry.state === 'conditional' && isRunnableCodeCondition(entry.condition ?? ''))
  );
}

/** Phân tích trạng thái đăng ký ca và phạm vi describe dùng chung cho readCases và readTestCodes. */
function analyzeTestFile(sourceText, fileName = 'test.ts') {
  const normalized = sourceText.replace(/\r\n/g, '\n');
  const sf = ts.createSourceFile(
    fileName,
    normalized,
    ts.ScriptTarget.Latest,
    false,
    scriptKindOf(fileName),
  );
  const rawCases = [];
  const rawDescribes = [];
  const activeDescribes = [];
  const deadNodes = new Set();
  let fileHasOnly = false;

  function visitStatement(stmt, scopes) {
    if (!stmt) return;
    if (ts.isBlock(stmt)) {
      for (const s of stmt.statements) visitStatement(s, scopes);
      return;
    }
    if (ts.isIfStatement(stmt)) {
      const expr = compactExpr(stmt.expression, sf, normalized);
      const constant = expr === 'true' ? true : expr === 'false' ? false : null;
      const branch = (isThen) =>
        constant === isThen
          ? scopes
          : [
              ...scopes,
              constant === null
                ? { off: false, only: false, conditions: [isThen ? expr : notExpr(expr)] }
                : { off: true, only: false, conditions: [] },
            ];
      visitStatement(stmt.thenStatement, branch(true));
      if (stmt.elseStatement) visitStatement(stmt.elseStatement, branch(false));
      return;
    }
    if (
      ts.isForStatement(stmt) ||
      ts.isForOfStatement(stmt) ||
      ts.isForInStatement(stmt) ||
      ts.isWhileStatement(stmt) ||
      ts.isDoStatement(stmt) ||
      ts.isLabeledStatement(stmt)
    ) {
      visitStatement(stmt.statement, scopes);
      return;
    }
    if (ts.isSwitchStatement(stmt)) {
      for (const clause of stmt.caseBlock.clauses) {
        for (const s of clause.statements) visitStatement(s, scopes);
      }
      return;
    }
    if (ts.isTryStatement(stmt)) {
      visitStatement(stmt.tryBlock, scopes);
      if (stmt.catchClause) visitStatement(stmt.catchClause.block, scopes);
      if (stmt.finallyBlock) visitStatement(stmt.finallyBlock, scopes);
      return;
    }
    if (ts.isExpressionStatement(stmt)) {
      visitExpression(stmt.expression, scopes);
    }
  }

  function visitExpression(expr, scopes) {
    const inner = unwrapExpr(expr);
    if (!inner || !ts.isCallExpression(inner)) return;

    const call = parseTestOrDescribeCall(inner, sf, normalized);
    if (call) {
      const scopeOff = scopes.some((s) => s.off);
      const activeOnly = call.only && !call.off && !scopeOff;
      if (activeOnly) {
        fileHasOnly = true;
        for (const ancestor of activeDescribes) ancestor.hasOnlyDescendant = true;
      }

      if (call.kind === 'describe') {
        const isOff = call.off || scopeOff;
        const isOnly = activeOnly || scopes.some((s) => s.only);
        const conditions = [...scopes.flatMap((s) => s.conditions), ...call.conditions];
        const descRecord = {
          node: inner,
          paramNodes: call.paramNodes,
          isOff,
          isOnly,
          hasOnlyDescendant: false,
          conditions,
        };
        rawDescribes.push(descRecord);
        const nextScopes = [
          ...scopes,
          { off: call.off, only: activeOnly, conditions: call.conditions },
        ];
        const callback = findCallbackArg(call.callArgs);
        if (callback) {
          activeDescribes.push(descRecord);
          if (ts.isBlock(callback.body)) {
            visitStatement(callback.body, nextScopes);
          } else {
            visitExpression(callback.body, nextScopes);
          }
          activeDescribes.pop();
        }
        return;
      }

      const callback = findCallbackArg(call.callArgs);
      const { bodyOff, bodyConditions } = callback
        ? inspectBodyRuntimeModifiers(callback.body, sf, normalized)
        : { bodyOff: false, bodyConditions: [] };

      const isOff = call.off || bodyOff || scopeOff;
      const isOnly = activeOnly || scopes.some((s) => s.only);
      const conditions = [
        ...scopes.flatMap((s) => s.conditions),
        ...call.conditions,
        ...bodyConditions,
      ];

      rawCases.push({
        node: inner,
        paramNodes: call.paramNodes,
        title: decodeTitleNode(call.callArgs[0], sf, normalized),
        line: call.line,
        isOff,
        isOnly,
        conditions,
      });
      return;
    }

    // Cho phép `items.forEach((...) => { it(...); })` ở ngữ cảnh đăng ký.
    if (
      ts.isPropertyAccessExpression(inner.expression) &&
      inner.expression.name.text === 'forEach' &&
      inner.arguments.length >= 1
    ) {
      const cb = unwrapExpr(inner.arguments[0]);
      if (cb && (ts.isArrowFunction(cb) || ts.isFunctionExpression(cb))) {
        const emptyRecv = isLiteralEmptyArray(inner.expression.expression);
        if (emptyRecv) deadNodes.add(inner);
        const nextScopes = emptyRecv
          ? [...scopes, { off: true, only: false, conditions: [] }]
          : scopes;
        if (ts.isBlock(cb.body)) {
          visitStatement(cb.body, nextScopes);
        } else {
          visitExpression(cb.body, nextScopes);
        }
      }
    }
  }

  for (const stmt of sf.statements) {
    visitStatement(stmt, []);
  }

  const entriesByNode = new Map();
  const cases = rawCases.map(({ node, paramNodes, title, line, isOff, isOnly, conditions }) => {
    const resolved = resolveEntryState(isOff, isOnly, false, conditions, fileHasOnly);
    const entry = { title, line, ...resolved };
    entriesByNode.set(node, { ...resolved, paramNodes });
    return entry;
  });

  for (const { node, paramNodes, isOff, isOnly, hasOnlyDescendant, conditions } of rawDescribes) {
    const resolved = resolveEntryState(
      isOff,
      isOnly,
      hasOnlyDescendant,
      conditions,
      fileHasOnly,
    );
    entriesByNode.set(node, { ...resolved, paramNodes });
  }

  return { sf, normalized, cases, entriesByNode, deadNodes, fileHasOnly };
}

/**
 * condition: điều kiện để ca **được chạy**, gộp mọi lớp bao ngoài, `if` lúc đăng ký và test.skip/fixme/fail trong thân. Chỉ có khi state là 'conditional'.
 * @returns {{ title: string|null, line: number, state: 'run'|'conditional'|'off', condition?: string }[]}
 */
export function readCases(sourceText, fileName = 'test.ts') {
  return analyzeTestFile(sourceText, fileName).cases;
}

function isExportedConst(stmt) {
  return (
    ts.isVariableStatement(stmt) &&
    Boolean(stmt.modifiers?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword)) &&
    (stmt.declarationList.flags & ts.NodeFlags.Const) !== 0
  );
}

/** Mọi `export const *_CODES`. @returns {{ name: string, codes: string[] }[]} @throws khi có phần tử không phải chuỗi tĩnh */
export function readErrorCodes(sourceText) {
  const sf = ts.createSourceFile(
    'api.ts',
    sourceText,
    ts.ScriptTarget.Latest,
    false,
    ts.ScriptKind.TS,
  );
  const groups = [];
  for (const stmt of sf.statements) {
    if (!isExportedConst(stmt)) continue;
    for (const decl of stmt.declarationList.declarations) {
      if (!ts.isIdentifier(decl.name) || !decl.name.text.endsWith('_CODES')) continue;
      const init = unwrapExpr(decl.initializer);
      if (!init || !ts.isArrayLiteralExpression(init)) {
        throw new Error(`${decl.name.text} phải là mảng chuỗi tĩnh`);
      }
      const codes = [];
      for (const el of init.elements) {
        const item = unwrapExpr(el);
        if (!ts.isStringLiteral(item) && !ts.isNoSubstitutionTemplateLiteral(item)) {
          throw new Error(`${decl.name.text} chứa phần tử không phải chuỗi tĩnh`);
        }
        codes.push(item.text);
      }
      groups.push({ name: decl.name.text, codes });
    }
  }
  return groups;
}

/** Đối tượng `export const QUEUES`. @returns {{ key: string, name: string }[]} @throws khi có giá trị không phải chuỗi tĩnh */
export function readQueues(sourceText) {
  const sf = ts.createSourceFile(
    'job-queue.ts',
    sourceText,
    ts.ScriptTarget.Latest,
    false,
    ts.ScriptKind.TS,
  );
  const queues = [];
  for (const stmt of sf.statements) {
    if (!isExportedConst(stmt)) continue;
    for (const decl of stmt.declarationList.declarations) {
      if (!ts.isIdentifier(decl.name) || decl.name.text !== 'QUEUES') continue;
      const init = unwrapExpr(decl.initializer);
      if (!init || !ts.isObjectLiteralExpression(init)) {
        throw new Error('QUEUES phải là đối tượng có giá trị chuỗi tĩnh');
      }
      for (const prop of init.properties) {
        if (!ts.isPropertyAssignment(prop)) {
          throw new Error('QUEUES chỉ được chứa cặp khóa: giá trị chuỗi tĩnh');
        }
        if (!ts.isIdentifier(prop.name) && !ts.isStringLiteral(prop.name)) {
          throw new Error('Khóa trong QUEUES phải là tên tĩnh');
        }
        const val = unwrapExpr(prop.initializer);
        if (!ts.isStringLiteral(val) && !ts.isNoSubstitutionTemplateLiteral(val)) {
          throw new Error(`Giá trị của QUEUES.${prop.name.text} phải là chuỗi tĩnh`);
        }
        queues.push({ key: prop.name.text, name: val.text });
      }
    }
  }
  return queues;
}

function visitWithoutChild(node, skippedChild, visit) {
  ts.forEachChild(node, (child) => {
    if (child !== skippedChild) visit(child);
  });
}

function resolveCodeCallEntry(node, sf, normalized, entriesByNode, fileHasOnly) {
  const recorded = entriesByNode.get(node);
  if (recorded) return recorded;
  const call = parseTestOrDescribeCall(node, sf, normalized);
  if (!call) return null;
  const callback = findCallbackArg(call.callArgs);
  const { bodyOff, bodyConditions } =
    call.kind === 'case' && callback
      ? inspectBodyRuntimeModifiers(callback.body, sf, normalized)
      : { bodyOff: false, bodyConditions: [] };
  const isOff = call.off || bodyOff;
  const conditions = [...call.conditions, ...bodyConditions];
  const hasOnlyDescendant = call.kind === 'describe';
  const resolved = resolveEntryState(
    isOff,
    call.only,
    hasOnlyDescendant,
    conditions,
    fileHasOnly,
  );
  return { ...resolved, paramNodes: call.paramNodes };
}

/** Mã lỗi mà tệp kiểm thử nhắc tới trong phần có chạy. @returns {Set<string>} */
export function readTestCodes(sourceText, fileName = 'test.ts') {
  const { sf, normalized, entriesByNode, deadNodes, fileHasOnly } = analyzeTestFile(
    sourceText,
    fileName,
  );
  const codes = new Set();

  function visit(node) {
    if (!node || deadNodes.has(node)) return;
    if (ts.isImportDeclaration(node) || (ts.isExportDeclaration(node) && node.moduleSpecifier)) {
      visitWithoutChild(node, node.moduleSpecifier, visit);
      return;
    }
    if (ts.isImportTypeNode(node)) {
      visitWithoutChild(node, node.argument, visit);
      return;
    }
    if (ts.isExternalModuleReference(node)) {
      visitWithoutChild(node, node.expression, visit);
      return;
    }
    if (ts.isIfStatement(node)) {
      const constant = constantBoolExpr(node.expression);
      if (constant === true) {
        visit(node.thenStatement);
        return;
      }
      if (constant === false) {
        if (node.elseStatement) visit(node.elseStatement);
        return;
      }
    }
    if (ts.isCallExpression(node)) {
      if (node.expression.kind === ts.SyntaxKind.ImportKeyword) {
        for (let i = 1; i < node.arguments.length; i++) {
          visit(node.arguments[i]);
        }
        return;
      }
      const entry = resolveCodeCallEntry(node, sf, normalized, entriesByNode, fileHasOnly);
      if (entry) {
        if (!isRunnableCodeEntry(entry)) return;
        for (const paramNode of entry.paramNodes) {
          visit(paramNode);
        }
        for (let i = 1; i < node.arguments.length; i++) {
          visit(node.arguments[i]);
        }
        return;
      }
    }
    if (
      ts.isStringLiteral(node) ||
      ts.isNoSubstitutionTemplateLiteral(node) ||
      ts.isTemplateHead(node)
    ) {
      const match = TEST_CODE_RE.exec(node.text);
      if (match) codes.add(match[1]);
    }
    ts.forEachChild(node, visit);
  }

  visit(sf);
  return codes;
}

/** Tìm khóa lặp trong từng đối tượng JSON ở mọi cấp; trả đường dẫn đầy đủ (vd `FR-M1-05.conditions[2].tests`). */
export function findDuplicateJsonKeys(jsonText) {
  const sf = ts.parseJsonText('traceability.json', jsonText);
  const duplicates = [];
  const reported = new Set();

  function record(pathStr) {
    if (!reported.has(pathStr)) {
      reported.add(pathStr);
      duplicates.push(pathStr);
    }
  }

  function visit(node, prefix) {
    if (ts.isObjectLiteralExpression(node)) {
      const seen = new Set();
      for (const prop of node.properties) {
        if (!ts.isPropertyAssignment(prop)) continue;
        const key = ts.isStringLiteral(prop.name) ? prop.name.text : prop.name.getText(sf);
        const fullPath = prefix ? `${prefix}.${key}` : key;
        if (seen.has(key)) {
          record(fullPath);
        } else {
          seen.add(key);
        }
        visit(prop.initializer, fullPath);
      }
    } else if (ts.isArrayLiteralExpression(node)) {
      node.elements.forEach((el, idx) => {
        visit(el, `${prefix}[${idx}]`);
      });
    }
  }

  if (sf.statements.length > 0 && ts.isExpressionStatement(sf.statements[0])) {
    visit(sf.statements[0].expression, '');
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

/** @returns {boolean | null} null khi có phần ngoài danh sách cho phép */
function evalCondition(node, sf, env, allowBoolLiterals = false) {
  const inner = unwrapExpr(node);
  if (allowBoolLiterals) {
    if (inner.kind === ts.SyntaxKind.TrueKeyword) return true;
    if (inner.kind === ts.SyntaxKind.FalseKeyword) return false;
  }
  if (ts.isPrefixUnaryExpression(inner) && inner.operator === ts.SyntaxKind.ExclamationToken) {
    const value = evalCondition(inner.operand, sf, env, allowBoolLiterals);
    return value === null ? null : !value;
  }
  if (ts.isBinaryExpression(inner)) {
    const isAnd = inner.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken;
    if (isAnd || inner.operatorToken.kind === ts.SyntaxKind.BarBarToken) {
      const left = evalCondition(inner.left, sf, env, allowBoolLiterals);
      const right = evalCondition(inner.right, sf, env, allowBoolLiterals);
      if (left === null || right === null) return null;
      return isAnd ? left && right : left || right;
    }
  }
  const spec = ALLOWED_CONDITION_ATOMS.get(compactExpr(inner, sf, sf.text));
  return spec ? env[spec.atom] === spec.value : null;
}

/** Được khi chỉ gồm điều kiện cho phép, có môi trường chạy và có môi trường không chạy ca. */
function isAllowedCondition(expr) {
  const sf = ts.createSourceFile('condition.ts', `(${expr})`, ts.ScriptTarget.Latest, true);
  const [stmt] = sf.statements;
  if (sf.statements.length !== 1 || !ts.isExpressionStatement(stmt)) return false;
  const values = CONDITION_ENVS.map((env) => evalCondition(stmt.expression, sf, env, false));
  return values.includes(true) && values.includes(false) && !values.includes(null);
}

/** Dùng riêng cho readTestCodes: chấp nhận thêm hằng luôn chạy (vd runIf(true), skipIf(false), test.skip(false)). */
function isRunnableCodeCondition(expr) {
  const sf = ts.createSourceFile('condition.ts', `(${expr})`, ts.ScriptTarget.Latest, false);
  const [stmt] = sf.statements;
  if (sf.statements.length !== 1 || !ts.isExpressionStatement(stmt)) return false;
  const values = CONDITION_ENVS.map((env) => evalCondition(stmt.expression, sf, env, true));
  return !values.includes(null) && values.includes(true);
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

function duplicateErrorIdOf(groups, group, dupPath, fallbackId) {
  const condMatch = /^([^.[]+)\.conditions\[(\d+)\]/.exec(dupPath);
  if (condMatch) {
    const [, reqId, idxText] = condMatch;
    const cond = groups[group]?.[reqId]?.conditions?.[Number(idxText)];
    if (typeof cond?.id === 'string' && cond.id.startsWith(`${reqId}.`)) {
      return cond.id;
    }
    return reqId;
  }
  const topKey = dupPath.split(/[.[]/, 1)[0];
  return topKey || fallbackId || group;
}

function isValidTestRef(ref) {
  return (
    isPlainObject(ref) &&
    Object.keys(ref).every((k) => k === 'file' || k === 'title') &&
    typeof ref.file === 'string' &&
    ref.file.length > 0 &&
    !ref.file.includes('\\') &&
    !ref.file.startsWith('/') &&
    !ref.file.startsWith('./') &&
    typeof ref.title === 'string' &&
    ref.title.length > 0
  );
}

/** @returns {{ rule: 'shape', id: 'exempt', message: string } | null} */
export function checkExemptShape(exempt) {
  if (!isPlainObject(exempt)) {
    return {
      rule: 'shape',
      id: 'exempt',
      message: 'Tệp miễn phải là đối tượng JSON gồm hai khóa errorCodes và queueCases.',
    };
  }
  const extraKey = Object.keys(exempt).find((k) => k !== 'errorCodes' && k !== 'queueCases');
  if (extraKey !== undefined) {
    return {
      rule: 'shape',
      id: 'exempt',
      message: `Tệp miễn có trường lạ "${extraKey}"; chỉ cho phép errorCodes và queueCases.`,
    };
  }
  if (!isPlainObject(exempt.errorCodes)) {
    return {
      rule: 'shape',
      id: 'exempt',
      message: 'Trường errorCodes trong tệp miễn phải là đối tượng JSON.',
    };
  }
  if (!isPlainObject(exempt.queueCases)) {
    return {
      rule: 'shape',
      id: 'exempt',
      message: 'Trường queueCases trong tệp miễn phải là đối tượng JSON.',
    };
  }
  for (const [code, reason] of Object.entries(exempt.errorCodes)) {
    if (typeof reason !== 'string') {
      return {
        rule: 'shape',
        id: 'exempt',
        message: `Lý do miễn của mã ${code} trong errorCodes phải là chuỗi.`,
      };
    }
  }
  for (const [queueName, ref] of Object.entries(exempt.queueCases)) {
    if (!isValidTestRef(ref)) {
      return {
        rule: 'shape',
        id: 'exempt',
        message: `Mục queueCases["${queueName}"] phải gồm đúng { file (dùng "/"), title } không rỗng.`,
      };
    }
  }
  return null;
}

function caseProblem(ref, casesOf) {
  const cases = casesOf(ref.file);
  if (cases === null) {
    return {
      rule: 'test-missing',
      message: `Không tìm thấy tệp kiểm thử "${ref.file}"; kiểm tra lại đường dẫn.`,
    };
  }

  const matches = cases.filter((c) => c.title === ref.title);
  if (matches.length === 0) {
    const suggestion = closestTitle(ref.title, cases);
    const hint = suggestion ? ` Gần nhất: "${suggestion}".` : '';
    return {
      rule: 'test-missing',
      message: `Không tìm thấy ca "${ref.title}" trong ${ref.file}.${hint}`,
    };
  }
  if (matches.length > 1) {
    return {
      rule: 'test-ambiguous',
      message: `Có ${matches.length} ca cùng tiêu đề "${ref.title}" trong ${ref.file}; chọn ca khác hoặc đổi tiêu đề cho duy nhất.`,
    };
  }
  const found = matches[0];
  if (found.state === 'off') {
    return {
      rule: 'test-off',
      message: `Ca "${ref.title}" (${ref.file}:${found.line}) đang bị tắt (skip/todo/fails/fixme/only/mảng rỗng); bật lại hoặc đổi ca.`,
    };
  }
  if (found.state === 'conditional' && !isAllowedCondition(found.condition ?? '')) {
    return {
      rule: 'test-condition',
      message: `Ca "${ref.title}" (${ref.file}:${found.line}) có điều kiện "${found.condition}" ngoài danh sách cho phép hoặc mâu thuẫn.`,
    };
  }
  return null;
}

/**
 * @param {{
 *   requirements?: string[] | null,
 *   groups?: Record<string, object>,
 *   casesOf: (file: string) => ReturnType<typeof readCases> | null,
 *   duplicateKeys?: { group: string, id?: string, path?: string }[],
 *   errorCodes?: { name: string, codes: string[] }[],
 *   testCodes?: Set<string>,
 *   queues?: { key: string, name: string }[],
 *   exempt?: { errorCodes: Record<string, string>, queueCases: Record<string, { file: string, title: string }> },
 * }} input
 * @returns {{ rule: string, id: string, message: string }[]} rỗng là đạt
 */
export function checkTraceability({
  requirements,
  groups = {},
  casesOf,
  duplicateKeys = [],
  errorCodes,
  testCodes,
  queues,
  exempt,
}) {
  const errors = [];
  let validExempt;
  if (exempt !== undefined) {
    const exemptErr = checkExemptShape(exempt);
    if (exemptErr) {
      errors.push(exemptErr);
    } else {
      validExempt = exempt;
    }
  }

  const caseCache = new Map();
  const loadCases = (file) => {
    if (!caseCache.has(file)) caseCache.set(file, casesOf(file));
    return caseCache.get(file);
  };

  if (Array.isArray(requirements)) {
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

    for (const item of duplicateKeys) {
      const dupPath = item.path ?? item.id ?? '';
      const errId = item.id ?? duplicateErrorIdOf(groups, item.group, dupPath, item.id);
      errors.push({
        rule: 'duplicate',
        id: errId,
        message: `Khóa lặp tại ${dupPath} trong tệp scripts/traceability/${item.group}.json; giữ một khai báo duy nhất.`,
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
        if (status !== 'due' && status !== 'later') {
          errors.push({
            rule: 'shape',
            id: reqId,
            message: `status của ${reqId} phải là "due" hoặc "later".`,
          });
          continue;
        }

        const allowedKeys =
          status === 'due' ? new Set(['status', 'conditions']) : new Set(['status', 'phase']);

        const extraKeys = Object.keys(entry).filter((k) => !allowedKeys.has(k));
        if (extraKeys.length > 0) {
          errors.push({
            rule: 'shape',
            id: reqId,
            message: `Trường không hợp lệ ở ${reqId}: ${extraKeys.join(', ')}; xóa trường thừa.`,
          });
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
            if (!isValidTestRef(ref)) {
              errors.push({
                rule: 'shape',
                id: condId,
                message: `Mục tests của ${condId} phải gồm đúng { file (dùng "/"), title } không rỗng.`,
              });
              continue;
            }

            const problem = caseProblem(ref, loadCases);
            if (problem) {
              errors.push({ rule: problem.rule, id: condId, message: problem.message });
            }
          }
        }
      }
    }
  }

  if (errorCodes !== undefined && testCodes !== undefined && validExempt !== undefined) {
    for (const group of errorCodes) {
      for (const code of group.codes) {
        if (!testCodes.has(code) && !Object.hasOwn(validExempt.errorCodes, code)) {
          errors.push({
            rule: 'error-code',
            id: code,
            message: `Mã lỗi ${code} (${group.name}) chưa xuất hiện trong ca kiểm thử ở apps/api/test/ và chưa có trong danh sách miễn.`,
          });
        }
      }
    }
  }

  if (queues !== undefined && validExempt !== undefined) {
    for (const { name } of queues) {
      if (!Object.hasOwn(validExempt.queueCases, name)) {
        errors.push({
          rule: 'queue',
          id: name,
          message: `Hàng đợi "${name}" chưa khai ca kiểm thử pg-boss trong scripts/traceability-exempt.json.`,
        });
        continue;
      }
      const problem = caseProblem(validExempt.queueCases[name], loadCases);
      if (problem) {
        errors.push({
          rule: 'queue',
          id: name,
          message: `Hàng đợi "${name}": ${problem.message}`,
        });
      }
    }
  }

  if (errorCodes !== undefined && testCodes !== undefined && validExempt !== undefined) {
    const allCodes = new Set(errorCodes.flatMap((g) => g.codes));
    for (const [code, reason] of Object.entries(validExempt.errorCodes)) {
      if (!allCodes.has(code)) {
        errors.push({
          rule: 'exempt-stale',
          id: code,
          message: `Mã lỗi "${code}" trong danh sách miễn không còn tồn tại trong packages/shared/src/api.ts; xóa dòng miễn thừa.`,
        });
      } else if (testCodes.has(code)) {
        errors.push({
          rule: 'exempt-stale',
          id: code,
          message: `Mã lỗi "${code}" đã có ca kiểm thử ở apps/api/test/; xóa khỏi danh sách miễn.`,
        });
      } else if (!EXEMPT_ISSUE_RE.test(reason)) {
        errors.push({
          rule: 'exempt-stale',
          id: code,
          message: `Lý do miễn mã lỗi "${code}" không được trống và phải có #<số issue dương>.`,
        });
      }
    }
  }

  if (queues !== undefined && validExempt !== undefined) {
    const queueNames = new Set(queues.map((q) => q.name));
    for (const queueName of Object.keys(validExempt.queueCases)) {
      if (!queueNames.has(queueName)) {
        errors.push({
          rule: 'exempt-stale',
          id: queueName,
          message: `Hàng đợi "${queueName}" trong danh sách miễn không còn tồn tại trong QUEUES; xóa dòng miễn thừa.`,
        });
      }
    }
  }

  return errors;
}

/**
 * met, gap: số điều kiện. later: số điều kiện và số yêu cầu `later`.
 * @returns {{ group: string, met: number, gap: number, later: number }[]}
 */
export function summarize(groups) {
  return orderedGroupNames(groups).map((group) => {
    let met = 0;
    let gap = 0;
    let later = 0;
    const entries = groups[group];
    if (isPlainObject(entries)) {
      for (const entry of Object.values(entries)) {
        if (!isPlainObject(entry)) continue;
        if (entry.status === 'later') {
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
    return { group, met, gap, later };
  });
}
