import { MantineProvider } from '@mantine/core';
import { QueryClientProvider, type QueryClient } from '@tanstack/react-query';
import type { MeDto, Permission } from '@vpm/shared';
import { createElement, useSyncExternalStore, type ReactElement, type ReactNode } from 'react';
import { queryClient as sharedQueryClient } from '../../src/queries/query-client';
import { extractRoleCodes } from '../../src/session/landing';
import {
  SessionContext,
  SessionProvider,
  type RefreshSessionOptions,
  type SessionContextValue,
  type SessionStatus,
} from '../../src/session/SessionProvider';
import { vpmTheme } from '../../src/theme/theme';

export function makeMe(overrides: Partial<MeDto> = {}): MeDto {
  return {
    id: 1,
    username: 'admin.test',
    full_name: 'Quản trị thử nghiệm',
    email: 'admin.test@example.com',
    phone: null,
    locale: 'vi',
    must_change_password: false,
    roles: ['ADMIN'],
    permissions: ['station.manage', 'settings.manage', 'catalog.manage'],
    stations: { all: true, ids: [] },
    team_id: null,
    csrf_token: 'csrf-test-1',
    ...overrides,
  };
}

export interface FakeSessionOptions {
  me?: MeDto | null;
  status?: SessionStatus;
  isLoggingOut?: boolean;
  isRevalidating?: boolean;
  scopeSeq?: number;
  scopeGeneration?: number;
  refreshSession?: (opts?: RefreshSessionOptions) => Promise<MeDto | null>;
}

export interface FakeSessionController {
  getScopeGeneration: () => number;
  setScopeGeneration: (next: number) => void;
  bumpScopeGeneration: () => number;
  setLiveState: (patch: Partial<Omit<FakeSessionOptions, 'scopeGeneration'>>) => void;
  update: (patch: Partial<Omit<FakeSessionOptions, 'scopeGeneration'>>) => void;
  getValue: () => SessionContextValue;
  createWrapper: (
    queryClient?: QueryClient,
  ) => ({ children }: { children: ReactNode }) => ReactElement;
}

/**
 * Creates a fake SessionContext controller for core unit tests.
 * `setScopeGeneration` / `bumpScopeGeneration` update the live generation getter immediately
 * without forcing a React re-render, matching real scope changes observed mid-flight.
 */
export function createFakeSession(initial: FakeSessionOptions = {}): FakeSessionController {
  let scopeGeneration = initial.scopeGeneration ?? 0;
  let state: {
    me: MeDto | null;
    status: SessionStatus;
    isLoggingOut: boolean;
    isRevalidating: boolean;
    scopeSeq: number;
    refreshSession: (opts?: RefreshSessionOptions) => Promise<MeDto | null>;
  } = {
    me: initial.me === undefined ? makeMe() : initial.me,
    status: initial.status ?? 'authenticated',
    isLoggingOut: initial.isLoggingOut ?? false,
    isRevalidating: initial.isRevalidating ?? false,
    scopeSeq: initial.scopeSeq ?? 0,
    refreshSession: initial.refreshSession ?? (() => Promise.resolve(state.me)),
  };

  const listeners = new Set<() => void>();
  const getScopeGeneration = () => scopeGeneration;
  const getLiveSession = () => ({
    connected: true,
    status: state.status,
    me: state.me,
    isLoggingOut: state.isLoggingOut,
    isRevalidating: state.isRevalidating,
  });

  function buildValue(): SessionContextValue {
    const currentMe = state.me;
    return {
      me: currentMe,
      status: state.status,
      roles: currentMe ? extractRoleCodes(currentMe.roles) : [],
      endReason: null,
      endSeq: 0,
      scopeSeq: state.scopeSeq,
      isLoggingOut: state.isLoggingOut,
      isRevalidating: state.isRevalidating,
      logoutErrorCode: null,
      signInSeq: 0,
      clearLogoutError: () => {},
      getScopeGeneration,
      getLiveSession,
      can: (permission: Permission) => currentMe?.permissions.includes(permission) ?? false,
      signIn: () => Promise.resolve(),
      signOut: () => Promise.resolve(),
      replaceSession: () => {},
      refreshSession: (opts?: RefreshSessionOptions) => state.refreshSession(opts),
      updateProfile: () => Promise.resolve(null),
      changeUserPassword: () => Promise.resolve({ status: 'stale' }),
    };
  }

  let snapshot = buildValue();

  function emit(): void {
    snapshot = buildValue();
    for (const listener of listeners) {
      listener();
    }
  }

  function subscribe(listener: () => void): () => void {
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  }

  return {
    getScopeGeneration,
    setScopeGeneration(next: number) {
      scopeGeneration = next;
    },
    bumpScopeGeneration() {
      scopeGeneration += 1;
      return scopeGeneration;
    },
    setLiveState(patch) {
      state = {
        ...state,
        ...patch,
      };
    },
    update(patch) {
      state = {
        ...state,
        ...patch,
      };
      emit();
    },
    getValue() {
      return snapshot;
    },
    createWrapper(queryClient?: QueryClient) {
      return function FakeSessionWrapper({ children }: { children: ReactNode }): ReactElement {
        const value = useSyncExternalStore(
          subscribe,
          () => snapshot,
          () => snapshot,
        );
        const sessionTree = createElement(SessionContext.Provider, { value }, children);
        if (!queryClient) {
          return sessionTree;
        }
        return createElement(QueryClientProvider, { client: queryClient }, sessionTree);
      };
    },
  };
}

/**
 * Real SessionProvider wrapper using the shared QueryClient cleared by SessionProvider.clearScope.
 * Intended for integration tests such as KC-14.
 */
export function createRealSessionWrapper(): ({
  children,
}: {
  children: ReactNode;
}) => ReactElement {
  return function RealSessionWrapper({ children }: { children: ReactNode }): ReactElement {
    return createElement(
      MantineProvider,
      { theme: vpmTheme },
      createElement(
        QueryClientProvider,
        { client: sharedQueryClient },
        createElement(SessionProvider, null, children),
      ),
    );
  };
}
