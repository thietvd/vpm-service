import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { expectSafe } from '../../../web/e2e/helpers-core.js';

const ENTRY = fileURLToPath(new URL('../../src/cli/migrate.ts', import.meta.url));

/** Stands for everything that must never be printed. */
const HIDDEN = 'an-khong-duoc-in';
/** Nothing listens on port 1. */
const UNREACHABLE = `postgres://vpm:${HIDDEN}@127.0.0.1:1/vpm`;

/** Node runs TypeScript, but does not look for `x.ts` when the source imports `x.js`. */
const RESOLVE_TS = `
  import { registerHooks } from 'node:module';
  registerHooks({
    resolve(specifier, context, next) {
      const isOurs = specifier.startsWith('.') && context.parentURL?.endsWith('.ts');
      return next(isOurs ? specifier.replace(/\\.js$/, '.ts') : specifier, context);
    },
  });
`;
/** An error that no `await` of the command can see. */
const THROW_LATER = `
  import net from 'node:net';
  net.Socket.prototype.connect = function () {
    setTimeout(() => { throw new Error('${HIDDEN}'); }, 0);
    return this;
  };
`;

/** Runs the file as `node dist/cli/migrate.js` runs in the container, with this environment only. */
function runEntry(env: Record<string, string>, ...preloads: string[]) {
  const imports = [RESOLVE_TS, ...preloads].flatMap((code) => [
    '--import',
    `data:text/javascript,${encodeURIComponent(code)}`,
  ]);
  return new Promise<{ code: unknown; stdout: string; stderr: string }>((resolve) => {
    execFile(
      process.execPath,
      [
        '--conditions=@vpm/source',
        '--experimental-transform-types',
        '--disable-warning=ExperimentalWarning',
        ...imports,
        ENTRY,
      ],
      { env, timeout: 30_000 },
      (err, stdout, stderr) => resolve({ code: err === null ? 0 : err.code, stdout, stderr }),
    );
  });
}

describe('cli/migrate.ts chạy như một tiến trình', { timeout: 40_000 }, () => {
  it.each<[string, Record<string, string>, string[], string]>([
    ['thiếu DATABASE_URL', {}, [], 'Missing required environment variable: DATABASE_URL\n'],
    ['không nối được máy chủ', { DATABASE_URL: UNREACHABLE }, [], 'ROLE UNKNOWN\n'],
    // `pg` warns about this mode as soon as it reads the address.
    [
      'địa chỉ có sslmode=require',
      { DATABASE_URL: `${UNREACHABLE}?sslmode=require` },
      [],
      'ROLE UNKNOWN\n',
    ],
    ['lỗi không ai bắt', { DATABASE_URL: UNREACHABLE }, [THROW_LATER], 'UNKNOWN\n'],
  ])('%s: thoát 1, chỉ in một dòng ở stderr', async (_name, env, preloads, expected) => {
    const { code, stdout, stderr } = await runEntry(env, ...preloads);
    expect(code).toBe(1);
    expectSafe(stdout === '', 'không được in gì ở stdout');
    expectSafe(!stderr.includes(HIDDEN), 'stderr không được chứa phần phải giấu');
    expectSafe(stderr === expected, 'stderr phải đúng một dòng');
  });
});
