import { z } from 'zod';

const PG_INT_MAX = 2_147_483_647;

/** `version` of the record the client loaded before editing (spec 6.2, #153). */
export const baseVersionSchema: z.ZodNumber = z.number().int().min(1).max(PG_INT_MAX);
