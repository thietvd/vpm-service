import { ApiError } from './errors.js';

export type ClientType = 'WEB' | 'APP';

export type AuditSource = ClientType | 'SYSTEM' | 'EMAIL';

export interface AuditActor {
  userId: number | null;
  source: AuditSource;
}

export interface WriteCaller {
  userId: number;
  sessionId: string;
  actor: AuditActor;
}

export interface AuthenticatedUser {
  id: number;
  sessionId: string;
}

export interface AuthSessionContext {
  sessionId: string;
  userId: number;
  csrfToken: string;
  mustChangePassword: boolean;
  clientType: ClientType;
}

export interface RequestWithActor {
  headers: Record<string, string | string[] | undefined>;
  user?: { id: number; sessionId?: string };
  authSession?: AuthSessionContext;
}

export function loginClientType(req: RequestWithActor): ClientType {
  const rawHeader = req.headers['x-vpm-client'];
  const clientHeader = Array.isArray(rawHeader) ? rawHeader[0] : rawHeader;
  return typeof clientHeader === 'string' && clientHeader.trim().toLowerCase() === 'app'
    ? 'APP'
    : 'WEB';
}

export function actorFrom(req: RequestWithActor): AuditActor {
  if (!req.user || !req.authSession) {
    throw new ApiError(401, 'UNAUTHENTICATED', 'Authentication required');
  }
  return {
    userId: req.user.id,
    source: req.authSession.clientType,
  };
}

export function callerFrom(req: RequestWithActor): WriteCaller {
  if (
    !req.user ||
    typeof req.user.sessionId !== 'string' ||
    req.user.sessionId.length === 0 ||
    !req.authSession
  ) {
    throw new ApiError(401, 'UNAUTHENTICATED', 'Authentication required');
  }
  return {
    userId: req.user.id,
    sessionId: req.user.sessionId,
    actor: actorFrom(req),
  };
}
