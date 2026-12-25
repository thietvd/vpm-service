# Task 01 – Quyền, schema dùng chung, migration, nhật ký

**Đọc trước:** [phần chung](README.md) K1–K4, "Hợp đồng dùng chung", "Cột mới"; đặc tả 3.3, 6.2 (phiên bản bản ghi), 6.6; `apps/api/src/migrations/0004_seed_initial_roles.sql`.

## Phạm vi

| Tệp | Việc |
|---|---|
| `packages/shared/src/permissions.ts`, `api.ts`, `schemas/email.ts` (mới), `index.ts` | Quyền, mã lỗi, schema, DTO của phần chung |
| `apps/api/src/modules/m5-tickets/email/parsed-email.ts` | Bỏ khai báo `ParsedEmailV1`, nhập từ `@vpm/shared` |
| `apps/api/src/modules/m5-tickets/email/schema.ts`, `migrations/0017_*.sql`, `meta/` | Cột, check, chỉ mục; sinh bằng `db:generate --name=m5_email_queue` |
| `apps/api/src/migrations/0018_*.sql` | Cấp `email.handle` cho `COORD`, theo mẫu `0004` (`ON CONFLICT DO NOTHING`); tạo bằng `db:generate --custom --name=seed_email_permission` |
| `email-process.service.ts`, `email-ingest.service.ts` | Ghi `first_processed_at` |
| `apps/api/src/modules/m1-platform/core/audit-diff.ts` | Thêm `'email_message'` vào `ENTITIES_WITHOUT_VERSION_AUDIT` |
| `apps/api/src/modules/m1-platform/audit.controller.ts` | Hai quy tắc che dưới đây |
| `apps/web/src/i18n/{vi,en}/users.json`, `errors.json`, `audit.json`; `pages/audit/audit-entities.ts` | Nhãn hai quyền, câu cho sáu mã lỗi mới, nhãn `email_message`, `email_template` |
| `docs/thiet-ke/bo-doc-email.md` §12.1 | Thêm các cột mới |
| Kiểm thử cũ đang khóa danh sách quyền | `packages/shared/test/rbac-schemas.test.ts:21`; `apps/web/e2e/real/roles.spec.ts` (`PERMISSION_COUNT` 16 → 18); chỗ khác tìm bằng `rg "equipment.view_sensitive" apps packages` |

Không làm: API, màn hình; quyền trong `apps/web/src/mock/**` (K9).

## Hợp đồng riêng

- `first_processed_at`: `process` (bước 8) và `markExhausted` ghi `COALESCE(first_processed_at, now)`; `ingest` ghi `now` khi kết quả là `BO_QUA`. Kiểm thử T08-02 của đợt 2.1 so mọi cột nên phải giữ xanh.
- Che nhật ký ở `GET /audit`:
  - `email_template`: đổi điều kiện từ `customer.manage` (đợt 2.1) sang `email_template.manage`.
  - `email_message`: người xem không có `email.handle`, **hoặc** không phải "Tất cả trạm" thì `old_value`, `new_value` thành `'***'`. Nhật ký không biết thư thuộc trạm nào nên che cho chắc.
- Nhãn quyền: `email.handle` = "Xem và xử lý thư cảnh báo" / "View and handle alert emails"; `email_template.manage` = "Quản lý mẫu email và giám sát hộp thư" / "Manage email templates and mailbox monitoring".

## Tiêu chí đạt

| ID | Ca | Khẳng định | Bỏ gì để đỏ |
|---|---|---|---|
| T01-01 | `PERMISSIONS`, `M5_EMAIL_ERROR_CODES` | Bằng đúng danh sách, đúng thứ tự | – |
| T01-02 | Nâng CSDL có dữ liệu từ `0016` | Thư cũ còn nguyên, `version` 1; `COORD` có `email.handle`, không có `email_template.manage`; `ENG`, `TEAM_LEAD` không có quyền nào; `ADMIN` có cả hai qua `GET /me` | Bỏ `0018` |
| T01-03 | Chạy `0018` khi `COORD` đã được cấp tay `email.handle` | Không lỗi, một dòng | Bỏ `ON CONFLICT` |
| T01-04 | Check | CSDL từ chối: `manual_equipment_id` mà không có `manual_edit`; `manual_edit` mà không có `manual_edited_at`; `TU_CHOI_THU_CONG` mà không có `ignored_at`; `ignored_at` khi `reason` null; `version` 0 | Bỏ từng check |
| T01-05 | Schema từ chối | `received_from` sau `received_to`; ngày `2027-02-30`; khóa lạ; ghi chú chỉ có dấu cách; ghi chú 501 ký tự; khoảng chạy lại 367 ngày | Bỏ từng quy tắc |
| T01-06 | `received_from = received_to = 2026-12-21` | Nhận; đổi ra khoảng `[2026-12-20T17:00Z, 2026-12-21T17:00Z)` | Dùng giờ UTC |
| T01-07 | `process` hai lần, cách 1 giờ (đồng hồ giả); `markExhausted`; `ingest` ra `BO_QUA` | `first_processed_at` giữ mốc đầu; có giá trị; có giá trị | Bỏ `COALESCE` |
| T01-08 | `GET /audit` với dòng `email_message` | `COORD` theo trạm: `'***'`; `COORD` "Tất cả trạm": thấy giá trị; vai trò có `audit.view`, "Tất cả trạm", không có `email.handle`: `'***'` | Bỏ từng vế |
| T01-09 | `GET /audit` với dòng `email_template` | `COORD`: `'***'`; vai trò tự tạo có `email_template.manage` mà không có `customer.manage`: thấy | Giữ điều kiện cũ |
| T01-10 | Màn Vai trò, Nhật ký | Hai quyền và hai loại đối tượng có nhãn, vi và en | Thiếu khóa |

## Bẫy

- Check có vế null: viết bằng `IS NULL`, `IS NOT NULL`, `IS NOT DISTINCT FROM`; `NULL = 'x'` cho ra null và check vẫn cho qua.
- Quyền mới không tự có ở `COORD` trong các kiểm thử tự dựng vai trò. Không nới kiểm thử cũ, chỉ cập nhật danh sách.

## Bằng chứng trong PR

Dòng `FAIL` của T01-02 đến 09; nội dung `0017`, `0018`; kết quả job `api-postgres`.
