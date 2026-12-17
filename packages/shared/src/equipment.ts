export const EQUIPMENT_LOOKUP_RESULTS = [
  'TIM_THAY',
  'KHONG_TIM_THAY',
  'KHONG_CON_SU_DUNG',
  'NHIEU_KET_QUA',
] as const;

export type EquipmentLookupResult = (typeof EQUIPMENT_LOOKUP_RESULTS)[number];

export const EQUIPMENT_NO_TYPES = [1, 2] as const;

export type EquipmentNoType = (typeof EQUIPMENT_NO_TYPES)[number];

export const IN_USE_STATUSES = ['IN_USE'] as const;

export type InUseStatus = (typeof IN_USE_STATUSES)[number];

export function isInUseStatus(status: string | null | undefined): boolean {
  if (status === null || status === undefined) {
    return false;
  }
  return (IN_USE_STATUSES as readonly string[]).includes(status);
}

export const M3_EQUIPMENT_ERROR_CODES = [
  'CATALOG_PARENT_INVALID',
  'SLA_LEVEL_INVALID',
  'CONTACT_NOT_OF_CUSTOMER',
] as const;

export type M3EquipmentErrorCode = (typeof M3_EQUIPMENT_ERROR_CODES)[number];
