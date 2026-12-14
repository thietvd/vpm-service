import { Inject, Injectable } from '@nestjs/common';
import { PERMISSIONS, type Permission } from '@vpm/shared';
import { asc, eq } from 'drizzle-orm';
import type { Db } from '../../../db/client.js';
import { DB } from '../../../db/db.module.js';
import { rolePermissions, roles, userRoles, users } from '../schema.js';

const PERMISSION_ORDER = new Map<string, number>(PERMISSIONS.map((perm, idx) => [perm, idx]));

export function canonicalizePermissions(perms: Iterable<string>): Permission[] {
  const unique = new Set<Permission>();
  for (const perm of perms) {
    if (PERMISSION_ORDER.has(perm)) {
      unique.add(perm as Permission);
    }
  }
  return [...unique].sort(
    (a, b) => (PERMISSION_ORDER.get(a) ?? 0) - (PERMISSION_ORDER.get(b) ?? 0),
  );
}

@Injectable()
export class PermissionService {
  constructor(@Inject(DB) private readonly db: Db) {}

  async rolesOf(userId: number, tx: Db = this.db): Promise<string[]> {
    const rows = await tx
      .select({ code: roles.code })
      .from(userRoles)
      .innerJoin(roles, eq(userRoles.role_id, roles.id))
      .where(eq(userRoles.user_id, userId))
      .orderBy(asc(roles.code));

    return rows.map((row) => row.code);
  }

  async permissionsOf(userId: number, tx: Db = this.db): Promise<Permission[]> {
    const { permissions } = await this.accessSummaryOf(userId, tx);
    return permissions;
  }

  async accessSummaryOf(
    userId: number,
    tx: Db = this.db,
  ): Promise<{ roles: string[]; permissions: Permission[] }> {
    const roleCodes = await this.rolesOf(userId, tx);
    if (roleCodes.length === 0) {
      return { roles: [], permissions: [] };
    }
    if (roleCodes.includes('ADMIN')) {
      return { roles: roleCodes, permissions: [...PERMISSIONS] };
    }

    const permRows = await tx
      .selectDistinct({ permission: rolePermissions.permission })
      .from(rolePermissions)
      .innerJoin(userRoles, eq(rolePermissions.role_id, userRoles.role_id))
      .where(eq(userRoles.user_id, userId));

    return {
      roles: roleCodes,
      permissions: canonicalizePermissions(permRows.map((row) => row.permission)),
    };
  }

  async isInternalUser(userId: number, tx: Db = this.db): Promise<boolean> {
    const [user] = await tx
      .select({ id: users.id, customer_id: users.customer_id })
      .from(users)
      .where(eq(users.id, userId))
      .limit(1);

    if (!user || user.customer_id !== null) {
      return false;
    }

    const roleCodes = await this.rolesOf(userId, tx);
    return !roleCodes.includes('CUSTOMER_SIGNER');
  }
}
