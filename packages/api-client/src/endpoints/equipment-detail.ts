import {
  createEquipmentSchema,
  updateEquipmentContactsSchema,
  updateEquipmentSchema,
  type AuditLogDto,
  type ContactDto,
  type CreateEquipmentInput,
  type EquipmentBiosPasswordDto,
  type EquipmentDetailDto,
  type EquipmentModuleNodeDto,
  type Page,
  type PageQuery,
  type UpdateEquipmentContactsInput,
  type UpdateEquipmentInput,
} from '@vpm/shared';
import type { Http } from '../http.js';

export function getEquipment(
  http: Http,
  id: number,
  signal?: AbortSignal,
): Promise<EquipmentDetailDto> {
  return http.request<EquipmentDetailDto>(
    'GET',
    `/equipment/${encodeURIComponent(String(id))}`,
    signal ? { signal } : undefined,
  );
}

export function getEquipmentModules(
  http: Http,
  id: number,
  signal?: AbortSignal,
): Promise<EquipmentModuleNodeDto[]> {
  return http.request<EquipmentModuleNodeDto[]>(
    'GET',
    `/equipment/${encodeURIComponent(String(id))}/modules`,
    signal ? { signal } : undefined,
  );
}

/**
 * Đường dẫn phải viết liền trong một chuỗi: phép kiểm bản đóng gói chỉ cho qua đúng dạng này, nên
 * không tách phần đầu ra hàm riêng.
 */
export function getEquipmentTickets(
  http: Http,
  id: number,
  query: PageQuery,
  signal?: AbortSignal,
): Promise<Page<never>> {
  return http.request<Page<never>>('GET', `/equipment/${encodeURIComponent(String(id))}/tickets`, {
    query: { page: query.page, page_size: query.page_size },
    ...(signal ? { signal } : {}),
  });
}

export function getEquipmentLog(
  http: Http,
  id: number,
  query: PageQuery,
  signal?: AbortSignal,
): Promise<Page<AuditLogDto>> {
  return http.request<Page<AuditLogDto>>(
    'GET',
    `/equipment/${encodeURIComponent(String(id))}/log`,
    {
      query: { page: query.page, page_size: query.page_size },
      ...(signal ? { signal } : {}),
    },
  );
}

/** Mỗi lần gọi, máy chủ ghi một dòng nhật ký. */
export function getEquipmentBiosPassword(
  http: Http,
  id: number,
): Promise<EquipmentBiosPasswordDto> {
  return http.request<EquipmentBiosPasswordDto>(
    'GET',
    `/equipment/${encodeURIComponent(String(id))}/bios-password`,
  );
}

/** Khóa giá, BIOS vắng mặt ở đầu vào thì cũng vắng mặt trong thân: có khóa là lệnh ghi hoặc xóa. */
export function createEquipment(
  http: Http,
  input: CreateEquipmentInput,
): Promise<EquipmentDetailDto> {
  return http.request<EquipmentDetailDto>('POST', '/equipment', {
    body: createEquipmentSchema.parse(input),
  });
}

export function updateEquipment(
  http: Http,
  id: number,
  input: UpdateEquipmentInput,
): Promise<EquipmentDetailDto> {
  return http.request<EquipmentDetailDto>('PUT', `/equipment/${encodeURIComponent(String(id))}`, {
    body: updateEquipmentSchema.parse(input),
  });
}

export function updateEquipmentContacts(
  http: Http,
  id: number,
  input: UpdateEquipmentContactsInput,
): Promise<ContactDto[]> {
  return http.request<ContactDto[]>(
    'PUT',
    `/equipment/${encodeURIComponent(String(id))}/contacts`,
    { body: updateEquipmentContactsSchema.parse(input) },
  );
}
