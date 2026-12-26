# M3 – Thiết bị, tra cứu theo mã, liên hệ và cấu hình module

Yêu cầu: đặc tả mục 5.3, 5.3.1, 6.3, 3.3, 9.2; D3, D46–D49, D52–D54. Mã: `apps/api/src/modules/m3-equipment/`, kiểu dùng chung ở `packages/shared/src/{equipment.ts,schemas/equipment.ts}`. Rà với mã ngày 26/12/2026 (`67f1a54`). Lấy từ kế hoạch đợt 1.2, Task 7 và 8.

## 1. Dữ liệu

Cột theo đặc tả 6.3.

| Bảng | Ràng buộc |
|---|---|
| `equipment` | `serial_no` duy nhất, bắt buộc. `customer_id`, `station_id`, `equipment_type` bắt buộc. `terminal_no`, `equipment_status`, `branch_id`, `sla_level_id` cho phép `NULL` (D47, D48). **`terminal_no` không duy nhất**, nên tra mã có thể ra nhiều máy. Có `version` |
| `equipment_module` | Cây qua `parent_id`, nút cha phải cùng máy (khóa ngoại kép). Nhập Excel luôn ghi một cấp (D53). Nhập lại thì đổi `id`, nên không module nào khác được giữ `equipment_module.id` |
| `equipment_contact` | Khóa chính `(equipment_id, contact_id)`. Không có thứ tự ưu tiên giữa các liên hệ |

**Dòng máy (D46):** `equipment_type` lưu mã model. Dòng máy là `parent_code` của mã model trong danh mục `EQUIPMENT_TYPE`, có thể trống. Không lưu trên `equipment`, không suy từ `distributor`.

## 2. Quy tắc ghi

Thứ tự kiểm khi tạo, sửa một máy:

1. Người gửi ô giá hoặc mật khẩu BIOS mà không có quyền xem → `403 FORBIDDEN`.
2. Sửa: máy không có hoặc ngoài phạm vi trạm → `404`; lệch `base_version` → `409 STALE_VERSION`.
3. `station_id` mới không có hoặc ngoài phạm vi → `404` (một mã, không lộ trạm có tồn tại).
4. `customer_id` không có → `422 CUSTOMER_NOT_FOUND`. Đổi khách hàng khi máy còn gắn liên hệ → `422 EQUIPMENT_HAS_CONTACTS`.
5. `branch_id` khác khách hàng → `422 BRANCH_NOT_OF_CUSTOMER`.
6. Gán mới mức SLA không có hoặc đã ngừng → `422 SLA_LEVEL_INVALID`; giữ nguyên mức đã ngừng đang gắn thì cho qua (#166).
7. Mã danh mục kiểm bằng `CatalogService.assertCode`, lưu mã chuẩn; máy cũ giữ được mã đã ngừng.
8. `serial_no` trùng → `409 CONFLICT`.

- Ô giá hoặc `bios_password` không gửi thì giữ nguyên. Ô giá gửi `null` mới xóa; `bios_password` gửi `null` hoặc chuỗi rỗng đều xóa. Mật khẩu BIOS mã hóa bằng `encryptSecret`, giữ nguyên từng ký tự.
- Nhật ký của module và liên hệ theo máy: `entity_id` luôn là **id máy**.
- Nhập Excel: quy tắc nghiệp vụ ở FR-M3-03, D52–D54. Hợp đồng từng cột và cách đếm kết quả giữ ở [kế hoạch đợt 1.2, Task 8](../plans/gd1/1-2-nen-tang-api.md) vì đã xong và không module nào khác dùng.

## 3. Tra cứu thiết bị theo mã

`EquipmentLookupService.lookup(noType, code, scope?, tx?)` → `{ result, items }`

- `noType`: `1` = S/N, `2` = Terminal No.; giá trị khác → `400 VALIDATION_FAILED`.
- `code` qua `normalizeText`, rồi so **chuỗi chính xác**: giữ số 0 đầu, không ép số.
- **Không truyền `scope` là tra toàn hệ thống**: dành cho bộ đọc thư. API cho người dùng luôn phải truyền `scope`.
- Có `tx` thì chạy trên `tx` (không mở giao dịch lồng); không truyền `tx` thì tự mở giao dịch chỉ đọc.

| Kết quả | Khi |
|---|---|
| `KHONG_TIM_THAY` | Mã rỗng, không có máy, hoặc người gọi không có trạm nào |
| `TIM_THAY` | Đúng một máy, `equipment_status` thuộc `IN_USE_STATUSES` (chỉ `IN_USE`) |
| `KHONG_CON_SU_DUNG` | Đúng một máy, trạng thái khác hoặc trống |
| `NHIEU_KET_QUA` | Từ hai máy trở lên, cùng hay khác khách hàng |

- `items` tối đa 50 máy (`LOOKUP_MAX_ITEMS`), xếp theo `serial_no`.
- `LookupItem` chỉ gồm: `equipment_id`, `serial_no`, `terminal_no`, `customer {id, name}`, `branch {id, name, address} | null`, `equipment_type`, `model`, `station {id, name}`, `equipment_status`, `warranty_start`, `warranty_end`, `sla_level {id, name} | null`. Không bao giờ có giá, mật khẩu BIOS hay dòng máy.

## 4. Hàm cho module khác

`M3Module` xuất `EquipmentService`, `EquipmentLookupService`, `EquipmentImportService`, `EquipmentExportService`. Các hàm đọc của `EquipmentService` dành cho người dùng đều đòi người gọi (`caller` hoặc `callerUserId`) để lọc phạm vi trạm; ngoại lệ duy nhất là `getSystemProfile(equipmentId, tx)` không kiểm người gọi và **chỉ dùng cho tiến trình nền**.

## 5. Hàm cho tiến trình nền (GĐ2)

| Bộ đọc thư cần | Hàm đã có |
|---|---|
| Danh bạ của máy làm liên hệ dự phòng (FR-M5-06) và dòng máy để lọc, thống kê chạy thử theo CRS, VTM, CDM | `EquipmentService.getSystemProfile(equipmentId, tx)` → `{ equipment_line, contacts }`: **chỉ dùng cho tiến trình nền** (không kiểm người dùng và phạm vi trạm). `contacts` xếp theo `id` (lấy người đầu tiên có SĐT hợp lệ theo D59; thứ tự ưu tiên làm sau). `equipment_line` suy từ `equipment_type` qua `CatalogService.listInTx(tx, 'EQUIPMENT_TYPE', true)` không phân biệt hoa thường, không biết thì `null` (không thêm vào `LookupItem`). Không có máy → `404 NOT_FOUND` |
| Tra máy trong lúc xử lý thư | `EquipmentLookupService.lookup(noType, code, scope?, tx?)`: có `tx` thì chạy trên `tx` (không mở giao dịch lồng, tránh treo trên PGlite); không truyền `tx` thì tự mở giao dịch chỉ đọc như cũ |
