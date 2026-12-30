import { QueryClient } from '@tanstack/react-query';
import { describe, expect, it } from 'vitest';
import { holdReads, isReadHeld } from './held-reads';

describe('holdReads', () => {
  it('mỗi nơi một dấu: còn một dấu là còn chặn, hết dấu mới thôi', () => {
    const client = new QueryClient();
    expect(isReadHeld(client, 'a')).toBe(false);
    const first = holdReads(client, 'a');
    const second = holdReads(client, 'a');
    expect(isReadHeld(client, 'a')).toBe(true);
    first();
    expect(isReadHeld(client, 'a')).toBe(true);
    second();
    expect(isReadHeld(client, 'a')).toBe(false);
  });

  it('chỉ chặn đúng khóa của đúng client', () => {
    const client = new QueryClient();
    const release = holdReads(client, 'a');
    expect([isReadHeld(client, 'b'), isReadHeld(new QueryClient(), 'a')]).toEqual([false, false]);
    release();
  });

  it('bỏ dấu cũ lần nữa không đụng tới lượt chặn mới', () => {
    const client = new QueryClient();
    const old = holdReads(client, 'a');
    old();
    const release = holdReads(client, 'a');
    old();
    expect(isReadHeld(client, 'a')).toBe(true);
    release();
    expect(isReadHeld(client, 'a')).toBe(false);
  });
});
