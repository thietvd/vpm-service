import { execFile } from 'node:child_process';
import { createRequire } from 'node:module';
import { vi } from 'vitest';
import { migrateDatabase, runMigrateCli } from '../../src/cli/migrate.js';

/** The message of the error, which holds a step and a code only. */
export async function failureOf(run: () => Promise<void>): Promise<string | null> {
  try {
    await run();
    return null;
  } catch (err) {
    return (err as Error).message;
  }
}

/** The command of pg-boss itself. Its output names the server: never put it in an assertion. */
export function runPgBossCli(
  command: 'migrate' | 'doctor',
  url: string,
): Promise<{ code: number; stdout: string; stderr: string }> {
  return new Promise((resolve) => {
    execFile(
      process.execPath,
      [createRequire(import.meta.url).resolve('pg-boss/dist/cli.js'), command],
      { env: { PGBOSS_DATABASE_URL: url } },
      (err, stdout, stderr) =>
        resolve({ code: err === null ? 0 : Number(err.code), stdout, stderr }),
    );
  });
}

/**
 * Runs the command as a person would, and collects everything the process writes, also what goes
 * around `runMigrateCli`.
 */
export async function runCommand(opts: { url: string; appRole: string; migrationsDir?: string }) {
  let output = '';
  const collect = (...parts: unknown[]) => {
    output += parts.map(String).join(' ');
    return true;
  };
  const spies = [
    vi.spyOn(process.stdout, 'write').mockImplementation(collect),
    vi.spyOn(process.stderr, 'write').mockImplementation(collect),
    ...(['log', 'info', 'warn', 'error', 'debug'] as const).map((method) =>
      vi.spyOn(console, method).mockImplementation(collect),
    ),
  ];
  try {
    const code = await runMigrateCli(
      { DATABASE_URL: opts.url },
      { migrateFn: ({ url }) => migrateDatabase({ ...opts, url }) },
    );
    return { code, output };
  } finally {
    spies.forEach((spy) => spy.mockRestore());
  }
}
