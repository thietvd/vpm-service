import {
  Injectable,
  StreamableFile,
  type CallHandler,
  type ExecutionContext,
  type NestInterceptor,
} from '@nestjs/common';
import { toVnIso } from '@vpm/shared';
import { map, type Observable } from 'rxjs';

export function serializeDates(value: unknown): unknown {
  if (value === null || value === undefined) {
    return value;
  }
  if (value instanceof Date) {
    return Number.isNaN(value.getTime()) ? null : toVnIso(value);
  }
  if (Buffer.isBuffer(value) || value instanceof Uint8Array || value instanceof StreamableFile) {
    return value;
  }
  if (Array.isArray(value)) {
    return value.map(serializeDates);
  }
  if (typeof value === 'object') {
    if (value instanceof RegExp || typeof (value as { pipe?: unknown }).pipe === 'function') {
      return value;
    }
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value)) {
      out[k] = serializeDates(v);
    }
    return out;
  }
  return value;
}

@Injectable()
export class SerializeInterceptor implements NestInterceptor {
  intercept(_context: ExecutionContext, next: CallHandler): Observable<unknown> {
    return next.handle().pipe(map((data) => serializeDates(data)));
  }
}
