import { Global, Inject, Module, type OnApplicationShutdown } from '@nestjs/common';
import { loadEnv } from '../config/env.js';
import { createDb, type Db, type DbConfig, type DbHandle } from './client.js';

export const DB = Symbol('DB');
export const DB_HANDLE = Symbol('DB_HANDLE');

function dbConfigFromEnv(): { cfg: DbConfig; migrationsDir: string } {
  const env = loadEnv(process.env);
  const cfg: DbConfig =
    env.databaseUrl !== undefined
      ? { kind: 'pg', url: env.databaseUrl }
      : { kind: 'pglite', ...(env.pgliteDir !== undefined ? { dataDir: env.pgliteDir } : {}) };
  return { cfg, migrationsDir: env.migrationsDir };
}

@Global()
@Module({
  providers: [
    {
      provide: DB_HANDLE,
      useFactory: async (): Promise<DbHandle> => {
        const { cfg, migrationsDir } = dbConfigFromEnv();
        return createDb(cfg, { migrationsDir });
      },
    },
    {
      provide: DB,
      useFactory: (handle: DbHandle): Db => handle.db,
      inject: [DB_HANDLE],
    },
  ],
  exports: [DB, DB_HANDLE],
})
export class DbModule implements OnApplicationShutdown {
  constructor(@Inject(DB_HANDLE) private readonly handle: DbHandle) {}

  async onApplicationShutdown(): Promise<void> {
    await this.handle.close();
  }
}
