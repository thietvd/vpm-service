# Task 01 – Bảng, migration, mã mới, service mẫu email

**Đọc trước:** [phần chung](README.md); thiết kế bộ đọc email §6.1, §12, §12.1; đặc tả 6.6, D60, D61, D62.

## Phạm vi

| Tệp | Việc |
|---|---|
| `packages/shared/src/email-codes.ts`, `schemas/email-template.ts` (mới), `index.ts` | Mã và schema ở phần chung |
| `packages/shared/src/api.ts` | `M5_EMAIL_ERROR_CODES`, `M5EmailErrorCode` |
| `apps/web/src/i18n/{vi,en}/`, tệp chứa câu theo mã lỗi | Hai câu cho hai mã lỗi, chỉ khi có kiểm thử đòi đủ mã |
| `apps/api/src/modules/m5-tickets/email/schema.ts`, `email-template.service.ts`, `email.module.ts` (mới) | Bảng, service, module |
| `apps/api/src/modules/m1-platform/audit.controller.ts` và kiểm thử | Che giá trị nhật ký của `email_template` |
| `apps/api/src/db/schema.ts`, `db/pg-utils.ts` | Một dòng export; `M5_EMAIL_CUSTOMER_NS: 5001` |
| `apps/api/src/migrations/0016_m5_email.sql` và `meta/` | Sinh bằng `pnpm --filter @vpm/api db:generate --name=m5_email` |

Không làm: quyền mới, API. Không đưa mẫu vào migration, vì mẫu cần `customer_id` thật (tạo bằng lệnh ở Task 07). Không thêm `email_template` vào `ENTITIES_WITHOUT_VERSION_AUDIT`: phiên bản mẫu phải có trong nhật ký.

## Hợp đồng riêng

**`email_template`**

| Cột | Kiểu | Ràng buộc |
|---|---|---|
| `id` | integer identity | khóa chính |
| `customer_id` | integer | not null, FK `customer` |
| `code` | text | not null, duy nhất, `^[a-z0-9][a-z0-9-]{1,48}$` |
| `name` | text | not null |
| `version` | integer | not null, mặc định 1, `>= 1` |
| `mode` | text | not null, mặc định `'OFF'`, check thuộc `EMAIL_MODES` |
| `condition`, `fields`, `options`, `defaults` | jsonb | not null |
| `created_at/by`, `updated_at/by` | như bảng khác | |

**`email_message`**

| Cột | Kiểu | Ràng buộc |
|---|---|---|
| `id` | integer identity | khóa chính |
| `gmail_message_id` | text | not null, duy nhất |
| `rfc_message_id`, `gmail_thread_id` | text | null |
| `sender` | text | not null, chữ thường; rỗng nếu `From` không có đúng một địa chỉ |
| `recipients` | jsonb `string[]` | not null, mặc định `[]` |
| `subject` | text | not null |
| `received_at` | timestamptz | not null |
| `header_date` | timestamptz | null |
| `auth_result` | jsonb `{ spf, dkim, dmarc }` | null |
| `eml_path` | text | null |
| `has_attachment` | boolean | null khi chưa tải thân thư |
| `state` | text | not null, mặc định `'MOI'`, check thuộc `EMAIL_STATES` |
| `reason` | text | check: `BO_QUA` → thuộc `SKIP_REASONS`; `HANG_DOI_TAY` → thuộc `MANUAL_QUEUE_REASONS`; trạng thái khác → null |
| `customer_id` | integer | null, FK `customer` |
| `template_id` | integer | null, FK `email_template` |
| `template_version` | integer | null |
| `reference_no`, `step`, `lifecycle` | text | null |
| `head_email_id` | integer | null, FK chính bảng này |
| `equipment_id` | integer | null, FK `equipment` |
| `fault_start_time` | timestamptz | null |
| `parsed` | jsonb | null |
| `retry_count` | integer | not null, mặc định 0 |
| `last_error` | text | null |
| `processed_at` | timestamptz | null |
| `created_at`, `updated_at` | timestamptz | not null |

- Chỉ mục: `(customer_id, reference_no, received_at)`, `(customer_id, rfc_message_id)`, `(equipment_id, fault_start_time)`, `(state, received_at)`, `(template_id, received_at)`.
- Không đặt duy nhất trên `rfc_message_id` (lý do ở T07-05).
- Đặt tên check và chỉ mục theo mẫu `m3-equipment/schema.ts`.

**`emailTemplateDefinitionSchema`**, mọi object là `strictObject`:

| Phần | Quy tắc |
|---|---|
| `condition` | `sender`: 1–20 email, đổi chữ thường; `subject_hint_regex`: 1–200 ký tự, dựng được `RegExp` với cờ `u` |
| `fields.terminal_no`, `.reference_no` | `{ source: 'html_table', column, regex, group }`; `regex` như trên, `group` 0–9 |
| `fields.atm_name`, `.address` | `{ source, column }` |
| `fields.fault_start_time` | thêm `format: 'dd-MMM-yyyy HH:mm:ss'`, `timezone: '+07:00'`, đúng một giá trị |
| `fields.fault_description` | thêm `keep_raw: true` |
| `fields.tower`, `.contacts`, `.step` | Đúng khóa và giá trị ở thiết kế §6.1; `step.allowed`: ít nhất một, thuộc `TMS_STEPS` |
| Cả `fields` | 9 tên cột (1–60 ký tự) khác nhau, không phân biệt hoa thường |
| `options` | `require_dmarc_pass: boolean`; `repeat_window_hours`: số nguyên 1–168 |
| `defaults` | Đúng bốn giá trị ở thiết kế §6.1 |

