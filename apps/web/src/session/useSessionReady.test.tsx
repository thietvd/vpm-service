import { act, renderHook } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createFakeSession, makeMe } from '../../test/helpers/session';
import { useSessionReady } from './useSessionReady';

afterEach(() => {
  vi.restoreAllMocks();
});

describe('useSessionReady (KC-1)', () => {
  it('KC-1: returns ready=true only when all session clauses, permission, and extra pass', () => {
    const session = createFakeSession({
      me: makeMe({
        id: 42,
        permissions: ['team.view', 'team.manage'],
        must_change_password: false,
      }),
      status: 'authenticated',
      isLoggingOut: false,
      isRevalidating: false,
    });
    const wrapper = session.createWrapper();

    const { result, rerender } = renderHook(
      (props: {
        permission?: 'team.manage' | readonly ('team.view' | 'team.manage')[];
        extra?: boolean;
      }) => useSessionReady(props),
      {
        wrapper,
        initialProps: {},
      },
    );

    // No permission passed -> ready=true, userId=42
    expect(result.current.ready).toBe(true);
    expect(result.current.userId).toBe(42);
    expect(result.current.isReadyNow()).toBe(true);

    // Flip me -> null while no permission is required (isolates me !== null clause)
    act(() => session.update({ me: null }));
    expect(result.current.ready).toBe(false);
    expect(result.current.userId).toBeNull();
    expect(result.current.isReadyNow()).toBe(false);
    act(() =>
      session.update({
        me: makeMe({
          id: 42,
          permissions: ['team.view', 'team.manage'],
          must_change_password: false,
        }),
      }),
    );
    expect(result.current.ready).toBe(true);
    expect(result.current.userId).toBe(42);
    expect(result.current.isReadyNow()).toBe(true);

    // Single permission present -> ready=true
    rerender({ permission: 'team.manage' });
    expect(result.current.ready).toBe(true);
    expect(result.current.userId).toBe(42);
    expect(result.current.isReadyNow()).toBe(true);

    // Flip status -> loading / anonymous
    act(() => session.update({ status: 'loading' }));
    expect(result.current.ready).toBe(false);
    act(() => session.update({ status: 'anonymous' }));
    expect(result.current.ready).toBe(false);
    act(() => session.update({ status: 'authenticated' }));
    expect(result.current.ready).toBe(true);

    // Flip must_change_password -> true
    act(() =>
      session.update({
        me: makeMe({ id: 42, permissions: ['team.manage'], must_change_password: true }),
      }),
    );
    expect(result.current.ready).toBe(false);
    act(() =>
      session.update({
        me: makeMe({ id: 42, permissions: ['team.manage'], must_change_password: false }),
      }),
    );
    expect(result.current.ready).toBe(true);

    // Flip isLoggingOut -> true
    act(() => session.update({ isLoggingOut: true }));
    expect(result.current.ready).toBe(false);
    act(() => session.update({ isLoggingOut: false }));
    expect(result.current.ready).toBe(true);

    // Flip isRevalidating -> true
    act(() => session.update({ isRevalidating: true }));
    expect(result.current.ready).toBe(false);
    act(() => session.update({ isRevalidating: false }));
    expect(result.current.ready).toBe(true);

    // extra=false -> ready=false
    rerender({ permission: 'team.manage', extra: false });
    expect(result.current.ready).toBe(false);
    rerender({ permission: 'team.manage', extra: true });
    expect(result.current.ready).toBe(true);

    // Array permission: only second permission present -> ready=true (OR semantics)
    act(() => session.update({ me: makeMe({ id: 42, permissions: ['team.manage'] }) }));
    rerender({ permission: ['team.view', 'team.manage'] });
    expect(result.current.ready).toBe(true);

    // Array permission: neither permission present -> ready=false
    act(() => session.update({ me: makeMe({ id: 42, permissions: ['audit.view'] }) }));
    expect(result.current.ready).toBe(false);

    // Single permission absent -> ready=false
    rerender({ permission: 'team.manage' });
    expect(result.current.ready).toBe(false);
  });
});
