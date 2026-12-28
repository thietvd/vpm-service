# Task 09 – Lịch làm việc theo phạm vi trạm

**Đọc trước:** [phần chung](README.md); đặc tả 3.2, FR-M4-03, D36, D37, D50; `calendars.service.ts`, `stations.service.ts` (mẫu kiểm phạm vi).

**Chốt 28/12/2026:** người có `sla.manage` mà không có tất cả trạm chỉ sửa được lịch của trạm mình. Hiện mã cho sửa mọi lịch; mặc định chỉ `ADMIN` có quyền này nên chưa ai bị ảnh hưởng.

Chủ dự án chốt thêm cùng ngày: lịch không gắn trạm (lịch khách hàng, lịch mặc định) và lịch của trạm cha thì người theo trạm được xem, không được sửa.

## Hợp đồng riêng
Người có tất cả trạm: như cũ. Người theo trạm, với "trạm mình" là trạm được gán và mọi trạm con (D37):

| Lịch | Xem | Tạo, sửa giờ, sửa ngày lễ |
|---|---|---|
| Của trạm mình | Có | Có |
| Của trạm cha, lên tới gốc | Có, vì trạm mình có thể đang dùng lịch này (D50) | 403 `FORBIDDEN` |
| Không gắn trạm (lịch khách hàng, lịch mặc định) | Có, cùng lý do | 403 `FORBIDDEN` |
| Của trạm khác | 404, không có trong danh sách | 404, giống hệt trạm hoặc lịch không tồn tại |

`WorkCalendarDto` thêm `can_edit: boolean` do máy chủ tính; web chỉ dựa vào đó. `CalendarsService.resolve` (chọn lịch để tính SLA) không lọc theo người gọi.

| API (`apps/api/src/modules/m4-sla-config/calendars.controller.ts`) | Kiểm phạm vi |
|---|---|
| `GET /sla/calendars` | Trong giao dịch chỉ đọc sẵn có: kiểm lại `sla.manage`, đọc `scopeService.forUser(userId, tx)`, lọc. Không gọi `verifyWriterInTx` (khóa dòng trong giao dịch chỉ đọc sẽ lỗi) |
| `GET /sla/calendars/:id`, `GET /sla/holidays?calendar_id=` | Như trên; không được xem thì 404, kể cả id của phiên bản cũ |
| `POST /sla/calendars` | Sau `verifyWriterInTx`: `station_id` rỗng → 403 trước mọi kiểm tra khác; trạm cha → 403; trạm khác hoặc không tồn tại → cùng một 404. Rồi mới kiểm khách hàng và trùng lịch |
| `PUT /sla/calendars/:id` | Kiểm lịch ngay sau khi đọc (404 hoặc 403), trước kiểm nội dung và phiên bản. `station_id` gửi lên trỏ tới trạm khác hoặc không tồn tại → cùng một 404, trước lỗi 400 đổi phạm vi |
| `PUT /sla/holidays` | Kiểm lịch ngay sau khi đọc, trước kiểm phiên bản |

**Màn `SLA-02`**
- `can_edit` sai thì không có hai nút sửa trên dòng. `ResponsiveRecordAction` thêm `hidden?: (record) => boolean`; dòng không còn nút nào thì thẻ trên điện thoại không để lại vạch ngăn.
- Hộp tạo lịch: người theo trạm không có lựa chọn "Khách hàng" (lịch không gắn trạm); ô trạm chỉ liệt kê trạm mình. Không được gán trạm nào thì không có nút Tạo lịch.
- Đang mở hộp mà mất quyền sửa thì đóng hộp và báo như khi mất quyền, trong ba trường hợp: `/me` đổi phạm vi; danh sách tải lại không còn lịch đó hoặc `can_edit` thành sai; lưu nhận 403 hoặc 404. Trường hợp cuối tải lại cả danh sách và `/me`.

## Phạm vi
`calendars.service.ts`, `calendars.controller.ts`, `WorkCalendarDto` ở `packages/shared`; `CalendarsPage.tsx`, `CalendarFormModal.tsx`, `ResponsiveRecords.tsx`; đặc tả 3.2, FR-M4-03, mục 8 (`SLA-02`), 9.2; `docs/thiet-ke/m4-sla-lich.md`; kiểm thử.

## Tiêu chí đạt

| ID | Ca | Bỏ gì để đỏ |
|---|---|---|
| T09-01 | Từng ô của bảng phạm vi qua cả sáu API, với vai trò tự tạo ở trạm cha, trạm con, trạm khác, không có trạm | Bỏ kiểm phạm vi ở từng hàm, mỗi lần một hàm |
| T09-02 | `[Hồi quy]` `ADMIN` và vai trò có tất cả trạm: như cũ. `resolve` cho cùng kết quả | – |
| T09-03 | Lịch hoặc trạm khác trạm mình và không tồn tại trả cùng một phản hồi, kể cả khi gửi kèm phiên bản cũ hoặc nội dung sai | Kiểm phiên bản trước phạm vi |
| T09-04 | PostgreSQL: trạm bị thu trong lúc đang lưu thì không ghi gì | Đọc phạm vi ngoài giao dịch |
| T09-05 | Web: lịch chỉ xem không có nút sửa; hộp tạo đúng lựa chọn | Bỏ `hidden`; bỏ lọc trạm |
| T09-06 | Web: đóng hộp ở từng trường hợp trong ba trường hợp trên | Bỏ từng điều kiện đóng |
