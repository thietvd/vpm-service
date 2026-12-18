import { randomBytes, randomUUID } from 'node:crypto';
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { Test } from '@nestjs/testing';
import { sql } from 'drizzle-orm';
import pg from 'pg';
import request from 'supertest';
import { afterEach, describe, expect, it } from 'vitest';
import { AppModule, configureApp } from '../../src/app.module.js';
import { ENV, loadEnv, resolveMigrationsDir } from '../../src/config/env.js';
import { createDb, type DbHandle } from '../../src/db/client.js';
import { DB_HANDLE } from '../../src/db/db.module.js';
import { extractRows, getPgError } from '../../src/db/pg-utils.js';
import { hashSessionToken } from '../../src/modules/m1-platform/core/session.service.js';
import { extractSessionCookie, insertTestUser } from '../helpers/test-user.js';
import { awaitSensitiveRequest } from '../helpers/writer-verification.js';

interface DrizzleJournal {
  version: string;
  dialect: string;
  entries: Array<{
    idx: number;
    version: string;
    when: number;
    tag: string;
    breakpoints: boolean;
  }>;
}

interface RawTestDb {
  handle: DbHandle;
  reopenWithMigrations(migrationsDir: string): Promise<DbHandle>;
  cleanup(): Promise<void>;
}

async function withAdminClient<T>(
  adminUrl: string,
  fn: (client: pg.Client) => Promise<T>,
): Promise<T> {
  const client = new pg.Client({ connectionString: adminUrl });
  await client.connect();
  try {
    return await fn(client);
  } finally {
    await client.end();
  }
}

async function createIsolatedDb(migrationsDir: string): Promise<RawTestDb> {
  const testDbUrl = process.env['TEST_DATABASE_URL'];
  if (!testDbUrl) {
    const dataDir = await mkdtemp(join(tmpdir(), 'vpm-pglite-mig-'));
    let activeHandle = await createDb({ kind: 'pglite', dataDir }, { migrationsDir });
    return {
      handle: activeHandle,
      reopenWithMigrations: async (nextMigrationsDir: string) => {
        await activeHandle.close();
        activeHandle = await createDb(
          { kind: 'pglite', dataDir },
          { migrationsDir: nextMigrationsDir },
        );
        return activeHandle;
      },
      cleanup: async () => {
        await activeHandle.close();
        await rm(dataDir, { recursive: true, force: true });
      },
    };
  }

  const dbName = `vpm_mig_${randomUUID().replace(/-/g, '')}`;
  await withAdminClient(testDbUrl, async (client) => {
    await client.query(`CREATE DATABASE "${dbName}"`);
  });

  const targetUrl = new URL(testDbUrl);
  targetUrl.pathname = `/${dbName}`;
  let activeHandle = await createDb(
    { kind: 'pg', url: targetUrl.toString(), connectionTimeoutMillis: 3000 },
    { migrationsDir },
  );

  return {
    handle: activeHandle,
    reopenWithMigrations: async (nextMigrationsDir: string) => {
      await activeHandle.close();
      activeHandle = await createDb(
        { kind: 'pg', url: targetUrl.toString(), connectionTimeoutMillis: 3000 },
        { migrationsDir: nextMigrationsDir },
      );
      return activeHandle;
    },
    cleanup: async () => {
      await activeHandle.close();
      await withAdminClient(testDbUrl, async (client) => {
        await client.query(`DROP DATABASE IF EXISTS "${dbName}" WITH (FORCE)`);
      });
    },
  };
}

async function buildPre0013MigrationsDir(): Promise<string> {
  const realDir = resolveMigrationsDir();
  const journalRaw = await readFile(join(realDir, 'meta', '_journal.json'), 'utf8');
  const journal = JSON.parse(journalRaw) as DrizzleJournal;
  const preEntries = journal.entries.filter((entry) => entry.idx <= 12);

  const dir = await mkdtemp(join(tmpdir(), 'vpm-pre0013-mig-'));
  await mkdir(join(dir, 'meta'), { recursive: true });
  await writeFile(
    join(dir, 'meta', '_journal.json'),
    JSON.stringify({ ...journal, entries: preEntries }, null, 2),
    'utf8',
  );
  for (const entry of preEntries) {
    await cp(join(realDir, `${entry.tag}.sql`), join(dir, `${entry.tag}.sql`));
  }
  return dir;
}

