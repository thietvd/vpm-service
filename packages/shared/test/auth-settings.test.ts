import { describe, expect, it } from 'vitest';
import { expectSafeEqual } from '../../../apps/web/test/helpers/safe-expect.js';
import {
  SYSTEM_SETTINGS,
  changePasswordSchema,
  loginSchema,
  preferenceQuerySchema,
  systemSettingsPatchSchema,
  updateMeSchema,
  upsertPreferenceSchema,
} from '../src/index.js';

describe('SYSTEM_SETTINGS and systemSettingsPatchSchema', () => {
  it('defines all 10 system settings with spec defaults', () => {
    expect(Object.keys(SYSTEM_SETTINGS)).toEqual([
      'timezone',
      'bam_don_threshold_seconds',
      'offline_max_delay_hours',
      'eml_retention_months',
      'auth.max_failed_logins',
      'auth.lockout_minutes',
      'auth.session_idle_minutes',
      'auth.session_absolute_hours',
      'email.queue_wait_minutes',
      'email.queue_max_waiting',
    ]);
    expect(SYSTEM_SETTINGS.timezone.default).toBe('+07:00');
    expect(SYSTEM_SETTINGS.bam_don_threshold_seconds.default).toBe(60);
    expect(SYSTEM_SETTINGS.offline_max_delay_hours.default).toBe(24);
    expect(SYSTEM_SETTINGS.eml_retention_months.default).toBe(24);
    expect(SYSTEM_SETTINGS['auth.max_failed_logins'].default).toBe(5);
    expect(SYSTEM_SETTINGS['auth.lockout_minutes'].default).toBe(15);
    expect(SYSTEM_SETTINGS['auth.session_idle_minutes'].default).toBe(30);
    expect(SYSTEM_SETTINGS['auth.session_absolute_hours'].default).toBe(12);
    expect(SYSTEM_SETTINGS['email.queue_wait_minutes'].default).toBe(15);
    expect(SYSTEM_SETTINGS['email.queue_max_waiting'].default).toBe(10);
  });

  it('enforces exact bounds and integer constraints for every setting key', () => {
    expect(
      systemSettingsPatchSchema.parse({
        timezone: '+07:00',
        bam_don_threshold_seconds: 1,
        offline_max_delay_hours: 168,
        eml_retention_months: 120,
        'auth.max_failed_logins': 3,
        'auth.lockout_minutes': 1440,
        'auth.session_idle_minutes': 5,
        'auth.session_absolute_hours': 720,
        'email.queue_wait_minutes': 1440,
        'email.queue_max_waiting': 1000,
      }),
    ).toEqual({
      timezone: '+07:00',
      bam_don_threshold_seconds: 1,
      offline_max_delay_hours: 168,
      eml_retention_months: 120,
      'auth.max_failed_logins': 3,
      'auth.lockout_minutes': 1440,
      'auth.session_idle_minutes': 5,
      'auth.session_absolute_hours': 720,
      'email.queue_wait_minutes': 1440,
      'email.queue_max_waiting': 1000,
    });

    expect(
      systemSettingsPatchSchema.parse({
        'email.queue_wait_minutes': 1,
        'email.queue_max_waiting': 1,
      }),
    ).toEqual({
      'email.queue_wait_minutes': 1,
      'email.queue_max_waiting': 1,
    });

    expect(() => systemSettingsPatchSchema.parse({ timezone: 'UTC' })).toThrow();
    expect(() => systemSettingsPatchSchema.parse({ bam_don_threshold_seconds: 0 })).toThrow();
    expect(() => systemSettingsPatchSchema.parse({ bam_don_threshold_seconds: 3601 })).toThrow();
    expect(() => systemSettingsPatchSchema.parse({ offline_max_delay_hours: 0 })).toThrow();
    expect(() => systemSettingsPatchSchema.parse({ offline_max_delay_hours: 169 })).toThrow();
    expect(() => systemSettingsPatchSchema.parse({ eml_retention_months: 0 })).toThrow();
    expect(() => systemSettingsPatchSchema.parse({ eml_retention_months: 121 })).toThrow();
    expect(() => systemSettingsPatchSchema.parse({ 'auth.max_failed_logins': 2 })).toThrow();
    expect(() => systemSettingsPatchSchema.parse({ 'auth.max_failed_logins': 21 })).toThrow();
    expect(() => systemSettingsPatchSchema.parse({ 'auth.max_failed_logins': 4.5 })).toThrow();
    expect(() => systemSettingsPatchSchema.parse({ 'auth.lockout_minutes': 0 })).toThrow();
    expect(() => systemSettingsPatchSchema.parse({ 'auth.lockout_minutes': 1441 })).toThrow();
    expect(() => systemSettingsPatchSchema.parse({ 'auth.session_idle_minutes': 4 })).toThrow();
    expect(() => systemSettingsPatchSchema.parse({ 'auth.session_idle_minutes': 1441 })).toThrow();
    expect(() => systemSettingsPatchSchema.parse({ 'auth.session_absolute_hours': 0 })).toThrow();
    expect(() => systemSettingsPatchSchema.parse({ 'auth.session_absolute_hours': 721 })).toThrow();
    expect(() => systemSettingsPatchSchema.parse({ 'email.queue_wait_minutes': 0 })).toThrow();
    expect(() => systemSettingsPatchSchema.parse({ 'email.queue_wait_minutes': 1441 })).toThrow();
    expect(() => systemSettingsPatchSchema.parse({ 'email.queue_wait_minutes': 1.5 })).toThrow();
    expect(() => systemSettingsPatchSchema.parse({ 'email.queue_max_waiting': 0 })).toThrow();
    expect(() => systemSettingsPatchSchema.parse({ 'email.queue_max_waiting': 1001 })).toThrow();
    expect(() => systemSettingsPatchSchema.parse({ 'email.queue_max_waiting': 2.5 })).toThrow();
    expect(() => systemSettingsPatchSchema.parse({ unknown_key: 1 })).toThrow();
  });
});

