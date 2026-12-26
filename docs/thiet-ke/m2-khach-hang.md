# M2 – Khách hàng, chi nhánh, liên hệ và cấu hình khách hàng

Yêu cầu: đặc tả mục 5.2, 6.2, 6.4 (`customer_config`), 3.3, 9.2; D9, D10, D25, D40, D52, D54. Mã: `apps/api/src/modules/m2-customers/`, kiểu dùng chung ở `packages/shared/src/schemas/customers.ts`. Rà với mã ngày 26/12/2026 (`67f1a54`). Lấy từ kế hoạch đợt 1.2, Task 5 và 8.

## 1. Dữ liệu

Cột theo đặc tả 6.2, 6.4. Phần dưới chỉ ghi ràng buộc đáng nhớ.

| Bảng | Ràng buộc |
|---|---|
| `customer` | Bắt buộc `name`, `register_address`. `level`: `VIP`, `MEDIUM`, `NORMAL` hoặc `NULL`. Không có trường tài khoản ngân hàng (D25) |
| `branch` | Bắt buộc `customer_id`, `name`. `type` là mã `BRANCH_TYPE` hoặc `NULL` (D54). Tọa độ `numeric(9,6)`, trong ±90/±180 |
| `contact` | Bắt buộc `customer_id`, `name`, `gender`, `mobile_phone` |
| `customer_config` | Khóa chính `customer_id`; `bank_notify_config`, `d10_review_rules` kiểu `jsonb`. Không có `signature_stage` (đã bỏ, D7) |

- Cả bốn bảng có `version` ≥ 1. `PUT` gửi `base_version`, lệch thì `409 STALE_VERSION` (đặc tả 6.2).
- Mọi trường chữ qua `normalizeText` (`@vpm/shared`) trước khi kiểm bắt buộc và lưu: NFC, cắt khoảng trắng, bỏ dấu `'` đứng đầu, rỗng thành `null` (FR-M2-05).

## 2. Cấu hình khách hàng

- Khách hàng chưa lưu cấu hình thì `GET` trả mặc định: không người nhận, 7 sự kiện đều tắt, `d10_review_rules` = `DEFAULT_REVIEW_RULES` của `@vpm/email-parser`, `is_default: true`, `version: null`. Lần `PUT` đầu gửi `base_version: null`.
- `to`, `cc` tối đa 20 địa chỉ mỗi danh sách. `d10_review_rules` tối đa 50 quy tắc `{ match: 'prefix' | 'contains', pattern }`, `pattern` 1–200 ký tự.
- `customer_config` là **nơi lưu duy nhất** của quy tắc D10; bộ đọc thư không chép sang `email_template`.
- Đọc và ghi đều cần `customer.manage`. Người khác xem nhật ký thấy dòng `customer_config` bị che `***`.

## 3. Hàm cho module khác

Module khác gọi qua service, không đọc thẳng bảng. Tham số `tx` để dùng chung giao dịch với người gọi, có thể bỏ trừ các hàm `*InTx`.

| Service | Hàm | Trả về |
|---|---|---|
| `CustomersService` | `exists(id, tx?)` | `boolean` |
| | `findSummariesByIds(ids, tx?)`, `findAllSummaries(tx?)` | `{ id, name }[]` |
| `BranchesService` | `belongsTo(branchId, customerId, tx?)`, `allBelongTo(branchIds, customerId, tx?)` | `boolean` |
| | `findSummariesByIds(ids, tx?)` | `{ id, name, address }[]` |
| | `findDetailsByIds(ids, tx?)`, `findAllByCustomerIds(customerIds, tx?)` | như trên, thêm `type` (và `customer_id`) |
| | `createInTx(tx, customerId, input, caller, opts?)` | `BranchDto`, ghi nhật ký trong `tx` |
| `ContactsService` | `belongTo(contactIds, customerId, tx?)` | `boolean` |
| | `findByIds(ids, tx?)` | `ContactDto[]` xếp theo `id` |
| | `findAllByCustomerIds(customerIds, tx?)` | `{ id, customer_id, name, mobile_phone }[]` |
| | `createInTx(tx, customerId, input, caller, opts?)` | `ContactDto`, ghi nhật ký trong `tx` |
| `CustomerConfigService` | `getByCustomer(customerId)` | `CustomerConfigDto`, hoặc `404 NOT_FOUND` |
| | `getReviewRulesInTx(customerId, tx)` | `ReviewRule[]` (chỉ cho tiến trình nền), hoặc `404 NOT_FOUND` |

Hai hàm `createInTx` không mở giao dịch riêng và **không kiểm quyền**: người gọi phải kiểm trước.

## 4. Hàm cho tiến trình nền (GĐ2)

- `CustomerConfigService.getReviewRulesInTx(customerId, tx)` → `ReviewRule[]`: đọc quy tắc D10 trong giao dịch `tx` đang mở của tiến trình nền; khách hàng chưa có cấu hình trả `DEFAULT_REVIEW_RULES`, khách hàng đã cấu hình mảng rỗng trả `[]`, không có khách hàng → `404 NOT_FOUND`. `getByCustomer` giữ nguyên hành vi (tự mở giao dịch chỉ đọc).
