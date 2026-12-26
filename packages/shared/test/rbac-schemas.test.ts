import { describe, expect, it } from 'vitest';
import {
  M1_ROLE_ERROR_CODES,
  M1_STATION_ERROR_CODES,
  M1_USER_ERROR_CODES,
  PERMISSIONS,
  ROLE_CODES,
  createRoleSchema,
  createStationSchema,
  createUserSchema,
  listUsersQuerySchema,
  resetPasswordBodySchema,
  updateRoleSchema,
  updateStationSchema,
  updateUserSchema,
} from '../src/index.js';
import * as apiModule from '../src/api.js';

describe('RBAC permissions and schemas', () => {
  it('defines exact PERMISSIONS, ROLE_CODES, and 422 error codes in api.ts', () => {
    expect(PERMISSIONS).toEqual([
      'user.manage',
      'role.manage',
      'station.manage',
      'team.view',
      'team.manage',
      'catalog.manage',
      'settings.manage',
      'audit.view',
      'audit.view_auth',
      'customer.view',
      'customer.manage',
      'contact.manage',
      'equipment.view',
      'equipment.manage',
      'equipment.view_sensitive',
      'sla.manage',
      'email.handle',
      'email_template.manage',
    ]);
    expect(ROLE_CODES).toEqual(['ADMIN', 'COORD', 'TEAM_LEAD', 'ENG', 'CUSTOMER_SIGNER']);
    const expectedRoleErrors = ['ROLE_PROTECTED', 'ROLE_NOT_FOUND'];
    const expectedStationErrors = ['STATION_CYCLE'];
    const expectedUserErrors = [
      'SIGNER_CUSTOMER_REQUIRED',
      'SIGNER_NO_STATIONS',
      'SIGNER_ROLE_EXCLUSIVE',
      'CUSTOMER_ONLY_FOR_SIGNER',
      'LAST_ADMIN',
      'ADMIN_REQUIRES_ALL_STATIONS',
      'SELF_RESET_FORBIDDEN',
    ];
    expect(apiModule.M1_ROLE_ERROR_CODES).toEqual(expectedRoleErrors);
    expect(apiModule.M1_STATION_ERROR_CODES).toEqual(expectedStationErrors);
    expect(apiModule.M1_USER_ERROR_CODES).toEqual(expectedUserErrors);
    expect(M1_ROLE_ERROR_CODES).toEqual(expectedRoleErrors);
    expect(M1_STATION_ERROR_CODES).toEqual(expectedStationErrors);
    expect(M1_USER_ERROR_CODES).toEqual(expectedUserErrors);
  });

  it('validates role create/update schemas strictly', () => {
    expect(
      createRoleSchema.parse({
        code: 'STATION_SUPERVISOR_1',
        name_vi: 'Giám sát trạm',
        name_en: 'Station Supervisor',
        permissions: ['equipment.view', 'audit.view'],
      }),
    ).toEqual({
      code: 'STATION_SUPERVISOR_1',
      name_vi: 'Giám sát trạm',
      name_en: 'Station Supervisor',
      permissions: ['equipment.view', 'audit.view'],
    });

    expect(() =>
      createRoleSchema.parse({
        code: 'bad-code',
        name_vi: 'A',
        name_en: 'A',
        permissions: [],
      }),
    ).toThrow();

    expect(() =>
      createRoleSchema.parse({
        code: 'A', // too short: requires ^[A-Z][A-Z0-9_]{1,31}$ (length 2..32)
        name_vi: 'A',
        name_en: 'A',
        permissions: [],
      }),
    ).toThrow();

    expect(() =>
      updateRoleSchema.parse({
        code: 'COORD',
        name_vi: 'A',
        name_en: 'A',
        permissions: [],
        base_version: 1,
      }),
    ).toThrow();

    expect(() =>
      updateRoleSchema.parse({
        name_vi: 'A',
        name_en: 'A',
        permissions: ['x.y'],
        base_version: 1,
      }),
    ).toThrow();
  });

  it('validates station schemas strictly', () => {
    expect(
      createStationSchema.parse({
        name: '  Hà Nội  ',
        type: 'OPT',
        province: '  ',
      }),
    ).toEqual({
      parent_id: null,
      name: 'Hà Nội',
      type: 'OPT',
      province: null,
      city: null,
      active: true,
    });

    expect(() =>
      createStationSchema.parse({
        name: 'HN',
        type: 'INVALID',
      }),
    ).toThrow();

    expect(() =>
      updateStationSchema.parse({
        parent_id: null,
        name: 'HN',
        type: 'BRANCH',
        active: true,
        extra: 1,
      }),
    ).toThrow();
  });

  it('validates user list query, body schemas, internal-user station requirement, and strict empty reset-password body', () => {
    expect(listUsersQuerySchema.parse({ locked: 'false', station_id: '5', q: '  an  ' })).toEqual({
      page: 1,
      page_size: 50,
      locked: false,
      station_id: 5,
      q: 'an',
    });
    expect(listUsersQuerySchema.parse({ locked: 'true' }).locked).toBe(true);
    expect(() => listUsersQuerySchema.parse({ locked: 'yes' })).toThrow();
    expect(() => listUsersQuerySchema.parse({ station_id: '0' })).toThrow();

    expect(
      createUserSchema.parse({
        username: '  NV.An ',
        full_name: 'Nguyễn Văn An',
        email: '',
        phone: ' 0900000123 ',
        role_codes: ['ENG'],
        station_ids: [1],
      }),
    ).toEqual({
      username: 'NV.An',
      full_name: 'Nguyễn Văn An',
      email: null,
      phone: '0900000123',
      locale: 'vi',
      role_codes: ['ENG'],
      station_ids: [1],
      all_stations: false,
      customer_id: null,
    });

    // Internal user (without CUSTOMER_SIGNER) must have all_stations=true or non-empty station_ids
    expect(() =>
      createUserSchema.parse({
        username: 'nv.nostation',
        full_name: 'No Station',
        role_codes: ['ENG'],
        station_ids: [],
        all_stations: false,
      }),
    ).toThrow();

    expect(() =>
      updateUserSchema.parse({
        full_name: 'No Station',
        locale: 'vi',
        role_codes: ['ENG'],
        station_ids: [],
        all_stations: false,
        locked: false,
        base_version: 1,
      }),
    ).toThrow();

    // CUSTOMER_SIGNER is allowed empty station_ids
    expect(
      createUserSchema.parse({
        username: 'signer.ok',
        full_name: 'Signer',
        role_codes: ['CUSTOMER_SIGNER'],
        station_ids: [],
        all_stations: false,
        customer_id: 1,
      }).station_ids,
    ).toEqual([]);

    expect(() =>
      updateUserSchema.parse({
        username: 'cannot.change',
        full_name: 'A',
        locale: 'vi',
        role_codes: ['ENG'],
        station_ids: [1],
        all_stations: false,
        locked: false,
        base_version: 1,
      }),
    ).toThrow();

    expect(resetPasswordBodySchema.parse(undefined)).toEqual({});
    expect(resetPasswordBodySchema.parse({})).toEqual({});
    expect(() => resetPasswordBodySchema.parse({ extra: 1 })).toThrow();
  });
});
