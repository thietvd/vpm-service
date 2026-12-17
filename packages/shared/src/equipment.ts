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

export const LOOKUP_MAX_ITEMS = 50;
