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
| `PUT /sla/calendars/:id` | Kiểm lịch ngay sau khi đọc (404 hoặc 403), trước kiểm đổi phạm vi và phiên bản. `station_id` gửi lên trỏ tới trạm khác hoặc không tồn tại → cùng một 404, trước lỗi 400 đổi phạm vi |
| `PUT /sla/holidays` | Kiểm lịch ngay sau khi đọc, trước kiểm phiên bản |

Dữ liệu sai cấu trúc (thiếu trường, giờ kết thúc trước giờ bắt đầu) vẫn bị `ZodValidationPipe` trả 400 trước giao dịch, như cũ; không lộ gì vì chưa truy vấn lịch hay trạm theo dữ liệu gửi lên.

**Màn `SLA-02`**
- `can_edit` sai thì không có hai nút sửa trên dòng. `ResponsiveRecordAction` thêm `hidden?: (record) => boolean`; dòng không còn nút nào thì thẻ trên điện thoại không để lại vạch ngăn.
- Hộp tạo lịch: người theo trạm không có lựa chọn "Khách hàng" (lịch không gắn trạm); ô trạm giữ nguyên, vì `GET /stations` đã chỉ trả trạm mình. Không được gán trạm nào thì không có nút Tạo lịch.
- Lịch của trạm cha: tên trạm không có trong `GET /stations`, hiện khóa dịch mới "Trạm cấp trên" / "Parent station" khi `can_edit` sai. Giữ câu dự phòng `sla:calendars.stationOutOfScope` cho trường hợp khác (ca 11-19.2). API không trả tên trạm cha.
- Đang mở hộp mà danh sách mới cho `can_edit` sai: giữ nháp, khóa Lưu và báo, đúng như khi lịch không còn trong danh sách (ca 11-11). `/me` đổi phạm vi: đóng hộp, cơ chế `scopeGenAtRender` sẵn có. Lưu nhận 403 hoặc 404: giữ hộp như ca 11-13.3, và tải lại danh sách.

## Phạm vi
`calendars.service.ts`, `calendars.controller.ts`, `WorkCalendarDto` ở `packages/shared`; `CalendarsPage.tsx`, `CalendarFormModal.tsx`, `ResponsiveRecords.tsx`, `i18n/{vi,en}/sla.json`; đặc tả 3.2, FR-M4-03, mục 8 (`SLA-02`), 9.2; `docs/thiet-ke/m4-sla-lich.md`; kiểm thử.

## Tiêu chí đạt

| ID | Ca | Bỏ gì để đỏ |
|---|---|---|
| T09-01 | Từng ô của bảng phạm vi qua cả sáu API, với vai trò tự tạo ở trạm cha, trạm con, trạm khác, không có trạm | Bỏ kiểm phạm vi ở từng hàm, mỗi lần một hàm |
| T09-02 | `[Hồi quy]` `ADMIN` và vai trò có tất cả trạm: như cũ. `resolve` cho cùng kết quả | – |
| T09-03 | Lịch hoặc trạm "khác" và không tồn tại trả cùng một 404, kể cả khi gửi `base_version` cũ hoặc đổi phạm vi; dữ liệu gửi lên đúng cấu trúc | Kiểm phiên bản trước phạm vi; kiểm đổi phạm vi trước trạm |
| T09-04 | PostgreSQL, `runRevokeFirstRace`: giao dịch thu trạm khóa dòng người dùng, xóa gán trạm, chưa commit; lệnh lưu đang chờ thì commit → 404, không thêm phiên bản lịch hay nhật ký | Đọc phạm vi trước giao dịch |
| T09-05 | Web: lịch chỉ xem không có nút sửa; hộp tạo không có lựa chọn "Khách hàng"; không có trạm thì không có nút Tạo lịch; lịch trạm cha hiện "Trạm cấp trên" | Bỏ `hidden`; bỏ từng điều kiện ẩn |
| T09-06 | Web: `can_edit` thành sai khi hộp đang mở thì khóa Lưu, giữ nháp; lưu nhận 403, 404 thì tải lại danh sách | Bỏ kiểm `can_edit` ở hộp đang mở; bỏ tải lại |
| T09-07 | `[Hồi quy]` Các ca 11-11, 11-13.3 của hai hộp thoại và 11-19.2 không phải sửa | – |
