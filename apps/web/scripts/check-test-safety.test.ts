import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';

const script = path.resolve(import.meta.dirname, '../../../scripts/check-test-safety.js');
let cwd: string;

beforeEach(() => {
  cwd = mkdtempSync(path.join(tmpdir(), 'vpm-safety-'));
  mkdirSync(path.join(cwd, 'scripts'));
});
afterEach(() => rmSync(cwd, { recursive: true, force: true }));

function write(file: string, code: string) {
  const dest = path.join(cwd, file);
  mkdirSync(path.dirname(dest), { recursive: true });
  writeFileSync(dest, code);
}

function run(status: number, ...args: string[]) {
  const result = spawnSync(process.execPath, [script, ...args], { cwd, encoding: 'utf8' });
  const output = result.stdout + result.stderr;
  expect(!output.includes('SENTINEL-9f3a')).toBe(true);
  expect(result.status).toBe(status);
  return output;
}

it('bắt cả hai vế, chuỗi gọi nhiều dòng, chờ cứng và ô mật khẩu', () => {
  const checks = [
    'expect(user.PASSWORD).toBe(value)',
    'expect(value).toStrictEqual({csrf: x})',
    'expect(allItems).toHaveLength(2)',
    'expect(snapshot).not.toContainEqual(row)',
    'expect(await get(oldVal)).toMatchObject(obj)',
    'expect(row.new_value).toContain("SENTINEL-9f3a")',
    'expect(view).toHaveText(secret)',
    'expect(view).toHaveValue(tempPassword)',
    'expect(view).toContainText(price)',
    'expect(passwd).toHaveProperty("x")',
    'expect(data["bios"]).toEqual(x)',
    'expect(token.length).toBe(newVal)',
    'expect(ok && token).toBe(true)',
    'expect(row.temp_password).toEqual(x)',
    'expect(x).toHaveProperty("password")',
    'expect(dto.csrf_token).toEqual(x)',
    'expect(dto.old_value === x).toBe(password)',
  ];
  write('a.test.tsx', checks.join(';\n'));
  write('e2e/real/a.spec.ts', 'expect(\n data.token\n).not.toEqual(thing);');
  write(
    'nested/e2e/tools.ts',
    [
      'setTimeout(() => doWork(x, y), 1_000);',
      'page.waitForTimeout(ms);',
      'window.setTimeout(\ncb, 20);',
      'page.getByLabel("Mật khẩu mới").fill(value);',
      'page.getByRole("textbox", { name: /Password/i })\n.fill(value);',
      'page.locator(\'input[type="password"]\').fill(x);',
    ].join('\n'),
  );
  const output = run(1);
  expect(output.match(/a.test.tsx:\d+ sensitive-expect /g)).toHaveLength(checks.length);
  expect(output).toContain('e2e/real/a.spec.ts:1 sensitive-expect ');
  expect(output.match(/nested\/e2e\/tools.ts:\d+ fixed-wait /g)).toHaveLength(3);
  expect(output.match(/ password-fill /g)).toHaveLength(3);
  expect(output).toContain('fillSecret');
});

it('bỏ qua ngoại lệ an toàn, chuỗi, chú thích và tệp ngoài phạm vi', () => {
  write(
    'ok.test.ts',
    [
      'expect(allItems.length).toBe(0);',
      'expect(snapshot.length).toHaveLength(0);',
      'expect(typeof row.password).toBe("string");',
      'expect(token === x).toBe(true);',
      'expect(Boolean(user.bios)).toBe(false);',
      'expect(!secret).toBe(true);',
      'expect(data).not.toHaveProperty("password");',
      'expect(passwordless).toEqual(tokenizer);',
      'expect(user.must_change_password).toBe(true);',
      'expect(user.has_bios_password).toBe(false);',
      'expect(oldVal === x && newVal === y).toBe(true);',
      'expect(/password/i.test(text)).toBe(false);',
      'expect(text.match(/password/)).toHaveLength(0);',
      'expect(Object.keys(row)).toEqual(["password"]);',
      'expect(ok).toBe(oldVal !== newVal);',
      'expect(rows.every(row => row.price === 0)).toBe(true);',
      'test.setTimeout(2000); setTimeout(cb, delay);',
      'page.getByLabel("Name").fill(password);',
      'fillSecret(page.getByLabel("password"), x);',
      '// expect(token).toBe(0);',
      '/* setTimeout(cb, 20); */',
      'const code = "page.waitForTimeout(10)";',
      '// test-safety-ignore: đồng hồ giả',
      'setTimeout(cb, 10);',
    ].join('\n'),
  );
  for (const name of [
    'dist/a.test.ts',
    'x/node_modules/e2e/x.ts',
    'reference/a.test.ts',
    'a.spec.ts',
  ]) {
    write(name, 'expect(password).toBe(x);');
  }
  run(0);
  write('bad.test.ts', '// test-safety-ignore:   \nsetTimeout(cb, 10);');
  expect(run(1)).toContain('bad.test.ts:2 fixed-wait ');
});

it('giữ nền khi dịch dòng, chặn bản sao dư và mã mới dù cùng tệp', () => {
  const bad = 'expect(token).toBe("SENTINEL-9f3a");';
  write('old.test.ts', bad);
  run(0, '--update-baseline');
  const content = readFileSync(path.join(cwd, 'scripts/check-test-safety.baseline.json'), 'utf8');
  expect(!content.includes('SENTINEL-9f3a')).toBe(true);
  write('old.test.ts', '\n   ' + bad);
  run(0);
  write('old.test.ts', [bad, bad, 'expect(secret).toBe(x);'].join('\n'));
  const output = run(1);
  expect(output).toContain('old.test.ts:2 sensitive-expect');
  expect(output).toContain('old.test.ts:3 sensitive-expect');
  expect(output).not.toContain('old.test.ts:1 ');
});
