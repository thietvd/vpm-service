import path from 'node:path';
import { ESLint } from 'eslint';
import { describe, expect, it } from 'vitest';

const repoRoot = path.resolve(import.meta.dirname, '../../..');
const targetFile = path.resolve(import.meta.dirname, '../src/pages/LoginPage.tsx');

const CHECKED_RULES = new Set(['no-restricted-syntax', 'no-restricted-imports']);
const eslint = new ESLint({ cwd: repoRoot });

async function lintSnippet(code: string): Promise<string[]> {
  const results = await eslint.lintText(code, { filePath: targetFile });
  const messages = results[0]?.messages ?? [];
  return messages
    .filter((m) => m.ruleId !== null && CHECKED_RULES.has(m.ruleId))
    .map((m) => `${m.ruleId}: ${m.message}`);
}

describe('ESLint web custom rules (W4 & Điểm cần soát 3)', { timeout: 30_000 }, () => {
  it('flags hardcoded Vietnamese text in JSXText', async () => {
    const errs = await lintSnippet('export function A() { return <p>Xin chào</p>; }\n');
    expect(errs.length).toBeGreaterThan(0);
  });

  it('flags hardcoded string literal inside JSXExpressionContainer', async () => {
    const errs = await lintSnippet("export function A() { return <p>{'Xin chào'}</p>; }\n");
    expect(errs.length).toBeGreaterThan(0);
  });

  it('flags hardcoded label attribute literal', async () => {
    const errs = await lintSnippet('export function A() { return <TextInput label="Tên" />; }\n');
    expect(errs.length).toBeGreaterThan(0);
  });

  it('flags dynamic import of ./mock/ inside regular page', async () => {
    const errs = await lintSnippet("export const f = () => import('./mock/x');\n");
    expect(errs.length).toBeGreaterThan(0);
  });

  it('flags import from @vpm/api-client/demo inside regular page', async () => {
    const errs = await lintSnippet(
      "import { reset } from '@vpm/api-client/demo';\nexport { reset };\n",
    );
    expect(errs.length).toBeGreaterThan(0);
  });

  it('allows i18n calls, layout percentages, and punctuation separators', async () => {
    const code = [
      'export function A({ t }: { t: (k: string) => string }) {',
      '  return (',
      '    <div>',
      "      <p>{t('a')}</p>",
      '      <Box w="100%" />',
      "      <p>{' · '}</p>",
      '    </div>',
      '  );',
      '}',
      '',
    ].join('\n');
    const errs = await lintSnippet(code);
    expect(errs).toEqual([]);
  });
});
