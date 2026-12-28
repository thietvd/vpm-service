# Task 01 – Quyền, schema dùng chung, migration, nhật ký

**Đọc trước:** [phần chung](README.md) K1–K4, "Hợp đồng dùng chung", "Cột mới"; đặc tả 3.3, 6.2 (phiên bản bản ghi), 6.6; bảng quy tắc của `updateEmailManualSchema` ở [Task 03](task-03-api-xu-ly.md) và `updateEmailTemplateSchema` ở [Task 04](task-04-api-mau.md) (Task 01 viết hai schema này); `apps/api/src/migrations/0004_seed_initial_roles.sql`.

## Phạm vi

| Tệp | Việc |
|---|---|
| `packages/shared/src/permissions.ts`, `api.ts`, `schemas/email.ts` (mới), `index.ts` | Quyền, mã lỗi, schema, DTO của phần chung |
| `apps/api/src/modules/m5-tickets/email/parsed-email.ts` | Bỏ khai báo `ParsedEmailV1`, nhập từ `@vpm/shared`. Kiểu ở `shared` viết thẳng theo thiết kế §12.2, không nhập `@vpm/email-parser` (hai gói sẽ nhập vòng). `toParsedEmail` vẫn gán từ kiểu của parser, nên hai bên lệch nhau thì typecheck đỏ |
| `apps/api/src/modules/m5-tickets/email/schema.ts`, `migrations/0017_*.sql`, `meta/` | Cột, check, chỉ mục; sinh bằng `db:generate --name=m5_email_queue` |
| `apps/api/src/migrations/0018_*.sql` | Cấp `email.handle` cho `COORD`, theo mẫu `0004` (`ON CONFLICT DO NOTHING`); tạo bằng `db:generate --custom --name=seed_email_permission` |
| `email-process.service.ts`, `email-ingest.service.ts` | Ghi `first_processed_at`. `EmailValues` của `ingest` bắt khai đủ mọi cột: thêm `version`, `manual_*`, `ignored_*` vào danh sách `Omit`, để `first_processed_at` trong `values` |
| `apps/api/src/modules/m1-platform/core/audit-diff.ts` | Thêm `'email_message'` vào `ENTITIES_WITHOUT_VERSION_AUDIT` |
| `apps/api/src/modules/m3-equipment/equipment-scope.service.ts` (mới), `m3-audit-scope.module.ts`, `m3.module.ts` | `EquipmentScopeService.inStations`; cấp ở `M3AuditScopeModule`, `M3Module` nhập và xuất lại module đó |
| `apps/api/src/modules/m5-tickets/email/email-visibility.service.ts`, `m5-audit-scope.module.ts` (mới) | Điều kiện phạm vi thư (K2), dùng cho nhật ký ở đây và cho API của Task 02 |
| `apps/api/src/modules/m1-platform/audit.controller.ts`, `m1.module.ts` | Lọc và che nhật ký như dưới đây |
| `apps/web/src/i18n/{vi,en}/users.json`, `errors.json`, `audit.json`; `pages/audit/audit-entities.ts`, `AuditLogPage.test.tsx` | Nhãn hai quyền, câu cho **cả tám** mã của `M5_EMAIL_ERROR_CODES` (hai mã của đợt 2.1 cũng chưa có câu), nhãn `email_message`, `email_template`; ca khóa cứng danh sách thực thể cập nhật theo |
| `apps/web/src/i18n/api-error.ts`, `api-error.test.ts` | Thêm `...M5_EMAIL_ERROR_CODES` vào `KNOWN_ERROR_CODES`. Thiếu dòng này thì mọi mã của M5 hiện thành "lỗi không xác định" dù đã có câu dịch |
| `docs/thiet-ke/bo-doc-email.md` §12.1 | Thêm các cột mới |
| Kiểm thử cũ đang khóa danh sách quyền, mã lỗi | `packages/shared/test/rbac-schemas.test.ts:21`; `packages/shared/test/api.test.ts` (danh sách `M5_EMAIL_ERROR_CODES`); `apps/api/test/m1/audit.e2e.test.ts` ca T01-12 của đợt 2.1 (tên ca đổi thành "without email_template.manage"); `apps/web/e2e/real/roles.spec.ts` (`PERMISSION_COUNT` 16 → 18); quyền khởi tạo của `COORD` ở `apps/api/test/m1/roles.e2e.test.ts` (khoảng dòng 97, 177, 201, 232) và `users.e2e.test.ts` (khoảng dòng 178); chỗ khác tìm bằng `rg "equipment\.(view|view_sensitive)'" apps packages` |
| `apps/api/test/m5/**` của đợt 2.1 | Chỗ dựng thẳng dòng `TU_CHOI_THU_CONG` thêm `ignored_at`, `ignored_note` cho đúng check mới: hàm `refuse` của T08-21 (`email-process.service.test.ts`) và `insertStateReason` của T01-04 (`email-schema.test.ts`, chỉ khi lý do là `TU_CHOI_THU_CONG`). Không đổi khẳng định |

