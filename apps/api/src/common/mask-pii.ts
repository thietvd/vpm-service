import { ConsoleLogger, type LoggerService } from '@nestjs/common';
import { DrizzleQueryError } from 'drizzle-orm';

const EMAIL_RE = /[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/g;
const LANDLINE_RE =
  /(?<![\p{L}\p{N}+])\(0\d{1,3}\)[\s.-]?(?:\d[\s.-]?){5,8}\d(?![\p{L}\p{N}]|:\d)/gu;
const PHONE_RE =
  /(?<![\p{L}\p{N}+])(?:\+84(?:[\s.-]?\d){8,10}|\d(?:[\s.-]?\d){8,10})(?![\p{L}\p{N}]|:\d)/gu;
const PARAMS_LINE_RE = /\r?\nparams:[^\r\n]*/g;

export function maskPii(s: string): string {
  return s
    .replace(EMAIL_RE, '[email]')
    .replace(LANDLINE_RE, (match) => {
      const digits = match.replace(/\D/g, '').length;
      return digits >= 9 && digits <= 11 ? '[phone]' : match;
    })
    .replace(PHONE_RE, '[phone]');
}

interface QueryErrorLike extends Error {
  query?: unknown;
  params?: unknown;
  cause?: unknown;
}

function isQueryError(err: Error): err is QueryErrorLike {
  return err instanceof DrizzleQueryError || ('query' in err && 'params' in err);
}

function stripParamsLines(s: string): string {
  return s.replace(PARAMS_LINE_RE, '');
}

function extractStackFrames(stack: string | undefined): string {
  if (!stack) {
    return '';
  }
  const frames = stack
    .split(/\r?\n/)
    .filter((line) => /^\s+at\s/.test(line))
    .map((line) => maskPii(stripParamsLines(line)));
  return frames.length > 0 ? `\n${frames.join('\n')}` : '';
}

function sanitizeErrorForLog(err: Error): Error {
  if (isQueryError(err)) {
    const name = err.name && err.name !== 'Error' ? err.name : 'DrizzleQueryError';
    const sqlPart =
      typeof err.query === 'string' && err.query.length > 0
        ? `Failed query: ${maskPii(stripParamsLines(err.query))}`
        : 'Failed query';
    const cause = err.cause;
    const causeCode =
      cause && typeof cause === 'object' && 'code' in cause && typeof cause.code === 'string'
        ? cause.code
        : undefined;
    const causeMsg =
      cause instanceof Error
        ? maskPii(stripParamsLines(cause.message))
        : cause &&
            typeof cause === 'object' &&
            'message' in cause &&
            typeof cause.message === 'string'
          ? maskPii(stripParamsLines(cause.message))
          : undefined;
    const causeSummary = [causeCode, causeMsg].filter(Boolean).join(': ');
    const message = causeSummary.length > 0 ? `${sqlPart} [cause=${causeSummary}]` : sqlPart;

    const copy = new Error(message);
    copy.name = name;
    copy.stack = `${name}: ${message}${extractStackFrames(err.stack)}`;
    return copy;
  }

  const maskedMessage = maskPii(stripParamsLines(err.message));
  const copy = new Error(maskedMessage);
  copy.name = err.name;
  if (err.stack !== undefined) {
    copy.stack = `${copy.name}: ${maskedMessage}${extractStackFrames(err.stack)}`;
  }
  return copy;
}

export function sanitizeForLog(value: unknown, seen = new WeakSet<object>()): unknown {
  if (typeof value === 'string') {
    return maskPii(stripParamsLines(value));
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
  const hasQueryAndParams = 'query' in value && 'params' in value;
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(value)) {
    if (hasQueryAndParams && k === 'params') {
      continue;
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
