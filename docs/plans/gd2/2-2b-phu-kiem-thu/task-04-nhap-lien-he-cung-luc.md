# Task 04 – Nhập Excel cùng lúc không tạo trùng liên hệ, chi nhánh

**Đọc trước:** [phần chung](README.md); đặc tả FR-M3-03, D52, D54; `apps/api/src/modules/m3-equipment/equipment-import.service.ts` (`importContacts`, chỗ tự tạo chi nhánh), `apps/api/src/db/pg-utils.ts`.

**Hiện trạng (đọc mã, chưa tái hiện):** `importContacts` khóa các dòng `equipment` trong tệp rồi tìm liên hệ theo khách hàng. Hai tệp có máy khác nhau của cùng khách hàng, cùng một liên hệ mới, có thể cùng thấy "chưa có" và cùng tạo. Lần nhập sau gặp hai liên hệ giống nhau nên báo `REF_AMBIGUOUS`. Tự tạo chi nhánh (`create_missing_branches`) có cùng dạng.

## Phạm vi
`equipment-import.service.ts`, `pg-utils.ts` (thêm một mã khóa), `apps/api/test/m3/import-writer-verification.e2e.test.ts`.

Không làm: ràng buộc duy nhất ở CSDL (tạo tay vẫn được phép trùng tên); dọn dữ liệu trùng cũ; đổi mã lỗi hay API.

## Các bước
1. Viết T04-01, T04-02 trước, chạy trên PostgreSQL. **Không tái hiện được thì dừng, báo trưởng nhóm**, giữ ca kiểm.
2. Thêm `ADVISORY_LOCKS.M2_IMPORT_CUSTOMER_NS: 3001`. Khi ghi thật, lấy `[3001, customer_id]` theo `customer_id` tăng dần, tại:

   | Hàm | Tập khách hàng | Lấy khóa ngay trước |
   |---|---|---|
   | `importContacts` | `customerIds`, từ các máy đã khóa `FOR UPDATE` | `contactsService.findAllByCustomerIds` |
   | `importEquipment`, chỉ khi `create_missing_branches` | `referencedCustomerIds`, tra từ cột khách hàng của tệp | `branchesService.findAllByCustomerIds` |

   Không lấy khách hàng từ `existingEqRows`: máy mới không có ở đó, còn máy đổi khách hàng thì sai khách.
3. `dry_run` không lấy khóa.

## Tiêu chí đạt

| ID | Ca | Khẳng định | Bỏ gì để đỏ |
|---|---|---|---|
| T04-01 | PostgreSQL: hai lần `import-contacts` xen kẽ, hai máy của một khách hàng, cùng liên hệ mới | Cả hai 200; đúng một liên hệ, gắn cả hai máy; lần thứ ba không báo `REF_AMBIGUOUS` | Bỏ khóa mới ở `importContacts` |
| T04-02 | PostgreSQL: hai lần `import` với `create_missing_branches`, hai máy **mới**, cùng chi nhánh mới | Cả hai 200 với `errors` rỗng, `created` 1, `imported_rows` 1; đúng một chi nhánh, cả hai máy trỏ tới nó | Bỏ khóa mới ở `importEquipment` |
| T04-03 | PostgreSQL: hai lần `import` với `create_missing_branches`, máy đều mới, số S/N không trùng; tệp 1 có khách A rồi B, tệp 2 có B rồi A | Không khóa chết, cả hai xong | Bỏ sắp thứ tự |
| T04-04 | Khóa khách hàng bị giữ quá hạn | 429 `RATE_LIMITED`, `details.reason` là `LOCK_TIMEOUT`; không ghi gì | – |
| T04-05 | `dry_run` khi khóa đang bị giữ | Trả kết quả ngay | Lấy khóa cả khi `dry_run` |
| T04-06 | `[Hồi quy]` PostgreSQL: `import` đổi khách hàng của máy từ A sang B, cùng lúc `import-contacts` gắn liên hệ cho máy đó | Hoặc lần đổi báo `EQUIPMENT_HAS_CONTACTS`, hoặc liên hệ thuộc B; máy và liên hệ không lệch khách hàng | – |

**Bẫy:**
- Mỗi lệnh ghi khóa dòng `user_session` của người gọi trước tiên. Hai yêu cầu cùng phiên sẽ tự xếp hàng, lỗi không hiện và ca xanh giả: dùng **hai phiên khác nhau** (`loginFresh`).
- Không dựa vào `Promise.all` để có xen kẽ. T04-01, T04-02: bọc `findAllByCustomerIds` để lần nhập 1 dừng ngay sau khi đọc. Lần nhập 2 chạy tới khi đọc xong (mã cũ) hoặc đang chờ khóa (mã mới, thấy bằng `waitForBlockedByPid`), rồi mới cho lần 1 đi tiếp. T04-03: lần 1 dừng khi đã có khóa của A; chờ tới khi lần 2 bị lần 1 chặn rồi mới cho lần 1 đi tiếp. Bỏ sắp thứ tự thì lần 2 đang giữ B và chờ A, tạo vòng chờ. Không dùng `import-contacts` cho ca này: nó lấy khách hàng theo id máy, đảo dòng Excel không đổi thứ tự.
- T04-04: không dùng `runLockTimeoutRace` (nó bỏ qua khóa tư vấn). Dùng `waitForBlockedByPid`, hạn quan sát dài hơn `lock_timeout` 5 giây.
- Kiểm lại thứ tự khóa với `PUT /customers/:id/contacts/:contactId` và sửa chi nhánh: chúng khóa dòng, không lấy khóa mới, nên không được khóa dòng khách hàng trong lúc giữ khóa này.
