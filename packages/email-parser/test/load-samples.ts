import { readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import type { InputMail } from '../src/types.js';

const SAMPLES_ROOT = new URL('../../../docs/test-emails/', import.meta.url);
const EMAILS_DIR = new URL('./emails/', SAMPLES_ROOT);
const EXPECTED_PATH = new URL('./expected.json', SAMPLES_ROOT);

interface ExpectedFile {
  emails: Record<string, unknown>[];
}

export function loadSamples(): InputMail[] {
  const dirPath = fileURLToPath(EMAILS_DIR);
  const files = readdirSync(dirPath)
    .filter((name) => name.endsWith('.eml'))
    .sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));

  return files.map((file) => ({
    file,
    raw: readFileSync(new URL(file, EMAILS_DIR)),
  }));
}

export function loadExpected(): Record<string, unknown>[] {
  const content = readFileSync(EXPECTED_PATH, 'utf8');
  const parsed = JSON.parse(content) as ExpectedFile;
  return parsed.emails;
}
