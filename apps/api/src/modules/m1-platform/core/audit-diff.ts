import { toVnIso } from '@vpm/shared';

export interface AuditRow {
  entity: string;
  entity_id: string;
  field: string | null;
  old_value: string | null;
  new_value: string | null;
}

const IGNORED_FIELDS = new Set(['id', 'created_at', 'created_by', 'updated_at', 'updated_by']);

function serializeRaw(value: unknown): string | null {
  if (value === null || value === undefined) {
    return null;
  }
  if (value instanceof Date) {
    return toVnIso(value);
  }
  if (typeof value === 'object') {
    return JSON.stringify(value);
  }
  if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') {
    return String(value);
  }
  if (typeof value === 'bigint') {
    return value.toString();
  }
  return JSON.stringify(value);
}

function maskIfSecret(raw: string | null, isSecret: boolean): string | null {
  if (raw === null) {
    return null;
  }
  return isSecret ? '***' : raw;
}

export function auditDiff(
  entity: string,
  entityId: string | number,
  before: Record<string, unknown> | null,
  after: Record<string, unknown> | null,
  opts?: { secretFields?: string[] },
): AuditRow[] {
  const idStr = String(entityId);
  const secrets = new Set(opts?.secretFields ?? []);
  const rows: AuditRow[] = [];

  if (before === null && after === null) {
    return rows;
  }

  if (before === null && after !== null) {
    for (const [key, val] of Object.entries(after)) {
      if (IGNORED_FIELDS.has(key)) {
        continue;
      }
      const raw = serializeRaw(val);
      if (raw === null) {
        continue;
      }
      rows.push({
        entity,
        entity_id: idStr,
        field: key,
        old_value: null,
        new_value: maskIfSecret(raw, secrets.has(key)),
      });
    }
    return rows;
  }

  if (before !== null && after === null) {
    for (const [key, val] of Object.entries(before)) {
      if (IGNORED_FIELDS.has(key)) {
        continue;
      }
      const raw = serializeRaw(val);
      if (raw === null) {
        continue;
      }
      rows.push({
        entity,
        entity_id: idStr,
        field: key,
        old_value: maskIfSecret(raw, secrets.has(key)),
        new_value: null,
      });
    }
    return rows;
  }

  const beforeObj = before as Record<string, unknown>;
  const afterObj = after as Record<string, unknown>;
  const keys = new Set([...Object.keys(beforeObj), ...Object.keys(afterObj)]);
  for (const key of keys) {
    if (IGNORED_FIELDS.has(key)) {
      continue;
    }
    const rawOld = serializeRaw(beforeObj[key]);
    const rawNew = serializeRaw(afterObj[key]);
    if (rawOld === rawNew) {
      continue;
    }
    const isSecret = secrets.has(key);
    rows.push({
      entity,
      entity_id: idStr,
      field: key,
      old_value: maskIfSecret(rawOld, isSecret),
      new_value: maskIfSecret(rawNew, isSecret),
    });
  }
  return rows;
}
