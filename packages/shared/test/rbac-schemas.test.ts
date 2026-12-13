import { describe, expect, it } from 'vitest';
import {
  PERMISSIONS,
  ROLE_CODES,
  createRoleSchema,
  createStationSchema,
  createUserSchema,
  listUsersQuerySchema,
  updateRoleSchema,
  updateStationSchema,
  updateUserSchema,
} from '../src/index.js';

describe('RBAC permissions and schemas', () => {
  it('defines exact PERMISSIONS and ROLE_CODES', () => {
    expect(PERMISSIONS).toEqual([
      'user.manage',
      'role.manage',
      'station.manage',
      'team.view',
      'team.manage',
      'catalog.manage',
      'settings.manage',
      'audit.view',
      'customer.view',
      'customer.manage',
      'contact.manage',
      'equipment.view',
      'equipment.manage',
      'equipment.view_sensitive',
      'sla.manage',
    ]);
    expect(ROLE_CODES).toEqual(['ADMIN', 'COORD', 'TEAM_LEAD', 'ENG', 'CUSTOMER_SIGNER']);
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
      }),
    ).toThrow();

    expect(() =>
      updateRoleSchema.parse({
        name_vi: 'A',
        name_en: 'A',
        permissions: ['x.y'],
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

  it('validates user list query and body schemas', () => {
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
      }),
    ).toEqual({
      username: 'NV.An',
      full_name: 'Nguyễn Văn An',
      email: null,
      phone: '0900000123',
      locale: 'vi',
      role_codes: ['ENG'],
      station_ids: [],
      all_stations: false,
      customer_id: null,
    });

    expect(() =>
      updateUserSchema.parse({
        username: 'cannot.change',
        full_name: 'A',
        locale: 'vi',
        role_codes: ['ENG'],
        station_ids: [],
        all_stations: false,
        locked: false,
      }),
    ).toThrow();
  });
});
