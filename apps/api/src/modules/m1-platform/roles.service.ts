import { Inject, Injectable } from '@nestjs/common';
import {
  PERMISSIONS,
  toVnIso,
  type CreateRoleInput,
  type Permission,
  type RoleDto,
  type UpdateRoleInput,
} from '@vpm/shared';
import { asc, eq } from 'drizzle-orm';
import { ApiError } from '../../common/errors.js';
import type { AuditActor } from '../../common/request-context.js';
import type { Db } from '../../db/client.js';
import { DB } from '../../db/db.module.js';
import { getPgError } from '../../db/pg-utils.js';
import { auditDiff } from './core/audit-diff.js';
import { AuditService } from './core/audit.service.js';
import { canonicalizePermissions } from './core/permission.service.js';
import { rolePermissions, roles } from './schema.js';

interface RoleRow {
  id: number;
  code: string;
  name_vi: string;
  name_en: string;
  created_at: Date;
  updated_at: Date;
}

function toRoleDto(row: RoleRow, perms: Permission[]): RoleDto {
  return {
    id: row.id,
    code: row.code,
    name_vi: row.name_vi,
    name_en: row.name_en,
    permissions: row.code === 'ADMIN' ? [...PERMISSIONS] : perms,
    created_at: toVnIso(row.created_at),
    updated_at: toVnIso(row.updated_at),
  };
}

function arraysEqual(a: readonly string[], b: readonly string[]): boolean {
  if (a.length !== b.length) {
    return false;
  }
  for (let i = 0; i < a.length; i += 1) {
    if (a[i] !== b[i]) {
      return false;
    }
  }
  return true;
}

@Injectable()
export class RolesService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly auditService: AuditService,
  ) {}

  async list(): Promise<RoleDto[]> {
    const roleRows = await this.db.select().from(roles).orderBy(asc(roles.id));
    const permRows = await this.db
      .select({
        role_id: rolePermissions.role_id,
        permission: rolePermissions.permission,
      })
      .from(rolePermissions)
      .orderBy(asc(rolePermissions.role_id), asc(rolePermissions.permission));

    const permsByRole = new Map<number, string[]>();
    for (const row of permRows) {
      const list = permsByRole.get(row.role_id);
      if (list) {
        list.push(row.permission);
      } else {
        permsByRole.set(row.role_id, [row.permission]);
      }
    }

    return roleRows.map((role) =>
      toRoleDto(role, canonicalizePermissions(permsByRole.get(role.id) ?? [])),
    );
  }

  async create(input: CreateRoleInput, actor: AuditActor): Promise<RoleDto> {
    const code = input.code.normalize('NFC').trim();
    const nameVi = input.name_vi.normalize('NFC').trim();
    const nameEn = input.name_en.normalize('NFC').trim();
    const permissions = canonicalizePermissions(input.permissions);

    return this.db.transaction(async (tx) => {
      const now = new Date();
      let created: typeof roles.$inferSelect | undefined;
      try {
        [created] = await tx
          .insert(roles)
          .values({
            code,
            name_vi: nameVi,
            name_en: nameEn,
            created_at: now,
            created_by: actor.userId,
            updated_at: now,
            updated_by: actor.userId,
          })
          .returning();
      } catch (err: unknown) {
        const pgErr = getPgError(err);
        if (pgErr?.code === '23505') {
          throw new ApiError(409, 'CONFLICT', 'Role code already exists', { field: 'code' });
        }
        throw err;
      }

      if (!created) {
        throw new Error('Failed to insert role');
      }

      if (permissions.length > 0) {
        await tx.insert(rolePermissions).values(
          permissions.map((permission) => ({
            role_id: created.id,
            permission,
            created_at: now,
            created_by: actor.userId,
            updated_at: now,
            updated_by: actor.userId,
          })),
        );
      }

      const diff = auditDiff('role', created.id, null, {
        ...created,
        permissions,
      });
      await this.auditService.write(tx, actor, diff);

      return toRoleDto(created, permissions);
    });
  }

  async update(id: number, input: UpdateRoleInput, actor: AuditActor): Promise<RoleDto> {
    const nameVi = input.name_vi.normalize('NFC').trim();
    const nameEn = input.name_en.normalize('NFC').trim();
    const nextPermissions = canonicalizePermissions(input.permissions);

    return this.db.transaction(async (tx) => {
      const [existing] = await tx.select().from(roles).where(eq(roles.id, id)).for('update');
      if (!existing) {
        throw new ApiError(404, 'NOT_FOUND', 'Role not found');
      }

      if (existing.code === 'ADMIN') {
        throw new ApiError(422, 'ROLE_PROTECTED', 'Protected role ADMIN cannot be modified');
      }

      const existingPermRows = await tx
        .select({ permission: rolePermissions.permission })
        .from(rolePermissions)
        .where(eq(rolePermissions.role_id, id));
      const beforePermissions = canonicalizePermissions(existingPermRows.map((r) => r.permission));

      const unchanged =
        existing.name_vi === nameVi &&
        existing.name_en === nameEn &&
        arraysEqual(beforePermissions, nextPermissions);

      if (unchanged) {
        return toRoleDto(existing, beforePermissions);
      }

      const now = new Date();
      const [updated] = await tx
        .update(roles)
        .set({
          name_vi: nameVi,
          name_en: nameEn,
          updated_at: now,
          updated_by: actor.userId,
        })
        .where(eq(roles.id, id))
        .returning();

      if (!updated) {
        throw new Error('Failed to update role');
      }

      if (!arraysEqual(beforePermissions, nextPermissions)) {
        await tx.delete(rolePermissions).where(eq(rolePermissions.role_id, id));
        if (nextPermissions.length > 0) {
          await tx.insert(rolePermissions).values(
            nextPermissions.map((permission) => ({
              role_id: id,
              permission,
              created_at: now,
              created_by: actor.userId,
              updated_at: now,
              updated_by: actor.userId,
            })),
          );
        }
      }

      const diff = auditDiff(
        'role',
        id,
        { ...existing, permissions: beforePermissions },
        { ...updated, permissions: nextPermissions },
      );
      await this.auditService.write(tx, actor, diff);

      return toRoleDto(updated, nextPermissions);
    });
  }
}
