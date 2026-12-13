import { Injectable, type PipeTransform } from '@nestjs/common';
import type { ZodType } from 'zod';
import { sanitizeErrorDetails } from './error.filter.js';
import { ApiError } from './errors.js';

@Injectable()
export class ZodValidationPipe<TOutput = unknown> implements PipeTransform<unknown, TOutput> {
  constructor(private readonly schema: ZodType<TOutput>) {}

  transform(value: unknown): TOutput {
    const result = this.schema.safeParse(value);
    if (!result.success) {
      throw new ApiError(
        400,
        'VALIDATION_FAILED',
        'Validation failed',
        sanitizeErrorDetails({ issues: result.error.issues }),
      );
    }
    return result.data;
  }
}
