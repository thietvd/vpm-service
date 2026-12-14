import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, symlinkSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import process from 'node:process';
import { describe, expect, it } from 'vitest';
import { parseTokens } from './gen-theme.ts';

const VALID_SAMPLE = `---
version: alpha
name: Sample
colors:
  primary: "#2563eb"
  on-primary: "#ffffff"
typography:
  body-md:
    fontFamily: "system-ui, sans-serif"
    fontSize: 14px
    fontWeight: 400
    lineHeight: 1.5
rounded:
  md: 10px
spacing:
  lg: 16px
motion:
  fast:
    duration: 150ms
    delay: 0ms
    timingFunction: ease
components:
  button-primary:
    backgroundColor: "{colors.primary}"
    textColor: "{colors.on-primary}"
    typography: "{typography.body-md}"
    rounded: "{rounded.md}"
---

# Sample
`;

describe('parseTokens', () => {
  it('parses required groups and resolves token references', () => {
    const tokens = parseTokens(VALID_SAMPLE);
    expect(tokens.colors.primary).toBe('#2563eb');
    expect(tokens.components['button-primary']).toEqual({
      backgroundColor: '#2563eb',
      textColor: '#ffffff',
      typography: {
        fontFamily: 'system-ui, sans-serif',
        fontSize: '14px',
        fontWeight: 400,
        lineHeight: 1.5,
      },
      rounded: '10px',
    });
  });

  it('throws an error naming the missing group when colors is omitted', () => {
    const missingColors = `---
version: alpha
typography: {}
rounded: {}
spacing: {}
motion: {}
components: {}
---
`;
    expect(() => parseTokens(missingColors)).toThrow(/colors/);
  });

  it('generates tokens file when invoked directly via a directory junction with empty output target', () => {
    const tmpRoot = mkdtempSync(path.join(os.tmpdir(), 'vpm-gen-theme-junction-'));
    const scriptsDir = path.resolve(import.meta.dirname);
    const junctionDir = path.join(tmpRoot, 'scripts-link');
    const outFile = path.join(tmpRoot, 'tokens.gen.ts');
    const committedFile = path.resolve(scriptsDir, '../src/theme/tokens.gen.ts');

    try {
      symlinkSync(scriptsDir, junctionDir, process.platform === 'win32' ? 'junction' : 'dir');
      expect(existsSync(outFile)).toBe(false);

      execFileSync(process.execPath, [path.join(junctionDir, 'gen-theme.ts'), outFile], {
        stdio: 'pipe',
      });

      expect(existsSync(outFile)).toBe(true);
      expect(readFileSync(outFile, 'utf8')).toBe(readFileSync(committedFile, 'utf8'));
    } finally {
      rmSync(tmpRoot, { recursive: true, force: true });
    }
  });
});
