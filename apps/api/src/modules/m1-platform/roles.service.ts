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
import { assertBaseVersion } from '../../common/record-version.js';
import type { WriteCaller } from '../../common/request-context.js';
import type { Db } from '../../db/client.js';
import { DB } from '../../db/db.module.js';
import { getPgError } from '../../db/pg-utils.js';
import { auditDiff } from './core/audit-diff.js';
import { AuditService } from './core/audit.service.js';
import { CallerVerificationService } from './core/caller-verification.service.js';
import { canonicalizePermissions } from './core/permission.service.js';
import { rolePermissions, roles } from './schema.js';

interface RoleRow {
  id: number;
  code: string;
  name_vi: string;
  name_en: string;
  version: number;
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
    version: row.version,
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
    private readonly callerVerification: CallerVerificationService,
  ) {}

  async list(): Promise<RoleDto[]> {
    // One snapshot for both reads: never return an old version together with new permissions.
    const { roleRows, permRows } = await this.db.transaction(
      async (tx) => ({
        roleRows: await tx.select().from(roles).orderBy(asc(roles.id)),
        permRows: await tx
          .select({
            role_id: rolePermissions.role_id,
            permission: rolePermissions.permission,
          })
          .from(rolePermissions)
          .orderBy(asc(rolePermissions.role_id), asc(rolePermissions.permission)),
      }),
      { isolationLevel: 'repeatable read', accessMode: 'read only' },
    );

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

  async create(input: CreateRoleInput, caller: WriteCaller): Promise<RoleDto> {
    const code = input.code.normalize('NFC').trim();
    const nameVi = input.name_vi.normalize('NFC').trim();
    const nameEn = input.name_en.normalize('NFC').trim();
    const permissions = canonicalizePermissions(input.permissions);

    return this.callerVerification.runAdminTx(this.db, async (tx) => {
      const { callerIsAdmin, callerPermissions } = await this.callerVerification.verifyInTx(
        tx,
        caller,
        ['role.manage'],
      );

      // A3: Non-ADMIN callers cannot grant any permission they do not themselves hold.
      if (!callerIsAdmin) {
        const callerPermSet = new Set<Permission>(callerPermissions);
        for (const perm of permissions) {
          if (!callerPermSet.has(perm)) {
            throw new ApiError(
              403,
              'FORBIDDEN',
              'Cannot grant a permission that the caller does not hold',
            );
          }
        }
      }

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
            created_by: caller.userId,
            updated_at: now,
            updated_by: caller.userId,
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
            created_by: caller.userId,
            updated_at: now,
            updated_by: caller.userId,
          })),
        );
      }

      const diff = auditDiff('role', created.id, null, {
        ...created,
        permissions,
      });
      await this.auditService.write(tx, caller.actor, diff);

      return toRoleDto(created, permissions);
    });
  }

  async update(id: number, input: UpdateRoleInput, caller: WriteCaller): Promise<RoleDto> {
    const nameVi = input.name_vi.normalize('NFC').trim();
    const nameEn = input.name_en.normalize('NFC').trim();
    const nextPermissions = canonicalizePermissions(input.permissions);

    return this.callerVerification.runAdminTx(this.db, async (tx) => {
      const { callerIsAdmin, callerRoles, callerPermissions } =
        await this.callerVerification.verifyInTx(tx, caller, ['role.manage']);

      const [existing] = await tx.select().from(roles).where(eq(roles.id, id)).limit(1);
      if (!existing) {
        throw new ApiError(404, 'NOT_FOUND', 'Role not found');
      }
      assertBaseVersion('Role', input.base_version, existing.version);

      if (existing.code === 'ADMIN') {
        throw new ApiError(422, 'ROLE_PROTECTED', 'Protected role ADMIN cannot be modified');
      }

      const existingPermRows = await tx
        .select({ permission: rolePermissions.permission })
        .from(rolePermissions)
        .where(eq(rolePermissions.role_id, id));
      const beforePermissions = canonicalizePermissions(existingPermRows.map((r) => r.permission));

      // A3: Non-ADMIN callers cannot edit a role they currently hold, nor add permissions they lack.
      if (!callerIsAdmin) {
        if (callerRoles.includes(existing.code)) {
          throw new ApiError(403, 'FORBIDDEN', 'Cannot modify a role assigned to yourself');
        }
        const beforePermSet = new Set<Permission>(beforePermissions);
        const callerPermSet = new Set<Permission>(callerPermissions);
        for (const perm of nextPermissions) {
          if (!beforePermSet.has(perm) && !callerPermSet.has(perm)) {
            throw new ApiError(
              403,
              'FORBIDDEN',
              'Cannot add a permission that the caller does not hold',
            );
          }
        }
      }

      // Lock CUSTOMER_SIGNER permissions after 403 caller authorization checks; name updates allowed.
      if (existing.code === 'CUSTOMER_SIGNER' && nextPermissions.length > 0) {
        throw new ApiError(
          422,
          'ROLE_PROTECTED',
          'Permissions of protected role CUSTOMER_SIGNER cannot be modified',
        );
      }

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
          version: existing.version + 1,
          updated_at: now,
          updated_by: caller.userId,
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
              created_by: caller.userId,
              updated_at: now,
              updated_by: caller.userId,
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
      await this.auditService.write(tx, caller.actor, diff);

      return toRoleDto(updated, nextPermissions);
    });
  }
}