describe('auth and me schemas', () => {
  it('validates loginSchema strictly and normalizes username whitespace', () => {
    expectSafeEqual(
      loginSchema.parse({ username: '  Admin.User  ', password: 'secret' }),
      {
        username: 'Admin.User',
        password: 'secret',
      },
      'loginSchema phải chuẩn hóa khoảng trắng username và giữ đúng mật khẩu',
    );
    expect(() => loginSchema.parse({ username: '   ', password: 'secret' })).toThrow();
    expect(() => loginSchema.parse({ username: 'admin', password: '' })).toThrow();
    expect(() => loginSchema.parse({ username: 'admin', password: 'secret', extra: 1 })).toThrow();
  });

  it('validates changePasswordSchema strictly while letting short/129-char new_password reach policy check', () => {
    expectSafeEqual(
      changePasswordSchema.parse({ current_password: 'old', new_password: 'short' }),
      {
        current_password: 'old',
        new_password: 'short',
      },
      'changePasswordSchema phải giữ nguyên mật khẩu ngắn để chuyển sang bước kiểm tra chính sách',
    );
    expectSafeEqual(
      changePasswordSchema.parse({ current_password: 'old', new_password: 'x'.repeat(129) }),
      {
        current_password: 'old',
        new_password: 'x'.repeat(129),
      },
      'changePasswordSchema phải giữ nguyên mật khẩu 129 ký tự để chuyển sang bước kiểm tra chính sách',
    );
    expect(() =>
      changePasswordSchema.parse({ current_password: '', new_password: 'valid-password-123' }),
    ).toThrow();
    expect(() =>
      changePasswordSchema.parse({
        current_password: 'old',
        new_password: 'valid-password-123',
        extra: true,
      }),
    ).toThrow();
  });

  it('validates updateMeSchema strictly with vi|en locale and nullable email/phone', () => {
    expect(
      updateMeSchema.parse({
        full_name: '  Nguyễn Văn A  ',
        email: 'user.a@example.com',
        phone: '0900000123',
        locale: 'en',
      }),
    ).toEqual({
      full_name: 'Nguyễn Văn A',
      email: 'user.a@example.com',
      phone: '0900000123',
      locale: 'en',
    });

    expect(
      updateMeSchema.parse({
        full_name: 'Nguyễn Văn A',
        email: null,
        phone: '',
        locale: 'vi',
      }),
    ).toEqual({
      full_name: 'Nguyễn Văn A',
      email: null,
      phone: null,
      locale: 'vi',
    });

    expect(() =>
      updateMeSchema.parse({
        full_name: '   ',
        email: null,
        phone: null,
        locale: 'vi',
      }),
    ).toThrow();
    expect(() =>
      updateMeSchema.parse({
        full_name: 'Nguyễn Văn A',
        email: 'not-an-email',
        phone: null,
        locale: 'vi',
      }),
    ).toThrow();
    expect(() =>
      updateMeSchema.parse({
        full_name: 'Nguyễn Văn A',
        email: null,
        phone: null,
        locale: 'fr',
      }),
    ).toThrow();
    expect(() =>
      updateMeSchema.parse({
        full_name: 'Nguyễn Văn A',
        email: null,
        phone: null,
        locale: 'vi',
        locked: false,
      }),
    ).toThrow();
    expect(() =>
      updateMeSchema.parse({
        full_name: 'Nguyễn Văn A',
        phone: null,
        locale: 'vi',
      }),
    ).toThrow();
    expect(() =>
      updateMeSchema.parse({
        full_name: 'Nguyễn Văn A',
        email: null,
        locale: 'vi',
      }),
    ).toThrow();
  });

  it('validates preference schemas: screen_code regex, max 100 columns, max 10 KB filters_json', () => {
    expect(preferenceQuerySchema.parse({ screen_code: 'EQ-01' })).toEqual({
      screen_code: 'EQ-01',
    });
    expect(() => preferenceQuerySchema.parse({ screen_code: 'eq01' })).toThrow();
    expect(() => preferenceQuerySchema.parse({ screen_code: 'eq-01' })).toThrow();
    expect(() => preferenceQuerySchema.parse({ screen_code: 'EQ-1' })).toThrow();
    expect(() => preferenceQuerySchema.parse({ screen_code: 'EQ-001' })).toThrow();

    const cols100 = Array.from({ length: 100 }, (_, i) => `col_${i}`);
    expect(
      upsertPreferenceSchema.parse({
        screen_code: 'TK-01',
        columns_json: cols100,
        filters_json: { status: 'NEW' },
      }),
    ).toEqual({
      screen_code: 'TK-01',
      columns_json: cols100,
      filters_json: { status: 'NEW' },
    });

    expect(() =>
      upsertPreferenceSchema.parse({
        screen_code: 'TK-01',
        columns_json: [...cols100, 'col_100'],
        filters_json: {},
      }),
    ).toThrow();

    expect(() =>
      upsertPreferenceSchema.parse({
        screen_code: 'TK-01',
        columns_json: [],
        filters_json: ['not-an-object'],
      }),
    ).toThrow();

    // Multi-byte UTF-8 string exceeding 10 KB (4000 * 3-byte 'Đ' > 10240 bytes, though .length is only 4000!)
    expect(() =>
      upsertPreferenceSchema.parse({
        screen_code: 'TK-01',
        columns_json: [],
        filters_json: { q: 'ế'.repeat(4000) },
      }),
    ).toThrow();
  });
});
