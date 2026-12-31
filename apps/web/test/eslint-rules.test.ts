import path from 'node:path';
import { ESLint } from 'eslint';
import { describe, expect, it } from 'vitest';

const repoRoot = path.resolve(import.meta.dirname, '../../..');
const loginPageFile = path.resolve(import.meta.dirname, '../src/pages/LoginPage.tsx');
const mainFile = path.resolve(import.meta.dirname, '../src/main.tsx');
const homeResetFile = path.resolve(import.meta.dirname, '../src/mock/ui/HomeReset.tsx');
const demoBridgeFile = path.resolve(import.meta.dirname, '../src/demo-bridge.tsx');

const CHECKED_RULES = new Set([
  'no-restricted-syntax',
  'no-restricted-imports',
  'vpm/no-hardcoded-text',
]);
const eslint = new ESLint({ cwd: repoRoot });

async function lintSnippet(code: string, filePath: string = loginPageFile): Promise<string[]> {
  const results = await eslint.lintText(code, { filePath });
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

  it('flags a hardcoded notification exactly once in a page, main.tsx, demo-bridge.tsx and the demo screens (#343)', async () => {
    const code = "export const f = (show: (o: object) => void) => show({ message: 'Đã lưu' });\n";
    for (const file of [loginPageFile, mainFile, demoBridgeFile, homeResetFile]) {
      const results = await eslint.lintText(code, { filePath: file });
      expect(
        results.flatMap((result) =>
          result.messages.map(
            ({ ruleId, messageId, severity, line, column, endLine, endColumn }) => [
              ruleId,
              messageId,
              severity,
              line,
              column,
              endLine,
              endColumn,
            ],
          ),
        ),
        file,
      ).toEqual([['vpm/no-hardcoded-text', 'hardcoded', 2, 1, 65, 1, 73]]);
    }
  });

  it('flags dynamic import of ./mock/ inside regular page', async () => {
    const errs = await lintSnippet("export const f = () => import('./mock/x');\n");
    expect(errs.length).toBeGreaterThan(0);
  });

  it('flags static and dynamic import of @vpm/api-client/demo in regular page, main.tsx, and demo-bridge.tsx', async () => {
    const staticCode = "import { reset } from '@vpm/api-client/demo';\nexport { reset };\n";
    const dynamicCode = "export const f = () => import('@vpm/api-client/demo');\n";

    for (const file of [loginPageFile, mainFile, demoBridgeFile]) {
      expect((await lintSnippet(staticCode, file)).length, `static in ${file}`).toBeGreaterThan(0);
      expect((await lintSnippet(dynamicCode, file)).length, `dynamic in ${file}`).toBeGreaterThan(
        0,
      );
    }
  });

  it('allows i18n calls, layout percentages, and punctuation separators', async () => {
    const code = [
      'export function A({ t }: { t: (k: string) => string }) {',
      '  return (',
      '    <div>',
      "      <p>{t('a')}</p>",
      "      <TextInput label={t('b')} />",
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
