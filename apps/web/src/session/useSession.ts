import { useContext } from 'react';
import { SessionContext, type SessionContextValue } from './SessionProvider';

export function useSession(): SessionContextValue {
  const ctx = useContext(SessionContext);
  if (!ctx) {
    throw new Error('SESSION_PROVIDER_MISSING');
  }
  return ctx;
}
