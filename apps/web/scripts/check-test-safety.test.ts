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

function checkRule(rule: string, lines: string[]) {
  write('cases.test.ts', lines.join(';\n'));
  const output = run(1);
  for (let i = 1; i <= lines.length; i++) {
    expect(output).toContain(`cases.test.ts:${i} ${rule} `);
  }
}

function checkSensitive(lines: string[]) {
  checkRule('sensitive-expect', lines);
}

it('chặn thông điệp động ở đối số cuối của các helper expectSafe', () => {
  checkRule('unsafe-safe-message', [
    'expectSafe(ok, `SENTINEL-9f3a ${value}`)',
    'expectSafeEqual(a, b, "SENTINEL-9f3a" + suffix)',
    'expectSafeThrow(() => fn(a, b), /error/, prefix + message)',
    'await expectSafeRejects(run(), { code: 1 }, format("SENTINEL-9f3a", value),)',
    'expectSafeEqual<number>(a, b, `SENTINEL-9f3a ${a}`)',
    'expectK7Invalidated(qc, keys, `SENTINEL-9f3a ${JSON.stringify(keys)}`)',
    'expectK7Untouched(qc, keys, "SENTINEL-9f3a" + keys.length)',
  ]);
});

it('cho phép thông điệp cố định và bỏ qua khai báo helper', () => {
  write(
    'ok.test.ts',
    [
      'function expectSafe(ok: boolean, fixedMessage: string) {}',
      "expectSafe(ok, 'SENTINEL-9f3a')",
      'expectSafeEqual(a + b, c, "cố định, có dấu +")',
      'expectSafeThrow(() => fn(a, b), /error/, `cố định`)',
      'await expectSafeRejects(run(), { code: 1 }, "cố định",)',
      'expectSafe(ok, fixedMessage)',
      'expectSafeEqual<number>(a, b, "cố định")',
      'expectK7Invalidated(qc, keys, "cố định")',
    ].join(';\n'),
  );
  run(0);
});

it('chặn expect trên header và toàn bộ mảng request', () => {
  checkRule('request-header-expect', [
    'expect(getHeader(req, "SENTINEL-9f3a")).toBeDefined()',
    'expect(request?.headers).not.toEqual({})',
    'expect(req.headers.get("X-CSRF-Token")).toBe("SENTINEL-9f3a")',
    'expect(`SENTINEL-9f3a ${getHeader(req, "a")}`).toBe("ok")',
    'expect(req["X-CsRf-Token"]).toBeTruthy()',
    'expect(calls).toEqual([])',
    'expect(requests).not.toContainEqual(req)',
    'expect(fetchCalls).toMatchObject([])',
  ]);
});

it('cho phép đếm request, dùng expectSafe và so các chủ thể khác', () => {
  write(
    'ok.test.ts',
    [
      'expect(calls.length).toBe(1)',
      'expect(calls).toHaveLength(1)',
      'expect(requests).not.toHaveLength(0)',
      'expectSafe(getHeader(req, "x-csrf-token") === value, "cố định")',
      'expect(fetchCallsCount).toBe(1)',
      'expect(name).toBe("x-csrf-token")',
      'expect("getHeader(").toBeDefined()',
      'expect(req.headers.get("Accept")).toBe("text/html")',
      'expect((await send({ "x-csrf-token": t })).status).toBe(200)',
    ].join(';\n'),
  );
  run(0);
});

it('chặn khai báo hàm so sánh sâu tự viết', () => {
  checkRule('custom-deep-equal', [
    'function deepEqual(a, b) { return a === "SENTINEL-9f3a" }',
    'function isDeep_Equal<T>(a: T, b: T): boolean { return a === b }',
    'const DEEPEQUAL = (a, b) => a === b',
    'const isEqual = (a: unknown, b: unknown): boolean => a === b',
    'const isDeepEqual = x => x === "SENTINEL-9f3a"',
    'const deep_equal = <T,>(a: T, b: T) => a === b',
    'const isDeepEqual: Compare = async (a, b) => a === b',
  ]);
});

it('bỏ qua lời gọi, tên gần giống và biến không phải hàm mũi tên', () => {
  write(
    'ok.test.ts',
    [
      'expectSafeEqual(a, b, "SENTINEL-9f3a")',
      'function isEqualDate(a, b) { return a === b }',
      'const deepEqualRows = (a, b) => a === b',
      'const deepEqual = importedComparator',
      'const isEqual = compare(a, b)',
      'deepEqual(a, b)',
    ].join(';\n'),
  );
  run(0);
});

