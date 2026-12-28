# Task 07 – Đo độ phủ mã, kiểm theo tính chất (khung)

**Đọc trước:** [phần chung](README.md); `AGENTS.md` mục 3 (tra thư viện).

- Tra và ghi vào đây trước khi giao: bản `@vitest/coverage-v8` khớp Vitest của kho, `fast-check`; giấy phép, lỗ hổng, dung lượng, thời gian CI đo thật.
- Đo dòng và nhánh từng gói, in vào log job `check`. **Hai tuần đầu chỉ báo cáo.** Sau đó trưởng nhóm đề xuất ngưỡng nhánh cho `packages/*` và mã mới theo số đo.
- Kiểm theo tính chất cho hàm thuần: `sla-engine` (giờ làm việc cộng được theo đoạn, không âm, không tăng ngoài giờ), chuỗi INC của `email-parser` (đổi thứ tự thư đến không đổi kết quả cuối), `ticket-rules` (mọi cặp trạng thái đều có kết luận). Dữ liệu sinh chỉ dùng `example.com` và số tự dựng.
- Danh sách nhánh chưa ca nào chạy qua ở `apps/api/src/modules/**` chuyển thành `gap` của Task 06.
