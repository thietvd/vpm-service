/** Cột tên của bảng liên hệ luôn hiện, không khai ở đây. */
export const EQ02_CONTACT_COLUMNS = [
  'title',
  'duty',
  'mobile_phone',
  'office_phone',
  'email',
] as const;

/** Không có `entity_id`, vì luôn là máy đang xem. */
export const EQ02_LOG_COLUMNS = [
  'at',
  'user_id',
  'source',
  'entity',
  'field',
  'old_value',
  'new_value',
] as const;

/** Khai cột của cả hai bảng, vì lần lưu tùy chọn sẽ bỏ mọi cột không khai ở đây. */
export const EQ02_COLUMNS: readonly string[] = [
  ...EQ02_CONTACT_COLUMNS.map((column) => `contacts.${column}`),
  ...EQ02_LOG_COLUMNS.map((column) => `log.${column}`),
];

export const EQ02_LOG_PAGE_SIZE = 20;
