import { Body, Controller, Post } from '@nestjs/common';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestApp, type TestApp } from './helpers/test-app.js';

@Controller('test-echo')
class TestEchoController {
  @Post()
  echo(@Body() body: unknown): { ok: true; body: unknown } {
    return { ok: true, body };
  }
}

describe('Health and HTTP error handling (e2e)', () => {
  let testApp: TestApp;

  beforeAll(async () => {
    testApp = await createTestApp({ controllers: [TestEchoController] });
  });

  afterAll(async () => {
    await testApp.close();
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

  it('POST malformed JSON returns 400 VALIDATION_FAILED', async () => {
    const res = await request(testApp.app.getHttpServer())
      .post('/api/v1/test-echo')
      .set('Content-Type', 'application/json')
      .send('{"broken":');
    expect(res.status).toBe(400);
    expect(res.body).toMatchObject({ code: 'VALIDATION_FAILED' });
  });

  it('POST 2 MB JSON payload returns 413 PAYLOAD_TOO_LARGE', async () => {
    const huge = JSON.stringify({ data: 'a'.repeat(2 * 1024 * 1024) });
    const res = await request(testApp.app.getHttpServer())
      .post('/api/v1/test-echo')
      .set('Content-Type', 'application/json')
      .send(huge);
    expect(res.status).toBe(413);
    expect(res.body).toMatchObject({ code: 'PAYLOAD_TOO_LARGE' });
  });
});
