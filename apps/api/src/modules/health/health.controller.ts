import { Controller, Get, Inject } from '@nestjs/common';
import { sql } from 'drizzle-orm';
import type { Db } from '../../db/client.js';
import { DB } from '../../db/db.module.js';

@Controller('health')
export class HealthController {
  constructor(@Inject(DB) private readonly db: Db) {}

  @Get()
  async check(): Promise<{ status: 'ok'; db: 'ok' }> {
    await this.db.execute(sql`SELECT 1`);
    return { status: 'ok', db: 'ok' };
  }
}
