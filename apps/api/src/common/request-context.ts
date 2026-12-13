export type AuditSource = 'WEB' | 'APP' | 'SYSTEM' | 'EMAIL';

export interface AuditActor {
  userId: number | null;
  source: AuditSource;
}

export interface RequestWithActor {
  headers: Record<string, string | string[] | undefined>;
  user?: { id: number };
}

export function actorFrom(req: RequestWithActor): AuditActor {
  const rawHeader = req.headers['x-vpm-client'];
  const clientHeader = Array.isArray(rawHeader) ? rawHeader[0] : rawHeader;
  const source: AuditSource =
    typeof clientHeader === 'string' && clientHeader.trim().toLowerCase() === 'app' ? 'APP' : 'WEB';
  return {
    userId: req.user?.id ?? null,
    source,
  };
}