async function startNestOnHandle(handle: DbHandle): Promise<{
  app: NestExpressApplication;
  close: () => Promise<void>;
}> {
  const env = loadEnv({ NODE_ENV: 'test', LOGIN_RATE_LIMIT_PER_MIN: '0' });
  const fakeHandle: DbHandle = {
    db: handle.db,
    migrate: async () => {},
    close: async () => {},
  };

  const moduleRef = await Test.createTestingModule({
    imports: [AppModule],
  })
    .overrideProvider(ENV)
    .useValue(env)
    .overrideProvider(DB_HANDLE)
    .useValue(fakeHandle)
    .compile();

  const app = moduleRef.createNestApplication<NestExpressApplication>();
  configureApp(app, env);

  let closing = false;
  if (process.platform === 'win32') {
    const httpServer = app.getHttpServer();
    httpServer.on('connection', (sock) => {
      const origDestroy = sock.destroy.bind(sock);
      sock.destroy = (...args: Parameters<typeof sock.destroy>) => {
        if (!closing && args.length === 0 && !sock.destroyed) {
          sock.end();
          return sock;
        }
        return origDestroy(...args);
      };
    });
  }

  await app.listen(0, '127.0.0.1');
  return {
    app,
    close: async () => {
      closing = true;
      await app.close();
    },
  };
}

