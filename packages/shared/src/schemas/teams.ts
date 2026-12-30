import { z } from 'zod';
import { baseVersionSchema } from './base-version.js';

const PG_INT_MAX = 2_147_483_647;

const pgIntIdSchema = z.number().int().min(1).max(PG_INT_MAX);

const optionalStationIdQuery = z.preprocess(
  (val) => (val === '' || val === undefined ? undefined : val),
  z.coerce.number().int().min(1).max(PG_INT_MAX).optional(),
);

export const listTeamsQuerySchema = z.object({
  station_id: optionalStationIdQuery,
});

export type ListTeamsQuery = z.infer<typeof listTeamsQuerySchema>;

export const teamCandidatesQuerySchema = z.object({
  station_id: z.coerce.number().int().min(1).max(PG_INT_MAX),
});

export type TeamCandidatesQuery = z.infer<typeof teamCandidatesQuerySchema>;

export const createTeamSchema = z.strictObject({
  station_id: pgIntIdSchema,
  name: z.string().trim().min(1).max(200),
  lead_user_id: pgIntIdSchema,
  active: z.boolean().optional().default(true),
});

export type CreateTeamInput = z.infer<typeof createTeamSchema>;

export const updateTeamSchema = z.strictObject({
  name: z.string().trim().min(1).max(200),
  lead_user_id: pgIntIdSchema,
  active: z.boolean(),
  member_ids: z.array(pgIntIdSchema).max(500),
  base_version: baseVersionSchema,
});

export type UpdateTeamInput = z.infer<typeof updateTeamSchema>;

export interface TeamMemberDto {
  id: number;
  full_name: string;
}

export interface TeamDto {
  id: number;
  station_id: number;
  name: string;
  lead_user_id: number;
  /** Trưởng nhóm có thể không nằm trong `members`, nên tên được trả riêng. */
  lead_full_name: string;
  active: boolean;
  members: TeamMemberDto[];
  version: number;
  created_at: string;
  updated_at: string;
}

export interface TeamCandidateDto {
  id: number;
  username: string;
  full_name: string;
  roles: string[];
  team_id: number | null;
}