it('kiểm vế trái và các đối số của not.toHaveProperty', () => {
  checkSensitive([
    'expect(snapshot).not.toHaveProperty("id")',
    'expect(allItems[0]).not.toHaveProperty("x")',
    'expect(data).not.toHaveProperty("a" + secret)',
    'expect(data).not.toHaveProperty("id", csrfToken)',
    'expect(data).not.toHaveProperty("password_hash", null)',
    'expect(data).not.toHaveProperty("password" + suffix)',
    'expect(data, password).not.toHaveProperty("password")',
  ]);
});

it('kiểm expect.soft và expect.poll ở cả hai vế', () => {
  checkSensitive([
    'expect.soft(user.password).toBe("SENTINEL-9f3a")',
    'await expect.poll(() => data.token).not.toEqual("SENTINEL-9f3a")',
    'expect.soft(data).resolves.toBe(secret)',
    'expect.poll(() => data).rejects.toEqual(newPassword)',
  ]);
});

it('không miễn phép nối và không cắt nội suy ở ngoặc lồng', () => {
  checkSensitive([
    'expect(password + foo.includes("x")).toBe("y")',
    'expect(password + Boolean(x)).toEqual(x)',
    'expect(`${fn({ a: 1 }, password)}`).toBe("x")',
    'expect(ok).toEqual(`SENTINEL-9f3a${n}${fn({ a: { b: "}" } }, token)}`)',
  ]);
});

it('chặn mẫu băm, BIOS, mật khẩu tạm và snapshot của PR 117', () => {
  checkSensitive([
    'expect(row.bios_password_enc).toBe(null)',
    'expect(body.user).toHaveProperty("password_hash")',
    'expect(row["token_hash"]).toEqual(x)',
    'expect(body.tempPassword).toHaveLength(16)',
    'expect(snapshot).toEqual(before)',
    'expect(stdout).toContain(tempPassword)',
    'expect(result).rejects.toMatchObject({ password_hash: x })',
  ]);
});

it('bắt tên camelCase ở cả đầu và cuối, giá và dữ liệu audit của PR 120', () => {
  const names = [
    'newPassword',
    'currentPassword',
    'oldPassword',
    'biosPassword',
    'passwordHash',
    'tokenHash',
    'biosPasswordEnc',
    'csrfToken',
    'oldToken',
    'newToken',
    'accessToken',
    'refreshToken',
    'sessionToken',
    'costPrice',
    'listPrice',
    'salesPrice',
    'settlementPrice',
    'newPasswd',
    'passwdInput',
    'apiSecret',
    'secretKey',
    'priceField',
  ];
  checkSensitive([
    ...names.map((name) => `expect(x).toEqual(${name})`),
    'expect(allItems).toHaveLength(total)',
    'expect(oldVal).toContain(bios)',
    'expect(newVal).toHaveText(x)',
    'expect(row.old_value).toBe(x)',
    'expect(row.new_value).toEqual(x)',
    'expect(cell).toContainText(price)',
  ]);
});

it('chặn giá trị ô mật khẩu của PR 118 qua biến và locator', () => {
  checkSensitive([
    'expect(passwordInput.value).toBe("")',
    'expect(curPwdInput.value).toBe("")',
    'expect(newPwdInput.value).toBe("")',
    'expect(confirmPwdInput.value).toBe("")',
    'expect(input.value).toBe(tempPwd)',
    'expect(screen.getByLabelText<HTMLInputElement>("Mật khẩu hiện tại").value).toBe("")',
    'await expect(page.getByLabel("Mật khẩu mới")).toHaveValue("")',
    'expect(screen.getByLabelText("Password").value).toBe("")',
    'expect(page.getByRole("textbox", {name: /mật khẩu/i})).toHaveValue("")',
    'expect(page.getByPlaceholder(/PASSWORD/i)).toHaveValue("")',
    'expect(page.locator("input[type=password]")).toHaveValue("")',
    'expect(x).toEqual(screen.getByLabelText("Password").value)',
  ]);
});

