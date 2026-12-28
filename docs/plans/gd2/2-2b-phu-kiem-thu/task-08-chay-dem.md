# Task 08 – Chạy đêm nhiều trình duyệt, trợ năng (khung)

**Đọc trước:** [phần chung](README.md); đặc tả 11.7, 11.8. Làm đầu GĐ3. Đụng `.github/`: chủ dự án duyệt.

- Một workflow chạy đêm và khi mở PR `dev → main`: khoảng 10–15 ca gắn thẻ `@smoke` trên WebKit và Firefox. PR thường chỉ chạy Chromium.
- WebKit trên Linux không phải Safari trên iPhone: vẫn thử tay trên máy thật trước khi chạy chính thức.
- Helper trong `apps/web/e2e/helpers.ts`: mọi điều khiển đang hiện có tên đọc được, hộp thoại giữ và trả tiêu điểm. Không thêm thư viện.
- Chia đôi `e2e:real` khi p95 job `web` vượt 15 phút qua 20 lần chạy; mỗi phần có máy chủ và CSDL riêng, giữ `workers: 1`.
