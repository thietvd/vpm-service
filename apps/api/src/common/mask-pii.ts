import { ConsoleLogger, type LoggerService } from '@nestjs/common';

const EMAIL_RE = /[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/g;
const PHONE_RE =
  /(?<![\p{L}\p{N}+])(?:\+84(?:[\s.-]?\d){8,10}|\d(?:[\s.-]?\d){8,10})(?![\p{L}\p{N}]|:\d)/gu;

export function maskPii(s: string): string {
  return s.replace(EMAIL_RE, '[email]').replace(PHONE_RE, '[phone]');
}

function sanitizeValue(value: unknown, seen = new WeakSet<object>()): unknown {
  if (typeof value === 'string') {
    return maskPii(value);
  }
  if (value instanceof Error) {
    const maskedMessage = maskPii(value.message);
    const maskedStack = value.stack ? maskPii(value.stack) : undefined;
    const copy = new Error(maskedMessage);
    copy.name = value.name;
    if (maskedStack !== undefined) {
      copy.stack = maskedStack;
    }
    return copy;
  }
  if (value === null || typeof value !== 'object') {
    return value;
  }
  if (seen.has(value)) {
    return '[Circular]';
  }
  seen.add(value);
  if (Array.isArray(value)) {
    return value.map((item) => sanitizeValue(item, seen));
  }
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(value)) {
    out[k] = sanitizeValue(v, seen);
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
    const safeMessage = sanitizeValue(message);
    const safeParams = optionalParams.map((param) => sanitizeValue(param));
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
