import { PERMISSIONS, type MeDto, type Permission, type UserDto } from '@vpm/shared';

export interface MockAccount {
  user: UserDto;
  permissions: readonly Permission[];
  branch_ids: number[];
}

function generateRuntimeDemoPassword(): string {
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789';
  const bytes = new Uint8Array(12);
  crypto.getRandomValues(bytes);
  let out = '';
  for (const b of bytes) {
    out += alphabet[b % alphabet.length];
  }
  return out;
}

export const DEMO_PASSWORD = generateRuntimeDemoPassword();

const SEED_ISO = '2026-12-14T08:00:00+07:00';

const COORD_PERMISSIONS: readonly Permission[] = [
  'customer.view',
  'contact.manage',
  'equipment.view',
  'team.view',
  'team.manage',
  'audit.view',
];

export const MOCK_ACCOUNTS: readonly MockAccount[] = [
  {
    user: {
      id: 1,
      username: 'admin',
      full_name: 'Quản trị viên',
      email: 'admin@example.com',
      phone: '09xx xxx 101',
      locale: 'vi',
      must_change_password: false,
      locked: false,
      all_stations: true,
      team_id: null,
      customer_id: null,
      last_login_at: null,
      roles: ['ADMIN'],
      station_ids: [],
      version: 1,
      created_at: SEED_ISO,
      updated_at: SEED_ISO,
    },
    permissions: [...PERMISSIONS],
    branch_ids: [],
  },
  {
    user: {
      id: 2,
      username: 'dieuphoi.mb',
      full_name: 'Điều phối viên Miền Bắc',
      email: 'dieuphoi.mb@example.com',
      phone: '09xx xxx 102',
      locale: 'vi',
      must_change_password: false,
      locked: false,
      all_stations: false,
      team_id: null,
      customer_id: null,
      last_login_at: null,
      roles: ['COORD'],
      station_ids: [1],
      version: 1,
      created_at: SEED_ISO,
      updated_at: SEED_ISO,
    },
    permissions: COORD_PERMISSIONS,
    branch_ids: [],
  },
  {
    user: {
      id: 3,
      username: 'ktv.mb1',
      full_name: 'KTV Miền Bắc 1',
      email: 'ktv.mb1@example.com',
      phone: '09xx xxx 103',
      locale: 'vi',
      must_change_password: false,
      locked: false,
      all_stations: false,
      team_id: null,
      customer_id: null,
      last_login_at: null,
      roles: ['ENG'],
      station_ids: [1],
      version: 1,
      created_at: SEED_ISO,
      updated_at: SEED_ISO,
    },
    permissions: [],
    branch_ids: [],
  },
  {
    user: {
      id: 4,
      username: 'ktv.mb2',
      full_name: 'KTV Miền Bắc 2',
      email: 'ktv.mb2@example.com',
      phone: '09xx xxx 104',
      locale: 'vi',
      must_change_password: false,
      locked: false,
      all_stations: false,
      team_id: null,
      customer_id: null,
      last_login_at: null,
      roles: ['ENG'],
      station_ids: [1],
      version: 1,
      created_at: SEED_ISO,
      updated_at: SEED_ISO,
    },
    permissions: [],
    branch_ids: [],
  },
  {
    user: {
      id: 5,
      username: 'nganhang.a',
      full_name: 'Người ký Ngân hàng A',
      email: 'nganhang.a@example.com',
      phone: '09xx xxx 105',
      locale: 'vi',
      must_change_password: false,
      locked: false,
      all_stations: false,
      team_id: null,
      customer_id: 1,
      last_login_at: null,
      roles: ['CUSTOMER_SIGNER'],
      station_ids: [],
      version: 1,
      created_at: SEED_ISO,
      updated_at: SEED_ISO,
    },
    permissions: [],
    branch_ids: [],
  },
];

export function findAccountByUsername(username: string): MockAccount | undefined {
  const normalized = username.trim().toLowerCase();
  return MOCK_ACCOUNTS.find((a) => a.user.username.toLowerCase() === normalized);
}

export function findAccountById(userId: number): MockAccount | undefined {
  return MOCK_ACCOUNTS.find((a) => a.user.id === userId);
}

export function toMeDto(account: MockAccount, csrfToken: string): MeDto {
  const { user } = account;
  return {
    id: user.id,
    username: user.username,
    full_name: user.full_name,
    email: user.email,
    phone: user.phone,
    locale: user.locale,
    must_change_password: false,
    roles: [...user.roles],
    permissions: [...account.permissions],
    stations: {
      all: user.all_stations,
      ids: [...user.station_ids],
    },
    team_id: user.team_id,
    csrf_token: csrfToken,
  };
}
