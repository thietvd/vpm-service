# Task 04 – Nhập Excel cùng lúc không tạo trùng liên hệ, chi nhánh

**Đọc trước:** [phần chung](README.md); đặc tả FR-M3-03, D52, D54; `apps/api/src/modules/m3-equipment/equipment-import.service.ts` (`importContacts`, chỗ tự tạo chi nhánh), `apps/api/src/db/pg-utils.ts`.

**Hiện trạng (đọc mã, chưa tái hiện):** `importContacts` khóa các dòng `equipment` trong tệp rồi tìm liên hệ theo khách hàng. Hai tệp có máy khác nhau của cùng khách hàng, cùng một liên hệ mới, có thể cùng thấy "chưa có" và cùng tạo. Lần nhập sau gặp hai liên hệ giống nhau nên báo `REF_AMBIGUOUS`. Tự tạo chi nhánh (`create_missing_branches`) có cùng dạng.

## Phạm vi
`equipment-import.service.ts`, `pg-utils.ts` (thêm một mã khóa), `apps/api/test/m3/import-writer-verification.e2e.test.ts`.

Không làm: ràng buộc duy nhất ở CSDL (tạo tay vẫn được phép trùng tên); dọn dữ liệu trùng cũ; đổi mã lỗi hay API.

## Các bước
1. Viết T04-01, T04-02 trước, chạy trên PostgreSQL. **Không tái hiện được thì dừng, báo trưởng nhóm**, giữ ca kiểm.
2. Thêm `ADVISORY_LOCKS.M2_IMPORT_CUSTOMER_NS: 3001`. Khi ghi thật, sau khi khóa các dòng `equipment` và **trước khi** đọc liên hệ hoặc chi nhánh hiện có, lấy `[3001, customer_id]` theo `customer_id` tăng dần. `importEquipment` chỉ lấy khi `create_missing_branches`.
3. `dry_run` không lấy khóa.

## Tiêu chí đạt

| ID | Ca | Khẳng định | Bỏ gì để đỏ |
|---|---|---|---|
| T04-01 | PostgreSQL: hai lần `import-contacts` xen kẽ, hai máy của một khách hàng, cùng liên hệ mới | Cả hai 200; đúng một liên hệ, gắn cả hai máy; lần thứ ba không báo `REF_AMBIGUOUS` | Bỏ khóa mới |
| T04-02 | PostgreSQL: hai lần `import` với `create_missing_branches`, cùng chi nhánh mới | Đúng một chi nhánh | Bỏ khóa mới |
| T04-03 | Hai tệp có khách hàng A, B theo thứ tự ngược nhau | Không khóa chết, cả hai xong | Bỏ sắp thứ tự |
| T04-04 | Khóa khách hàng bị giữ quá hạn | 429 `LOCK_TIMEOUT`, không ghi gì | – |
| T04-05 | `dry_run` khi khóa đang bị giữ | Trả kết quả ngay | Lấy khóa cả khi `dry_run` |

**Bẫy:** đọc liên hệ trước khi có khóa thì khóa vô ích. Kiểm lại thứ tự khóa với `PUT /customers/:id/contacts/:contactId` và sửa chi nhánh: chúng khóa dòng, không lấy khóa mới, nên không được khóa dòng khách hàng trong lúc giữ khóa này.