Không làm: API, màn hình; quyền trong `apps/web/src/mock/**` (K9).

## Hợp đồng riêng

- `first_processed_at`: `process` (bước 8) và `markExhausted` giữ mốc cũ nếu đã có, không thì ghi `now`. Tính trong mã (`mail.first_processed_at ?? now`) từ dòng đã đọc lại dưới khóa, không dùng câu SQL: `saveOwn` trả `{ ...mail, ...values }` cho bước sau dùng như dòng thư; `ingest` ghi `now` khi kết quả là `BO_QUA`. Kiểm thử T08-02 của đợt 2.1 so mọi cột nên phải giữ xanh.
- Phạm vi thư, viết **một chỗ**, Task 02 và đợt 2.3 dùng lại:

```ts
// m3-equipment/equipment-scope.service.ts
class EquipmentScopeService {
  /** Điều kiện: máy ở biểu thức `equipmentId` thuộc một trong các trạm. Mảng rỗng → luôn sai. */
  inStations(equipmentId: SQL, stationIds: readonly number[]): SQL;
}
// m5-tickets/email/email-visibility.service.ts – chỉ dựng câu SQL, không truy vấn
type EmailMessageAlias = typeof emailMessages;       // `m` là thư, `h` là thư giao đầu, tạo bằng `alias(emailMessages, 'h')`
class EmailVisibilityService {
  /** Máy hiệu lực (K2). */
  effectiveEquipmentId(m: EmailMessageAlias, h: EmailMessageAlias): SQL<number | null>;
  /** undefined khi "Tất cả trạm". Người gọi phải nối trái `h` theo `m.head_email_id`. */
  visibleCondition(scope: Pick<UserScope, 'allStations' | 'stationIds'>, m: EmailMessageAlias, h: EmailMessageAlias): SQL | undefined;
  /** Điều kiện cho `GET /audit`. undefined khi không phải lọc. */
  buildAuditScopeCondition(
    scope: Pick<UserScope, 'allStations' | 'stationIds'>, canHandle: boolean,
    columns: { entity: AnyColumn; entityId: AnyColumn },
  ): SQL | undefined;
}
```

  `effectiveEquipmentId` là `COALESCE(tay(m), m.equipment_id, tay(h), h.equipment_id)`, với `tay(x)` là `CASE WHEN x.state = 'DA_PHAN_TICH' THEN NULL ELSE x.manual_equipment_id END`. `visibleCondition`: máy hiệu lực null, **hoặc** `inStations(máy hiệu lực, scope.stationIds)`.
- `GET /audit`:
  - `email_message`: lọc ngay ở `WHERE`, trước khi đếm `total`. Không có `email.handle` → loại mọi dòng `email_message`. Có quyền, không phải "Tất cả trạm" → `EXISTS` thư có `m.id::text = entity_id` thỏa `visibleCondition`. "Tất cả trạm" có quyền → không lọc.
  - `email_template`: đổi điều kiện che từ `customer.manage` (đợt 2.1) sang `email_template.manage`.
  - `M5AuditScopeModule` chỉ nhập `M3AuditScopeModule`; không nhập `M1Module` (vòng lặp module).
- Nhãn quyền: `email.handle` = "Xem và xử lý thư cảnh báo" / "View and handle alert emails"; `email_template.manage` = "Quản lý mẫu email và giám sát hộp thư" / "Manage email templates and mailbox monitoring".

**13 thư của T01-11** (máy A1 ở trạm con A1 của A, máy B ở trạm B; "–" là trống; thư đầu ghi theo số):

| Thư | Máy của thư | Máy chọn tay | Thư giao đầu | `state` |
|---|---|---|---|---|
| 1 | A1 | – | 1 | `DA_PHAN_TICH` |
| 2 | B | – | 2 | `DA_PHAN_TICH` |
| 3 | – | – | – | `HANG_DOI_TAY` |
| 4 | – | – | 2 | `DA_PHAN_TICH` |
| 5 | B | A1 | 5 | `HANG_DOI_TAY` |
| 6 | A1 | B | 6 | `HANG_DOI_TAY` |
| 7 | – | A1 | 7 | `HANG_DOI_TAY` |
| 8 | – | – | 7 | `DA_PHAN_TICH` |
| 9 | A1 | – | 2 | `DA_PHAN_TICH` |
| 10 | – | – | 6 | `DA_PHAN_TICH` |
| 11 | B | A1 | 11 | `DA_PHAN_TICH` |
| 12 | – | – | 11 | `DA_PHAN_TICH` |
| 13 | – | B | – | `BO_QUA` |

