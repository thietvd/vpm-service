# Task 09 – Lịch làm việc theo phạm vi trạm

**Đọc trước:** [phần chung](README.md); đặc tả 3.2, FR-M4-03, D36, D37, D50; `calendars.service.ts`, `stations.service.ts` (mẫu kiểm phạm vi).

**Chốt 28/12/2026:** người có `sla.manage` mà không có tất cả trạm chỉ sửa được lịch của trạm mình. Hiện mã cho sửa mọi lịch; mặc định chỉ `ADMIN` có quyền này nên chưa ai bị ảnh hưởng.

## Hợp đồng riêng
"Trong phạm vi": `station_id` của lịch thuộc trạm được gán hoặc trạm con (D37).

| Lịch | Xem | Tạo, sửa giờ, sửa ngày lễ |
|---|---|---|
| Có trạm, trong phạm vi | Có | Có |
| Có trạm, ngoài phạm vi | 404, không hiện trong danh sách | 404; `POST` với trạm ngoài phạm vi: như trạm không tồn tại |
| Không có trạm (lịch khách hàng, lịch mặc định) | Có, vì trạm vẫn dùng lịch này theo D50 | 403 `FORBIDDEN`; chỉ người có tất cả trạm |

Hai dòng "không có trạm" là đề xuất của trưởng nhóm, **chờ chủ dự án xác nhận** khi duyệt kế hoạch này.

## Phạm vi
`calendars.service.ts`, `calendars.controller.ts`, màn `SLA-02` (ẩn nút sửa ở lịch không được sửa), đặc tả 3.2 và FR-M4-03, kiểm thử. Phạm vi kiểm trong giao dịch, giữ khóa chung cây trạm như các lệnh ghi ở #259.

## Tiêu chí đạt

| ID | Ca | Bỏ gì để đỏ |
|---|---|---|
| T09-01 | Từng ô của bảng, với vai trò tự tạo ở trạm cha, trạm con, trạm khác, không có trạm | Bỏ `inScope` ở từng hàm |
| T09-02 | `ADMIN` và vai trò có tất cả trạm: như cũ | – |
| T09-03 | Ngoài phạm vi và không tồn tại trả cùng một phản hồi | Trả 403 thay 404 |
| T09-04 | PostgreSQL: trạm bị thu trong lúc đang lưu | Kiểm phạm vi ngoài giao dịch |
| T09-05 | Web: lịch chỉ xem không có nút sửa; mất trạm khi hộp đang mở thì đóng hộp | – |
