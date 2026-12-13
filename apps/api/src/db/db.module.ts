import { Global, Inject, Module, type OnApplicationShutdown } from '@nestjs/common';
import { ENV, loadEnv, type Env } from '../config/env.js';
import { createDb, type Db, type DbConfig, type DbHandle } from './client.js';

export const DB = Symbol('DB');
export const DB_HANDLE = Symbol('DB_HANDLE');

function dbConfigFromEnv(env: Env): DbConfig {
  return env.databaseUrl !== undefined
    ? { kind: 'pg', url: env.databaseUrl }
    : { kind: 'pglite', ...(env.pgliteDir !== undefined ? { dataDir: env.pgliteDir } : {}) };
}

@Global()
@Module({
  providers: [
    {
      provide: ENV,
      useFactory: (): Env => loadEnv(process.env),
    },
    {
      provide: DB_HANDLE,
      useFactory: async (env: Env): Promise<DbHandle> =>
        createDb(dbConfigFromEnv(env), { migrationsDir: env.migrationsDir }),
      inject: [ENV],
    },
    {
      provide: DB,
      useFactory: (handle: DbHandle): Db => handle.db,
      inject: [DB_HANDLE],
    },
  ],
  exports: [ENV, DB, DB_HANDLE],
})
export class DbModule implements OnApplicationShutdown {
  constructor(@Inject(DB_HANDLE) private readonly handle: DbHandle) {}

  async onApplicationShutdown(): Promise<void> {
    await this.handle.close();
  }
}
