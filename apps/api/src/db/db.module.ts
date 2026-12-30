import {
  Global,
  Inject,
  Module,
  type DynamicModule,
  type OnApplicationShutdown,
  type Provider,
} from '@nestjs/common';
import { ENV, loadEnv, type Env } from '../config/env.js';
import { createDb, type Db, type DbConfig, type DbHandle } from './client.js';

export const DB = Symbol('DB');
export const DB_HANDLE = Symbol('DB_HANDLE');

const WORKER_DB_POOL_MAX = 5;

function dbConfigFromEnv(env: Env, pgMax?: number): DbConfig {
  return env.databaseUrl !== undefined
    ? {
        kind: 'pg',
        url: env.databaseUrl,
        ...(pgMax !== undefined ? { max: pgMax } : {}),
      }
    : { kind: 'pglite', ...(env.pgliteDir !== undefined ? { dataDir: env.pgliteDir } : {}) };
}

function createDbProviders(pgMax?: number): Provider[] {
  return [
    {
      provide: ENV,
      useFactory: (): Env => loadEnv(process.env),
    },
    {
      provide: DB_HANDLE,
      useFactory: async (env: Env): Promise<DbHandle> =>
        createDb(dbConfigFromEnv(env, pgMax), {
          migrationsDir: env.migrationsDir,
          bossMigrate: env.migrateOnStart,
        }),
      inject: [ENV],
    },
    {
      provide: DB,
      useFactory: (handle: DbHandle): Db => handle.db,
      inject: [DB_HANDLE],
    },
  ];
}

@Global()
@Module({
  providers: createDbProviders(),
  exports: [ENV, DB, DB_HANDLE],
})
export class DbModule implements OnApplicationShutdown {
  constructor(@Inject(DB_HANDLE) private readonly handle: DbHandle) {}

  static forWorker(): DynamicModule {
    return {
      module: DbModule,
      global: true,
      providers: createDbProviders(WORKER_DB_POOL_MAX),
      exports: [ENV, DB, DB_HANDLE],
    };
  }

  async onApplicationShutdown(): Promise<void> {
    await this.handle.close();
  }
}
