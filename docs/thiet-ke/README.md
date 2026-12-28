# Thiết kế chi tiết

Mỗi module một file, luôn là bản mới nhất (giai đoạn sau sửa tiếp trên cùng file, không tạo bản thiết kế thứ hai). Yêu cầu gốc ở [đặc tả hệ thống](../dac-ta-he-thong-vpm.md); khi thiết kế khác đặc tả, đặc tả là chuẩn.

Thêm tài liệu mới: đặt file `<module>.md` trong thư mục này và thêm một dòng vào bảng dưới.

| Tài liệu | Phạm vi | Trạng thái |
|---|---|---|
| [kien-truc.md](kien-truc.md) | Kiến trúc toàn hệ thống: thành phần, luồng chính, bản đồ mã M1–M11, ranh giới | Bản đầu; điểm mở 1, 5–8 chốt ở kế hoạch đợt 1.2 |
| [bo-doc-email.md](bo-doc-email.md) | Bộ đọc email tự tạo ticket – M5, đặc tả mục 5.5.2 | Khớp mã đợt 2.1, 2.2 ngày 28/12/2026 (đường ống, API, màn hình); kết nối hộp thư chưa có mã; đã cập nhật theo D63, D65, D67; còn 5 điểm chờ chốt trước GĐ3 ở §17 (R6, R7, R9–R11) |
| [m2-khach-hang.md](m2-khach-hang.md) | M2 – khách hàng, chi nhánh, liên hệ, cấu hình khách hàng; hàm cho module khác | Khớp mã ngày 26/12/2026 |
| [m3-thiet-bi.md](m3-thiet-bi.md) | M3 – thiết bị, tra cứu theo mã, liên hệ và module theo máy | Khớp mã ngày 26/12/2026 |
| [m4-sla-lich.md](m4-sla-lich.md) | M4 – mức SLA, chọn lịch làm việc, phiên bản cấu hình | Khớp mã ngày 26/12/2026 |
| [giao-dien/](giao-dien/README.md) | Giao diện chung và từng màn hình | Có thiết kế ứng dụng web (`ung-dung-web.md`); `DESIGN.md` viết ở đợt 1.3 Task 0 |
