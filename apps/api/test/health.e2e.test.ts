import { Body, Controller, Post } from '@nestjs/common';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ENV, type Env } from '../src/config/env.js';
import { Public } from '../src/modules/m1-platform/core/auth.guard.js';
import { createTestApp, type TestApp } from './helpers/test-app.js';

@Public()
@Controller('test-echo')
class TestEchoController {
  @Post()
  echo(@Body() body: unknown): { ok: true; size: number } {
    return { ok: true, size: JSON.stringify(body).length };
  }
}

describe('Health and HTTP error handling (e2e)', () => {
  let testApp: TestApp;

  beforeAll(async () => {
    testApp = await createTestApp({
      controllers: [TestEchoController],
      env: { LOGIN_RATE_LIMIT_PER_MIN: '7' },
    });
  });

  afterAll(async () => {
    await testApp.close();
  });

  it('provides overridden ENV through NestJS DI container', () => {
    const env = testApp.app.get<Env>(ENV);
    expect(env.nodeEnv).toBe('test');
    expect(env.loginRateLimitPerMin).toBe(7);
  });

  it('GET /api/v1/health returns 200 { status: "ok", db: "ok" }', async () => {
    const res = await request(testApp.app.getHttpServer()).get('/api/v1/health');
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ status: 'ok', db: 'ok' });
    expect(res.headers['x-powered-by']).toBeUndefined();
  });

  it('GET /api/v1/khong-co returns 404 { code: "NOT_FOUND" }', async () => {
    const res = await request(testApp.app.getHttpServer()).get('/api/v1/khong-co');
    expect(res.status).toBe(404);
    expect(res.body).toMatchObject({ code: 'NOT_FOUND' });
  });

  it('POST malformed JSON returns 400 VALIDATION_FAILED without echoing request body', async () => {
    const res = await request(testApp.app.getHttpServer())
      .post('/api/v1/test-echo')
      .set('Content-Type', 'application/json')
      .send('{"password": abc');
    expect(res.status).toBe(400);
    expect(res.body).toEqual({
      code: 'VALIDATION_FAILED',
      message: 'Malformed JSON body',
    });
    expect(JSON.stringify(res.body)).not.toContain('abc');
    expect(JSON.stringify(res.body)).not.toContain('password');
  });

  it('POST ~500 KB JSON payload is accepted (proving limit is above default 100 KB)', async () => {
    const medium = JSON.stringify({ data: 'a'.repeat(500 * 1024) });
    const res = await request(testApp.app.getHttpServer())
      .post('/api/v1/test-echo')
      .set('Content-Type', 'application/json')
      .send(medium);
    expect(res.status).not.toBe(413);
    expect(res.status).toBe(201);
  });

  it('POST 2 MB JSON payload returns 413 PAYLOAD_TOO_LARGE', async () => {
    const huge = JSON.stringify({ data: 'a'.repeat(2 * 1024 * 1024) });
    const res = await request(testApp.app.getHttpServer())
      .post('/api/v1/test-echo')
      .set('Content-Type', 'application/json')
      .send(huge);
    expect(res.status).toBe(413);
    expect(res.body).toEqual({
      code: 'PAYLOAD_TOO_LARGE',
      message: 'Payload too large',
    });
  });
});
