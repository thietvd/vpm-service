import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { pathToFileURL } from 'node:url';
import prettier from 'prettier';
import { parse as parseYaml } from 'yaml';

const REQUIRED_GROUPS = [
  'colors',
  'typography',
  'rounded',
  'spacing',
  'motion',
  'components',
] as const;

type RequiredGroup = (typeof REQUIRED_GROUPS)[number];

type TokenRecord = Record<string, unknown>;

export interface DesignTokens {
  colors: Record<string, string>;
  typography: Record<string, Record<string, string | number>>;
  rounded: Record<string, string>;
  spacing: Record<string, string>;
  motion: Record<string, Record<string, string>>;
  components: Record<string, Record<string, unknown>>;
}

function isPlainObject(value: unknown): value is TokenRecord {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

const TOKEN_REF_RE = /^\{([a-zA-Z0-9_-]+)\.([a-zA-Z0-9_-]+)\}$/;

function extractFrontmatter(markdown: string): string {
  const normalized = markdown.replace(/\r\n/g, '\n');
  const match = /^---\n([\s\S]*?)\n---(?:\n|$)/.exec(normalized);
  if (!match?.[1]) {
    throw new Error('DESIGN.md is missing YAML frontmatter delimited by ---');
  }
  return match[1];
}

function resolveValue(
  value: unknown,
  root: Record<RequiredGroup, TokenRecord>,
  seen: Set<string>,
): unknown {
  if (typeof value === 'string') {
    const match = TOKEN_REF_RE.exec(value);
    if (!match) {
      return value;
    }
    const group = match[1] as RequiredGroup;
    const key = match[2] ?? '';
    const refId = `${group}.${key}`;
    if (seen.has(refId)) {
      throw new Error(`Circular token reference: {${refId}}`);
    }
    const groupObj = (root as Record<string, TokenRecord | undefined>)[group];
    if (!groupObj || !(key in groupObj)) {
      throw new Error(`Broken token reference: {${refId}}`);
    }
    const nextSeen = new Set(seen);
    nextSeen.add(refId);
    return resolveValue(groupObj[key], root, nextSeen);
  }
  if (Array.isArray(value)) {
    return value.map((item) => resolveValue(item, root, seen));
  }
  if (isPlainObject(value)) {
    const out: TokenRecord = {};
    for (const [k, v] of Object.entries(value)) {
      out[k] = resolveValue(v, root, seen);
    }
    return out;
  }
  return value;
}

export function parseTokens(markdown: string): DesignTokens {
  const yamlText = extractFrontmatter(markdown);
  const parsed: unknown = parseYaml(yamlText);
  if (!isPlainObject(parsed)) {
    throw new Error('DESIGN.md YAML frontmatter must be a mapping object');
  }

  const rawGroups = {} as Record<RequiredGroup, TokenRecord>;
  for (const group of REQUIRED_GROUPS) {
    const value = parsed[group];
    if (!isPlainObject(value)) {
      throw new Error(`DESIGN.md frontmatter is missing required group "${group}"`);
    }
    rawGroups[group] = value;
  }

  const resolved = resolveValue(rawGroups, rawGroups, new Set()) as DesignTokens;
  return resolved;
}

async function generateTokensFile(): Promise<void> {
  const scriptDir = import.meta.dirname;
  const repoRoot = path.resolve(scriptDir, '../../..');
  const designMdPath = path.resolve(repoRoot, 'docs/thiet-ke/giao-dien/DESIGN.md');
  const outputPath = path.resolve(scriptDir, '../src/theme/tokens.gen.ts');
  const prettierConfigPath = path.resolve(repoRoot, '.prettierrc.json');

  const markdown = readFileSync(designMdPath, 'utf8');
  const tokens = parseTokens(markdown);

  const rawCode = [
    '// Tệp sinh tự động, không sửa tay. Chạy: pnpm --filter @vpm/web gen-theme',
    '',
    `export const tokens = ${JSON.stringify(tokens, null, 2)} as const;`,
    '',
    'export type DesignTokens = typeof tokens;',
    '',
  ].join('\n');

  const prettierConfig = JSON.parse(readFileSync(prettierConfigPath, 'utf8')) as prettier.Options;
  const formatted = await prettier.format(rawCode, {
    ...prettierConfig,
    filepath: outputPath,
    endOfLine: 'lf',
  });
  const normalizedLf = formatted.replace(/\r\n/g, '\n');

  mkdirSync(path.dirname(outputPath), { recursive: true });
  writeFileSync(outputPath, normalizedLf, 'utf8');
}

const isDirectRun =
  process.argv[1] !== undefined && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;

if (isDirectRun) {
  await generateTokensFile();
}
