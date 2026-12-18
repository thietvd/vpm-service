import { ConsoleLogger, type LoggerService } from '@nestjs/common';
import { DrizzleQueryError } from 'drizzle-orm';

// Broad email matcher for logs. Keep '/' outside clusters so adjacent phones stay separate.
const EMAIL_CLUSTER_RE = /[\p{L}\p{M}\p{N}!#$%&*+=?^_`{|}~.'@-]+/gu;
// Match whole labels ending in a punycode or alphanumeric TLD with at least one letter.
const EMAIL_DOMAIN_RE =
  /^[\p{L}\p{M}\p{N}-]+(?:\.[\p{L}\p{M}\p{N}-]+)*\.(?:[xX][nN]--[a-zA-Z0-9-]{2,}|\p{N}+\p{L}[\p{L}\p{M}\p{N}]*|\p{L}[\p{L}\p{M}\p{N}]+)(?![\p{L}\p{M}\p{N}-])/u;

const LANDLINE_RE =
  /(?<![\p{L}\p{N}+])\(0\d{1,3}\)[\s.-]?(?:\d[\s.-]?){5,8}\d(?![\p{L}\p{N}]|:\d)/gu;
const PHONE_RE =
  /(?<![\p{L}\p{N}+])(?:\+84(?:[\s.-]?\d){8,10}|\d(?:[\s.-]?\d){8,10})(?![\p{L}\p{N}]|:\d)/gu;
const PARAMS_BLOCK_MARKER_RE = /\r?\nparams:/;
const PG_SQLSTATE_RE = /^[0-9A-Z]{5}$/;
const MAX_MASK_INPUT_LENGTH = 2000;
const TRUNCATED_TAIL_DROP = 300;
const TRUNCATED_SUFFIX = '…[truncated]';

const SAFE_PG_CAUSE_FIELDS = [
  'code',
  'severity',
  'constraint',
  'table',
  'column',
  'schema',
] as const;

function maskEmailCluster(cluster: string): string {
  if (!cluster.includes('@')) {
    return cluster;
  }

  // Linear time: each part between @ signs is scanned a bounded number of times.
  const parts = cluster.split('@');
  let local = parts.shift() ?? '';
  let output = '';
  for (const [i, part] of parts.entries()) {
    const first = local.search(/[^.']/u);
    const next = parts[i + 1];
    const adjacent = next !== undefined && EMAIL_DOMAIN_RE.test(next);
    let domain = EMAIL_DOMAIN_RE.exec(part)?.[0];
    if (adjacent && domain === part) {
      // Reserve the last label for the next address if the shorter domain is valid.
      domain = EMAIL_DOMAIN_RE.exec(part.slice(0, part.lastIndexOf('.')))?.[0] ?? domain;
    }
    // Without a following address, don't stop at a non-final label (b.3com.123).
    if (
      first < 0 ||
      local.endsWith("'") ||
      !domain ||
      (!adjacent && /^\.[\p{L}\p{M}\p{N}-]/u.test(part.slice(domain.length)))
    ) {
      output += local + '@';
      local = part;
      continue;
    }
    output += local.slice(0, first) + '[email]';
    local = part.slice(domain.length);
  }
  return output + local;
}

export function maskPii(s: string): string {
  const truncated = s.length > MAX_MASK_INPUT_LENGTH;
  const input = truncated ? s.slice(0, MAX_MASK_INPUT_LENGTH) : s;
  const masked = input
    .replace(EMAIL_CLUSTER_RE, maskEmailCluster)
    .replace(LANDLINE_RE, (match) => {
      const digits = match.replace(/\D/g, '').length;
      return digits >= 9 && digits <= 11 ? '[phone]' : match;
    })
    .replace(PHONE_RE, '[phone]');
  if (!truncated) {
    return masked;
  }
  const safeEnd = Math.max(0, masked.length - TRUNCATED_TAIL_DROP);
  return `${masked.slice(0, safeEnd)}${TRUNCATED_SUFFIX}`;
}

interface QueryErrorLike extends Error {
  query?: unknown;
  params?: unknown;
  cause?: unknown;
}

function isQueryError(err: Error): err is QueryErrorLike {
  return err instanceof DrizzleQueryError || ('query' in err && 'params' in err);
}

function isPgDatabaseError(value: unknown): boolean {
  if (!value || typeof value !== 'object') {
    return false;
  }
  const record = value as Record<string, unknown>;
  return (
    typeof record['code'] === 'string' &&
    PG_SQLSTATE_RE.test(record['code']) &&
    typeof record['severity'] === 'string'
  );
}

function stripParamsBlock(s: string): string {
  const idx = s.search(PARAMS_BLOCK_MARKER_RE);
  return idx === -1 ? s : s.slice(0, idx);
}

function extractStackFrames(err: Error): string {
  if (!err.stack) {
    return '';
  }
  let rest = err.stack;
  if (err.message.length > 0) {
    const msgIdx = rest.indexOf(err.message);
    if (msgIdx !== -1) {
      rest = rest.slice(msgIdx + err.message.length);
    }
  }
  const frames = rest
    .split(/\r?\n/)
    .filter((line) => /^\s+at\s/.test(line))
    .map((line) => maskPii(line));
  return frames.length > 0 ? `\n${frames.join('\n')}` : '';
}

function extractSafePgCauseMetadata(cause: unknown): string {
  if (!cause || typeof cause !== 'object') {
    return '';
  }
  const record = cause as Record<string, unknown>;
  const parts: string[] = [];
  for (const field of SAFE_PG_CAUSE_FIELDS) {
    const val = record[field];
    if (typeof val === 'string' && val.length > 0) {
      parts.push(`${field}=${val}`);
    }
  }
  return parts.join(' ');
}

function sanitizeErrorForLog(err: Error): Error {
  if (isQueryError(err)) {
    const name = err.name && err.name !== 'Error' ? err.name : 'DrizzleQueryError';
    const sqlPart =
      typeof err.query === 'string' && err.query.length > 0
        ? `Failed query: ${maskPii(stripParamsBlock(err.query))}`
        : 'Failed query';
    const causeMeta = extractSafePgCauseMetadata(err.cause);
    const message = causeMeta.length > 0 ? `${sqlPart} [${causeMeta}]` : sqlPart;

    const copy = new Error(message);
    copy.name = name;
    copy.stack = `${name}: ${message}${extractStackFrames(err)}`;
    return copy;
  }

  if (isPgDatabaseError(err)) {
    const name = err.name || 'DatabaseError';
    const meta = extractSafePgCauseMetadata(err);
    const message = `[${meta}]`;
    const copy = new Error(message);
    copy.name = name;
    copy.stack = `${name}: ${message}${extractStackFrames(err)}`;
    return copy;
  }

  const maskedMessage = maskPii(stripParamsBlock(err.message));
  const copy = new Error(maskedMessage);
  copy.name = err.name;
  if (err.stack !== undefined) {
    copy.stack = `${copy.name}: ${maskedMessage}${extractStackFrames(err)}`;
  }
  return copy;
}

export function sanitizeForLog(value: unknown, seen = new WeakSet<object>()): unknown {
  if (typeof value === 'string') {
    return maskPii(stripParamsBlock(value));
  }
  if (value instanceof Error) {
    return sanitizeErrorForLog(value);
  }
  if (value === null || typeof value !== 'object') {
    return value;
  }
  if (seen.has(value)) {
    return '[Circular]';
  }
  seen.add(value);
  if (Array.isArray(value)) {
    return value.map((item) => sanitizeForLog(item, seen));
  }
  if (isPgDatabaseError(value)) {
    const record = value as Record<string, unknown>;
    const name =
      typeof record['name'] === 'string' && record['name'].length > 0
        ? record['name']
        : 'DatabaseError';
    const meta = extractSafePgCauseMetadata(value);
    return `${name} [${meta}]`;
  }
  const hasQueryAndParams = 'query' in value && 'params' in value;
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(value)) {
    if (hasQueryAndParams) {
      if (k === 'params') {
        continue;
      }
      if (k === 'cause') {
        const causeMeta = extractSafePgCauseMetadata(v);
        if (causeMeta.length > 0) {
          out[k] = causeMeta;
        }
        continue;
      }
      if (k === 'query' && typeof v === 'string') {
        out[k] = maskPii(stripParamsBlock(v));
        continue;
      }
    }
    out[k] = sanitizeForLog(v, seen);
  }
  return out;
}

function formatForCustomWrite(message: unknown, optionalParams: unknown[]): string {
  const parts = [message, ...optionalParams].map((part) => {
    if (typeof part === 'string') {
      return part;
    }
    if (part instanceof Error) {
      return part.stack ?? `${part.name}: ${part.message}`;
    }
    try {
      return JSON.stringify(part);
    } catch {
      return String(part);
    }
  });
  return parts.join(' ');
}

export interface AppLoggerOptions {
  write?: (line: string) => void;
}

export class AppLogger extends ConsoleLogger implements LoggerService {
  private readonly customWrite?: (line: string) => void;

  constructor(context = 'VPM', options?: AppLoggerOptions) {
    super(context);
    this.customWrite = options?.write;
  }

  private emit(
    level: 'log' | 'error' | 'warn' | 'debug' | 'verbose' | 'fatal',
    message: unknown,
    optionalParams: unknown[],
  ): void {
    const safeMessage = sanitizeForLog(message);
    const safeParams = optionalParams.map((param) => sanitizeForLog(param));
    if (this.customWrite) {
      this.customWrite(formatForCustomWrite(safeMessage, safeParams));
      return;
    }
    switch (level) {
      case 'log':
        super.log(safeMessage, ...safeParams);
        break;
      case 'error':
        super.error(safeMessage, ...safeParams);
        break;
      case 'warn':
        super.warn(safeMessage, ...safeParams);
        break;
      case 'debug':
        super.debug(safeMessage, ...safeParams);
        break;
      case 'verbose':
        super.verbose(safeMessage, ...safeParams);
        break;
      case 'fatal':
        super.fatal(safeMessage, ...safeParams);
        break;
    }
  }

  override log(message: unknown, ...optionalParams: unknown[]): void {
    this.emit('log', message, optionalParams);
  }

  override error(message: unknown, ...optionalParams: unknown[]): void {
    this.emit('error', message, optionalParams);
  }

  override warn(message: unknown, ...optionalParams: unknown[]): void {
    this.emit('warn', message, optionalParams);
  }

  override debug(message: unknown, ...optionalParams: unknown[]): void {
    this.emit('debug', message, optionalParams);
  }

  override verbose(message: unknown, ...optionalParams: unknown[]): void {
    this.emit('verbose', message, optionalParams);
  }

  override fatal(message: unknown, ...optionalParams: unknown[]): void {
    this.emit('fatal', message, optionalParams);
  }
}
