import type { MeDto } from '@vpm/shared';
import { describe, expect, it } from 'vitest';
import { landingFor } from '../session/landing';
import { canEnter } from './route-access';

function makeMe(overrides: Partial<MeDto> = {}): MeDto {
  return {
    id: 1,
    username: 'test.user',
    full_name: 'Test User',
    email: 'test@example.com',
    phone: null,
    locale: 'vi',
    must_change_password: false,
    roles: [],
    permissions: [],
    stations: { all: false, ids: [1] },
    team_id: null,
    csrf_token: 'csrf',
    ...overrides,
  };
}

describe('landingFor', () => {
  it('maps all 5 ROLE_CODES and empty roles according to W12', () => {
    expect(landingFor(['ADMIN'])).toBe('/');
    expect(landingFor(['COORD'])).toBe('/');
    expect(landingFor(['ENG'])).toBe('/viec-cua-toi');
    expect(landingFor(['TEAM_LEAD'])).toBe('/viec-cua-toi');
    expect(landingFor(['CUSTOMER_SIGNER'])).toBe('/ky-xac-nhan');
    expect(landingFor([])).toBe('/tai-khoan');
  });

  it('picks first landing in priority order for multi-role accounts', () => {
    expect(landingFor(['ENG', 'COORD'])).toBe('/');
    expect(landingFor(['CUSTOMER_SIGNER', 'TEAM_LEAD'])).toBe('/viec-cua-toi');
  });
});

describe('canEnter', () => {
  it('blocks COORD from /nguoi-dung', () => {
    const coord = makeMe({
      roles: ['COORD'],
      permissions: [
        'customer.view',
        'contact.manage',
        'equipment.view',
        'team.view',
        'team.manage',
        'audit.view',
      ],
    });
    expect(canEnter('/nguoi-dung', coord)).toBe(false);
    expect(canEnter('/khach-hang', coord)).toBe(true);
    expect(canEnter('/cho-duyet/12', coord)).toBe(true);
  });

  it('allows a custom role with user.manage permission into /nguoi-dung', () => {
    const custom = makeMe({
      roles: ['CUSTOM_HR'],
      permissions: ['user.manage'],
    });
    expect(canEnter('/nguoi-dung', custom)).toBe(true);
    expect(canEnter('/', custom)).toBe(false);
    expect(canEnter('/tai-khoan', custom)).toBe(true);
  });

  it('validates positive integer :id params and rejects unknown routes', () => {
    const admin = makeMe({ roles: ['ADMIN'], permissions: ['user.manage'] });
    expect(canEnter('/ticket/5', admin)).toBe(true);
    expect(canEnter('/ticket/0', admin)).toBe(false);
    expect(canEnter('/ticket/abc', admin)).toBe(false);
    expect(canEnter('/khong-ton-tai', admin)).toBe(false);
    expect(canEnter('/dang-nhap', admin)).toBe(false);
  });
});
