import { z } from 'zod';
import { normalizeText } from '../text.js';

/** Parts of the schemas of M5. Not exported from the package, like `base-version.ts`. */

/**
 * PostgreSQL has no year 0. `0001-01-01T00:00+07:00` is still in the year 0 of UTC, so a range starts
 * one day later at the earliest. The end of that day is in the year 1, so a range may end on it.
 */
export const vnFirstDate = z.iso
  .date()
  .refine((val) => val >= '0001-01-02', 'Date is out of range');
export const vnLastDate = z.iso.date().refine((val) => val >= '0001-01-01', 'Date is out of range');

/** An empty query parameter counts as missing, like in the other lists. Not for `q` and `handled`. */
export const optionalQuery = <T extends z.ZodType>(schema: T) =>
  z.preprocess((val) => (val === '' ? undefined : val), schema.optional());

export const requiredNormalizedText = (maxLen: number) =>
  z
    .string()
    .transform((val) => normalizeText(val) ?? '')
    .pipe(z.string().min(1).max(maxLen));