it('miễn kiểm tra boolean, cờ, tên gần giống và tên trường vắng mặt', () => {
  write(
    'ok.test.ts',
    [
      'expect("password_hash" in Object(snapshot)).toBe(false)',
      'expect(passwordInput instanceof HTMLInputElement).toBe(true)',
      'expect(row.password_hash !== null).toBe(true)',
      'expect(row.token_hash === x).toBe(false)',
      'expect(keys.includes(row.bios_password_enc)).toBe(false)',
      'expect.soft(body).not.toHaveProperty("password_hash")',
      'expect.poll(() => row.token_hash === x).toBe(true)',
      'expect.poll(async () => Boolean(row.password)).toBe(true)',
      'expect(curPwdInput.value === "").toBe(true)',
      'expect(curPwdInput.disabled).toBe(false)',
      'expect(screen.getByRole<HTMLButtonElement>("button", { name: "Đổi mật khẩu" }).disabled).toBe(true)',
      'expect(screen.getByLabelText<HTMLInputElement>("Mật khẩu hiện tại").value === "").toBe(true)',
      'expect(user.must_change_password).toBe(user.has_bios_password)',
      'expect(passwordless).toEqual(tokenizer)',
      'expect(screen.getByLabelText("Password").value === "").toBe(true)',
      'expect(page.getByRole("textbox", { name: "Tên" })).toHaveValue("")',
      'expect(title).toHaveText("Mật khẩu mới")',
      'expect(`${fn({ a: 1 }, token === x) === true}`).toEqual("true")',
    ].join(';\n'),
  );
  run(0);
});

it('dùng cùng khóa nền LF và CRLF cho template nhiều dòng', () => {
  const code = 'expect(token).toEqual(`SENTINEL-9f3a\nend`)';
  write('a.test.ts', code);
  run(0, '--update-baseline');
  write('a.test.ts', code.replace('\n', '\r\n'));
  expect(run(0)).toContain('0 mới, 1 đã có trong nền');
});

it('không chặn cấu hình timeout Playwright hoặc độ trễ động', () => {
  write(
    'e2e/timeout.ts',
    [
      'testInfo.setTimeout(60_000)',
      'test.info().setTimeout(60_000)',
      'test.setTimeout(60_000)',
      'setTimeout(fn, n * 1000)',
    ].join(';\n'),
  );
  run(0);
});

it('chặn chờ cố định bằng phép tính, kể cả trong e2e TSX', () => {
  const file = 'web/e2e/sub/timers.tsx';
  const lines = [
    'setTimeout(fn, 2 * 1000)',
    'window.setTimeout(fn, 1000 / 2)',
    'globalThis.setTimeout(fn, (1 + 2) * 1_000)',
    'self.setTimeout(fn, 500 - 20)',
    'global.setTimeout(1000)',
  ];
  write(file, lines.join(';\n'));
  const output = run(1);
  for (let i = 1; i <= lines.length; i++) expect(output).toContain(`${file}:${i} fixed-wait `);
});

it('chỉ miễn kết quả an toàn đã rà trong kho, vẫn chặn giá trị gốc', () => {
  write(
    'ok.test.ts',
    [
      'expect((await request(s).set(header, user.csrfToken)).status).toBe(404)',
      'expect(priceAuditorRole.status).toBe(201)',
      'expect(priceUpdateRes.status()).toBe(200)',
      'expect(await verifyPassword(hash, password)).toBe(true)',
      'expect(workbookContainsAny(sheet, [biosSecret])).toBe(false)',
      'expect(sameAuditRows(priceRows, expected)).toBe(true)',
      'expect(hasExactPrices(row, prices) && row.bios_password_enc === cipher).toBe(true)',
      'expect(a.length + b.length + passwordChangeRows.length).toBe(total)',
      'expect(passwordPosts).toBe(0)',
      'expect(summary.leakedSecret).toBe(false)',
      'expect(document.getElementById(passwordErrId!)?.textContent).toContain("Lỗi")',
    ].join(';\n'),
  );
  run(0);
  checkSensitive([
    'expect(controller.list(query, {authSession: {csrfToken: "x"}})).rejects.toMatchObject({status: 401})',
    'expect(priceRows).toEqual(expected)',
    'expect(password + status.length).toBe(0)',
    'expect(secret + response.status()).toBe(x)',
    'expect(passwordInput.value).toBe("")',
    'expect(response.status).toBe(csrfToken)',
    'expect(passwordPosts).toContain(x)',
    'expect(summary.leakedSecret).toBe(x)',
    'expect(data).toHaveProperty("passwordPosts")',
  ]);
});
