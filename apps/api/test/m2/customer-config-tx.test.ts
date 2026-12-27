import 'reflect-metadata';
import { Test, type TestingModule } from '@nestjs/testing';
import { DEFAULT_REVIEW_RULES } from '@vpm/email-parser';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AppModule } from '../../src/app.module.js';
import { ApiError } from '../../src/common/errors.js';
import { ENV, loadEnv } from '../../src/config/env.js';
import type { Db, DbHandle } from '../../src/db/client.js';
import { DB_HANDLE } from '../../src/db/db.module.js';
import { CustomerConfigService } from '../../src/modules/m2-customers/customer-config.service.js';
import { customerConfigs } from '../../src/modules/m2-customers/schema.js';
import { insertTestCustomer } from '../helpers/rbac.js';
import { createTestDb, type TestDb } from '../helpers/test-db.js';

describe('M2 CustomerConfigService.getReviewRulesInTx', { timeout: 20_000 }, () => {
  let testDb: TestDb;
  let moduleRef: TestingModule;
  let db: Db;
  let configService: CustomerConfigService;

  beforeAll(async () => {
    testDb = await createTestDb();
    db = testDb.db;

    const env = loadEnv({
      NODE_ENV: 'test',
      LOGIN_RATE_LIMIT_PER_MIN: '0',
    });
    const fakeHandle: DbHandle = {
      db,
      migrate: async () => {},
      close: async () => {},
      pendingMigrations: () => Promise.resolve(0),
      bossOptions: () => {
        throw new Error('bossOptions is not available on fakeHandle');
      },
      bossSenderOptions: () => {
        throw new Error('bossSenderOptions is not available on fakeHandle');
      },
    };

    moduleRef = await Test.createTestingModule({
      imports: [AppModule],
    })
      .overrideProvider(ENV)
      .useValue(env)
      .overrideProvider(DB_HANDLE)
      .useValue(fakeHandle)
      .compile();

    configService = moduleRef.get(CustomerConfigService);
  });

  afterAll(async () => {
    await moduleRef.close();
    await testDb.close();
  });

  it('T06-12: returns default rules when unconfigured, empty array when explicitly configured empty, custom rules when configured, and throws 404 when customer does not exist', async () => {
    const unconfiguredCustomer = await insertTestCustomer(db, { name: 'Unconfigured Bank' });
    const emptyRulesCustomer = await insertTestCustomer(db, { name: 'Empty Rules Bank' });
    const customRulesCustomer = await insertTestCustomer(db, { name: 'Custom Rules Bank' });

    const customInputRules = [
      { match: 'prefix' as const, pattern: 'TEST:' },
      { match: 'contains' as const, pattern: 'CANH BAO TU DONG' },
    ];

    const now = new Date();
    const defaultNotify = {
      to: [],
      cc: [],
      events: {
        NEW: false,
        ASSIGN: false,
        PAUSE: false,
        ARRIVED: false,
        SOLVING: false,
        SOLVED: false,
        APPROVAL: false,
      },
    };
    await db.insert(customerConfigs).values([
      {
        customer_id: emptyRulesCustomer.id,
        bank_notify_config: defaultNotify,
        d10_review_rules: [],
        created_at: now,
        updated_at: now,
      },
      {
        customer_id: customRulesCustomer.id,
        bank_notify_config: defaultNotify,
        d10_review_rules: customInputRules,
        created_at: now,
        updated_at: now,
      },
    ]);

    const [defaultRules, emptyRules, customRules] = await db.transaction(async (tx) => {
      const r1 = await configService.getReviewRulesInTx(unconfiguredCustomer.id, tx);
      const r2 = await configService.getReviewRulesInTx(emptyRulesCustomer.id, tx);
      const r3 = await configService.getReviewRulesInTx(customRulesCustomer.id, tx);
      return [r1, r2, r3] as const;
    });

    expect(defaultRules).toEqual(
      DEFAULT_REVIEW_RULES.map((r) => ({ match: r.match, pattern: r.pattern })),
    );
    expect(emptyRules).toEqual([]);
    expect(customRules).toEqual(customInputRules);

    // Non-existent customer -> 404
    let caught: unknown;
    try {
      await db.transaction(async (tx) => {
        await configService.getReviewRulesInTx(999_999_999, tx);
      });
    } catch (err) {
      caught = err;
    }
    expect(caught).toBeInstanceOf(ApiError);
    expect((caught as ApiError).status).toBe(404);
    expect((caught as ApiError).code).toBe('NOT_FOUND');
  });
});
