import { z } from 'zod';
import { PERMISSIONS, type Permission } from '../permissions.js';

export const ROLE_CODE_RE = /^[A-Z][A-Z0-9_]{1,31}$/;

export const M1_ROLE_ERROR_CODES = ['ROLE_PROTECTED', 'ROLE_NOT_FOUND'] as const;
export type M1RoleErrorCode = (typeof M1_ROLE_ERROR_CODES)[number];

export const permissionSchema = z.enum(PERMISSIONS);

export const roleCodeSchema = z
  .string()
  .regex(ROLE_CODE_RE, 'code must match ^[A-Z][A-Z0-9_]{1,31}$');

export const createRoleSchema = z.strictObject({
  code: roleCodeSchema,
  name_vi: z.string().trim().min(1).max(200),
  name_en: z.string().trim().min(1).max(200),
  permissions: z.array(permissionSchema).max(PERMISSIONS.length),
});

export type CreateRoleInput = z.infer<typeof createRoleSchema>;

export const updateRoleSchema = z.strictObject({
  name_vi: z.string().trim().min(1).max(200),
  name_en: z.string().trim().min(1).max(200),
  permissions: z.array(permissionSchema).max(PERMISSIONS.length),
});

export type UpdateRoleInput = z.infer<typeof updateRoleSchema>;

export interface RoleDto {
  id: number;
  code: string;
  name_vi: string;
  name_en: string;
  permissions: Permission[];
  created_at: string;
  updated_at: string;
}