Kết quả: người của A thấy 1, 3, 5, 7, 8, 9; người của B thấy 2, 3, 4, 6, 10, 11, 12, 13; không gán trạm thấy 3. Tám cách viết sai phải đỏ: bỏ lần lượt từng vế trong bốn vế; đảo hai vế đầu; đảo hai vế cuối; tính máy chọn tay của `m`, rồi của `h`, ở mọi `state`.

## Tiêu chí đạt

| ID | Ca | Khẳng định | Bỏ gì để đỏ |
|---|---|---|---|
| T01-01 | `PERMISSIONS`, `M5_EMAIL_ERROR_CODES` | Bằng đúng danh sách, đúng thứ tự | – |
| T01-02 | Nâng CSDL có dữ liệu từ `0016` | Thư cũ còn nguyên, `version` 1; `COORD` có `email.handle`, không có `email_template.manage`; `ENG`, `TEAM_LEAD` không có quyền nào; `ADMIN` có cả hai qua `GET /me` | Bỏ `0018` |
| T01-03 | Chạy `0018` khi `COORD` đã được cấp tay `email.handle` | Không lỗi, một dòng | Bỏ `ON CONFLICT` |
| T01-04 | Check | CSDL từ chối: `manual_equipment_id` mà không có `manual_edit`; `manual_edit` mà không có `manual_edited_at`; `TU_CHOI_THU_CONG` mà không có `ignored_at`; `ignored_at` khi `reason` null; `version` 0. Chiều ngược: `manual_edited_at` mà không có `manual_edit`; `ignored_at` khi `reason` là `RE_FW`; `ignored_at` mà không có `ignored_note`; `ignored_note` mà không có `ignored_at` | Bỏ từng check; viết từng check thành một chiều |
| T01-05 | Schema từ chối | `received_from` sau `received_to`; ngày `2027-02-30`; khóa lạ; ghi chú chỉ có dấu cách; ghi chú 501 ký tự; khoảng chạy lại 367 ngày | Bỏ từng quy tắc |
| T01-06 | `received_from = received_to = 2026-12-21` | Nhận; đổi ra khoảng `[2026-12-20T17:00Z, 2026-12-21T17:00Z)` | Dùng giờ UTC |
| T01-07 | `process` hai lần, cách 1 giờ (đồng hồ giả); `markExhausted`; `ingest` ra `BO_QUA` | `first_processed_at` giữ mốc đầu; có giá trị; có giá trị | Ghi thẳng `now` |
| T01-08 | `GET /audit?entity=email_message`: dòng của thư ở trạm A, ở trạm B, chưa khớp máy. Người xem: `COORD` của A; `COORD` "Tất cả trạm"; vai trò có `audit.view`, "Tất cả trạm", không có `email.handle` | Đúng **tập id dòng nhật ký** và đúng `total`: A và chưa khớp; cả ba; rỗng, `total` 0 | Chỉ che giá trị; lọc sau khi đếm; bỏ từng vế |
| T01-09 | `GET /audit` với dòng `email_template` | `COORD`: `'***'`; vai trò tự tạo có `email_template.manage` mà không có `customer.manage`: thấy | Giữ điều kiện cũ |
| T01-11 | Máy hiệu lực và `visibleCondition` với 13 thư ở bảng trên, schema thật | Đúng tập id viết sẵn cho A, B, không gán trạm | Tám cách viết sai ở trên |
| T01-12 | `translateApiError` với từng mã của `M5_EMAIL_ERROR_CODES`, vi và en | Ra câu của mã, không phải `errors:UNKNOWN` | Bỏ mã khỏi `KNOWN_ERROR_CODES` |
| T01-10 | Màn Vai trò, Nhật ký | Hai quyền và hai loại đối tượng có nhãn, vi và en | Thiếu khóa |

## Bẫy

- Check có vế null: viết bằng `IS NULL`, `IS NOT NULL`, `IS NOT DISTINCT FROM`; `NULL = 'x'` cho ra null và check vẫn cho qua.
- Quyền mới không tự có ở `COORD` trong các kiểm thử tự dựng vai trò. Không nới kiểm thử cũ, chỉ cập nhật danh sách.

## Bằng chứng trong PR

Dòng `FAIL` của T01-02 đến 09, 11, 12; nội dung `0017`, `0018`; kết quả job `api-postgres`.