**`EmailTemplateService`**

- `create`: kiểm `definition` bằng schema; khóa `[5001, customerId]`; rồi theo đúng thứ tự: khách hàng không có → 404; `code` trùng → 409 `CONFLICT` với `details.field = 'code'`; người gửi trùng mẫu khác → 422 `EMAIL_SENDER_TAKEN`; ghi nhật ký. Hai khách hàng tạo mẫu cùng lúc vẫn có thể trùng người gửi; chấp nhận vì đợt này chỉ tạo bằng lệnh, đợt 2.2 xử lý khi có API.
- `setMode`: `HO_TRO`, `TU_DONG` → 422 `EMAIL_MODE_NOT_AVAILABLE`; không thấy mẫu → 404. Đọc mẫu để biết `customer_id`, khóa `[5001, customer_id]`, **đọc lại mẫu sau khi có khóa** rồi mới tăng `version` và ghi nhật ký. Trùng chế độ hiện tại thì không ghi gì.
- `findBySender`: so chữ thường với từng phần tử của `condition.sender`; nhiều mẫu khớp thì lấy `id` nhỏ nhất. Hàm tự đổi tham số sang chữ thường.

**Nhật ký:** `GET /audit` mở cho cả `COORD`, còn mẫu email chỉ `ADMIN` được xem (đặc tả mục 8, 9.2). Người gọi thiếu quyền `customer.manage` thì `old_value`, `new_value` của `entity = 'email_template'` thành `'***'`: thêm vào đúng nhánh đang che `customer_config`. Đợt 2.2 đổi sang quyền mẫu email khi có.

## Tiêu chí đạt

| ID | Ca | Khẳng định | Bỏ gì để đỏ |
|---|---|---|---|
| T01-01 | Mã mới | `MANUAL_QUEUE_REASONS`, `TICKET_WARNING_FLAGS`, `EMAIL_MODES` bằng đúng danh sách, đúng thứ tự | Thiếu `KHAC_KHACH_HANG` |
| T01-02 | Schema nhận mẫu ở thiết kế §6.1 | `parse` trả lại đúng dữ liệu | – |
| T01-03 | Schema từ chối | Từng ca: khóa lạ; regex hỏng `(`; regex `\a` (chỉ hỏng khi có cờ `u`); regex 201 ký tự; hai cột trùng tên khác hoa thường; `allowed` rỗng; `allowed` có `Opening`; `repeat_window_hours` 0 và 169 | Bỏ từng quy tắc |
| T01-04 | Check `state`/`reason` | CSDL từ chối `BO_QUA` + `KHONG_KHOP_MAU`, `BO_QUA` + null, `HANG_DOI_TAY` + null, `DA_PHAN_TICH` + `RE_FW`; nhận `HANG_DOI_TAY` + `KHAC_KHACH_HANG` | Bỏ check; bỏ `reason IS NOT NULL` ở từng nhánh |
| T01-05 | Hai thư cùng `gmail_message_id` | Lỗi `23505` | Bỏ duy nhất |
| T01-06 | `create` | `mode = 'OFF'`, `version = 1`; nhật ký có `source = 'SYSTEM'`, `user_id` null | – |
| T01-07 | `create` trùng người gửi, khác hoa thường | 422 `EMAIL_SENDER_TAKEN`, không thêm dòng | Bỏ kiểm trùng |
| T01-08 | `setMode` | `CHAY_THU` → `version` 2; gọi lại → vẫn 2, không thêm nhật ký; `TU_DONG` → 422, mẫu không đổi | Bỏ từng nhánh |
| T01-09 | Nâng CSDL có dữ liệu từ `0015` | Chạy qua, dữ liệu cũ giữ nguyên (`createIsolatedDb`, `buildMigrationsDirThrough`) | – |
| T01-10 | `findBySender('SUPPORT.VHML@TPB.COM.VN')`; hai mẫu cùng người gửi chèn thẳng vào CSDL; địa chỉ lạ | Thấy mẫu; lấy `id` nhỏ nhất; `null` | Bỏ đổi chữ thường của tham số; bỏ sắp xếp |
| T01-11 | `create` trùng cả `code` lẫn người gửi | 409, `details.field = 'code'` | Đổi thứ tự kiểm |
| T01-12 | `GET /audit?entity=email_template` | `COORD` (không có `customer.manage`) thấy `'***'`; `ADMIN` thấy giá trị | Bỏ dòng che |
| T01-13 | PostgreSQL: `setMode` `CHAY_THU` và `OFF` chạy đồng thời từ `OFF`, ép `OFF` lấy khóa sau (`advisory-race.ts`) | `version` 3, hai lần ghi nhật ký nối tiếp nhau | Không đọc lại sau khóa |

## Bẫy

- `reason` null với `HANG_DOI_TAY`: `NULL IN (…)` ra null và check vẫn cho qua. Phải viết `reason IS NOT NULL AND reason IN (…)`.
- Không sửa migration cũ, không viết tay phần drizzle-kit sinh được.
- `email-codes.test.ts` đang so nguyên danh sách, cập nhật theo.

## Bằng chứng trong PR

Dòng `FAIL` của T01-03, 04, 07, 08, 10 đến 13; nội dung `0016_m5_email.sql`; kết quả job `api-postgres`.
