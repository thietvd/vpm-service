import { StreamableFile, type CallHandler, type ExecutionContext } from '@nestjs/common';
import { firstValueFrom, of } from 'rxjs';
import { describe, expect, it } from 'vitest';
import { SerializeInterceptor } from '../src/common/serialize.interceptor.js';

function runInterceptor(value: unknown): Promise<unknown> {
  const interceptor = new SerializeInterceptor();
  const next: CallHandler = { handle: () => of(value) };
  return firstValueFrom(interceptor.intercept({} as ExecutionContext, next));
}

describe('SerializeInterceptor', () => {
  it('converts Date instances to +07:00 ISO strings at every level and keeps null', async () => {
    const payload = {
      at: new Date('2026-12-12T01:30:00.789Z'),
      list: [{ d: new Date('2026-12-31T17:00:00Z') }],
      n: null,
    };

    const result = await runInterceptor(payload);
    expect(result).toEqual({
      at: '2026-12-12T08:30:00+07:00',
      list: [{ d: '2027-01-01T00:00:00+07:00' }],
      n: null,
    });
  });

  it('converts invalid Date instances to null without throwing', async () => {
    const result = await runInterceptor({
      bad: new Date(NaN),
      nested: [new Date('invalid')],
    });
    expect(result).toEqual({
      bad: null,
      nested: [null],
    });
  });

  it('passes Buffer, Uint8Array and StreamableFile through untouched', async () => {
    const buf = Buffer.from('excel-bytes');
    const bytes = new Uint8Array([1, 2, 3]);
    const file = new StreamableFile(buf);

    expect(await runInterceptor(buf)).toBe(buf);
    expect(await runInterceptor(bytes)).toBe(bytes);
    expect(await runInterceptor(file)).toBe(file);
  });
});
