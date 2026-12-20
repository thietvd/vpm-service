# Thiết kế giao diện

Khi thiết kế giao diện của một giai đoạn, thêm theo cấu trúc sau:

- `DESIGN.md` – hệ thống giao diện (màu, chữ, bo góc, khoảng cách, thành phần) theo [định dạng DESIGN.md](https://github.com/google-labs-code/design.md) của Google (đang ở bản alpha). Cấu hình giao diện trong code sinh từ file này, không ghi giá trị ở hai nơi.
- `man-hinh/<mã>-<tên>.md` – mỗi màn hình một file, tên theo mã màn hình ở [đặc tả](../../dac-ta-he-thong-vpm.md) mục 8 và 10.2 (ví dụ `em-01-hop-thu.md`). Chỉ ghi phần thiết kế: bố cục, trạng thái rỗng/đang tải/lỗi, hiển thị trên điện thoại. Quyền và chức năng trỏ về mã FR trong đặc tả, không chép lại.
- `anh/` – ảnh mockup, wireframe (`.png`, `.svg`). Ảnh phải nằm trong kho để mọi agent đọc được; không chỉ để link công cụ thiết kế.

Chỉ thiết kế màn hình của giai đoạn sắp làm.

| Tài liệu | Nội dung | Trạng thái |
|---|---|---|
| [ung-dung-web.md](ung-dung-web.md) | Ứng dụng web `apps/web`: quy ước chung (công nghệ, nhận diện, `DESIGN.md`, giả lập API) và bản mẫu dữ liệu tự dựng cho ban giám đốc (đợt 1.3) | Chủ dự án duyệt hướng 14/12/2026 |
| [DESIGN.md](DESIGN.md) | Hệ thống giao diện: màu (kể cả 11 trạng thái ticket, biểu đồ), chữ, khoảng cách, bo góc, thành phần; theme `apps/web` sinh từ khối YAML đầu tệp. Kiểm bằng `pnpm design:lint` | Đợt 1.3 Task 0, 14/12/2026 |
| [khung-crud.md](khung-crud.md) | Khung màn quản trị dùng chung: phiên sẵn sàng, đọc và ghi có phạm vi (K7), ánh xạ lỗi về ô, thành phần vỏ danh sách và hộp sửa, trợ giúp kiểm thử. Áp dụng từ Task 7B đợt 1.4 | Chủ dự án duyệt hướng 20/12/2026 |