describe('Migration 0013: user_session.client_type (Q1)', { timeout: 30_000 }, () => {
  const tempDirs: string[] = [];
  const dbs: RawTestDb[] = [];
  const apps: Array<{ close: () => Promise<void> }> = [];

  afterEach(async () => {
    while (apps.length > 0) {
      await apps.pop()!.close();
    }
    while (dbs.length > 0) {
      await dbs.pop()!.cleanup();
    }
    while (tempDirs.length > 0) {
      await rm(tempDirs.pop()!, { recursive: true, force: true });
    }
  });

  it('migrates a pre-0013 database with active and already-revoked sessions per Q1, invalidates old cookies, and supports WEB/APP re-login', async () => {
    const preDir = await buildPre0013MigrationsDir();
    tempDirs.push(preDir);

    const isolated = await createIsolatedDb(preDir);
    dbs.push(isolated);

    // 1. Run migrations 0000..0012
    await isolated.handle.migrate();

    const user = await insertTestUser(isolated.handle.db, {
      username: 'mig.legacy.user',
      password: 'MigrationUserPass#1',
    });

    const activeToken = randomBytes(24).toString('base64url');
    const revokedToken = randomBytes(24).toString('base64url');
    const activeSessionId = randomUUID();
    const revokedSessionId = randomUUID();
    const preservedRevokedAt = new Date('2026-12-01T10:00:00.000Z');
    const now = new Date();
    const futureExpiry = new Date(now.getTime() + 8 * 60 * 60 * 1000);

    // 2. Insert legacy sessions before column client_type exists
    await isolated.handle.db.execute(sql`
      INSERT INTO "user_session"
        ("id", "token_hash", "csrf_token", "user_id", "created_at", "last_seen_at", "expires_at", "revoked_at", "ip", "user_agent")
      VALUES
        (${activeSessionId}, ${hashSessionToken(activeToken)}, ${randomBytes(16).toString('base64url')}, ${user.id}, ${now}, ${now}, ${futureExpiry}, NULL, '127.0.0.1', 'LegacyBrowser'),
        (${revokedSessionId}, ${hashSessionToken(revokedToken)}, ${randomBytes(16).toString('base64url')}, ${user.id}, ${now}, ${now}, ${futureExpiry}, ${preservedRevokedAt}, '127.0.0.1', 'LegacyBrowser')
    `);

    // 3. Apply full migrations (0013 runs on top of 0000..0012)
    const upgraded = await isolated.reopenWithMigrations(resolveMigrationsDir());
    await upgraded.migrate();

    // 4. Verify legacy rows: both have client_type='WEB', active row revoked now, revoked row kept original timestamp
    const rows = extractRows<{
      id: string;
      client_type: string;
      revoked_at: Date | string | null;
    }>(
      await upgraded.db.execute(sql`
        SELECT id, client_type, revoked_at
        FROM "user_session"
        WHERE id IN (${activeSessionId}, ${revokedSessionId})
      `),
    );
    const activeRow = rows.find((r) => r.id === activeSessionId);
    const revokedRow = rows.find((r) => r.id === revokedSessionId);

    expect(activeRow?.client_type).toBe('WEB');
    expect(activeRow?.revoked_at).not.toBeNull();

    expect(revokedRow?.client_type).toBe('WEB');
    expect(revokedRow?.revoked_at).not.toBeNull();
    expect(new Date(revokedRow!.revoked_at!).toISOString()).toBe(preservedRevokedAt.toISOString());

    // 5. Boot API on upgraded DB: old active cookie -> 401; re-login creates WEB and APP sessions cleanly
    const nest = await startNestOnHandle(upgraded);
    apps.push(nest);
    const server = nest.app.getHttpServer();

    const oldCookieRes = await awaitSensitiveRequest(
      'Pre-migration cookie GET /me',
      request(server).get('/api/v1/me').set('Cookie', `vpm_session=${activeToken}`),
    );
    expect(oldCookieRes.status).toBe(401);
    const oldCookieCode = (oldCookieRes.body as { code?: unknown }).code;
    expect(oldCookieCode === 'UNAUTHENTICATED').toBe(true);

    const webRelogin = await awaitSensitiveRequest(
      'Post-migration WEB login',
      request(server)
        .post('/api/v1/auth/login')
        .send({ username: user.username, password: user.password }),
    );
    expect(webRelogin.status).toBe(200);
    const webCookie = extractSessionCookie(webRelogin.headers['set-cookie']);

    const appRelogin = await awaitSensitiveRequest(
      'Post-migration APP login',
      request(server)
        .post('/api/v1/auth/login')
        .set('X-VPM-Client', 'app')
        .send({ username: user.username, password: user.password }),
    );
    expect(appRelogin.status).toBe(200);
    const appCookie = extractSessionCookie(appRelogin.headers['set-cookie']);

    const webTokenHash = hashSessionToken(webCookie.token);
    const appTokenHash = hashSessionToken(appCookie.token);
    const newRows = extractRows<{ token_hash: string; client_type: string; revoked_at: unknown }>(
      await upgraded.db.execute(sql`
        SELECT token_hash, client_type, revoked_at
        FROM "user_session"
        WHERE token_hash IN (${webTokenHash}, ${appTokenHash})
      `),
    );
    const webRow = newRows.find((r) => r.token_hash === webTokenHash);
    const appRow = newRows.find((r) => r.token_hash === appTokenHash);
    expect(webRow?.client_type === 'WEB' && webRow.revoked_at === null).toBe(true);
    expect(appRow?.client_type === 'APP' && appRow.revoked_at === null).toBe(true);
  });

  it('migrates a fresh database cleanly and enforces NOT NULL, no default, and CHECK constraint on client_type', async () => {
    const isolated = await createIsolatedDb(resolveMigrationsDir());
    dbs.push(isolated);

    await isolated.handle.migrate();

    // Column metadata: NOT NULL and no DEFAULT
    const colInfo = extractRows<{ is_nullable: string; column_default: string | null }>(
      await isolated.handle.db.execute(sql`
        SELECT is_nullable, column_default
        FROM information_schema.columns
        WHERE table_schema = 'public'
          AND table_name = 'user_session'
          AND column_name = 'client_type'
      `),
    );
    expect(colInfo).toEqual([{ is_nullable: 'NO', column_default: null }]);

    const user = await insertTestUser(isolated.handle.db, {
      username: 'mig.constraints.user',
      password: 'ConstraintUserPass#1',
    });
    const now = new Date();
    const exp = new Date(now.getTime() + 3600_000);

    // Omitting client_type -> rejected (NOT NULL violation 23502)
    let missingErr: unknown;
    try {
      await isolated.handle.db.execute(sql`
        INSERT INTO "user_session"
          ("id", "token_hash", "csrf_token", "user_id", "created_at", "last_seen_at", "expires_at")
        VALUES
          (${randomUUID()}, ${hashSessionToken('tok-missing')}, 'csrf', ${user.id}, ${now}, ${now}, ${exp})
      `);
    } catch (err) {
      missingErr = err;
    }
    expect(getPgError(missingErr)?.code).toBe('23502');

    // Explicit NULL client_type -> rejected (23502)
    let nullErr: unknown;
    try {
      await isolated.handle.db.execute(sql`
        INSERT INTO "user_session"
          ("id", "token_hash", "csrf_token", "user_id", "client_type", "created_at", "last_seen_at", "expires_at")
        VALUES
          (${randomUUID()}, ${hashSessionToken('tok-null')}, 'csrf', ${user.id}, NULL, ${now}, ${now}, ${exp})
      `);
    } catch (err) {
      nullErr = err;
    }
    expect(getPgError(nullErr)?.code).toBe('23502');

    // Invalid values ('MOBILE', lowercase 'web') -> rejected by CHECK constraint (23514)
    for (const invalidType of ['MOBILE', 'web', 'app', 'SYSTEM']) {
      let checkErr: unknown;
      try {
        await isolated.handle.db.execute(sql`
          INSERT INTO "user_session"
            ("id", "token_hash", "csrf_token", "user_id", "client_type", "created_at", "last_seen_at", "expires_at")
          VALUES
            (${randomUUID()}, ${hashSessionToken(`tok-bad-${invalidType}`)}, 'csrf', ${user.id}, ${invalidType}, ${now}, ${now}, ${exp})
        `);
      } catch (err) {
        checkErr = err;
      }
      expect(getPgError(checkErr)?.code, `expected 23514 for ${invalidType}`).toBe('23514');
    }

    // Valid values ('WEB', 'APP') -> succeed
    for (const validType of ['WEB', 'APP']) {
      await isolated.handle.db.execute(sql`
        INSERT INTO "user_session"
          ("id", "token_hash", "csrf_token", "user_id", "client_type", "created_at", "last_seen_at", "expires_at")
        VALUES
          (${randomUUID()}, ${hashSessionToken(`tok-ok-${validType}`)}, 'csrf', ${user.id}, ${validType}, ${now}, ${now}, ${exp})
      `);
    }
  });
});
