# Kế hoạch theo giai đoạn

Mỗi giai đoạn một thư mục `gd<N>/`, mỗi đợt một file `<N>-<đợt>-<mô-tả>.md` (ví dụ `gd1/1-2-nen-tang-api.md`) để file tự xếp đúng thứ tự đợt; đợt xong vẫn giữ nguyên chỗ, chỉ đổi trạng thái trong bảng dưới. Mỗi task trong file là một issue GitHub (nhãn giai đoạn + độ khó). Tiến độ theo dõi trên issue, không đánh dấu trong file. Đặc tả là nguồn sự thật: khi đặc tả đổi, viết lại kế hoạch.

Cuối mỗi đợt, PR `dev → main` kèm báo cáo nghiệm thu gồm:

- Kết luận ĐẠT / CHƯA ĐẠT theo mục "Xong đợt khi" của kế hoạch, kèm kết quả lint, typecheck, kiểm thử.
- Hạn mức đã dùng: `agy usage` và hạn mức Codex lúc đầu và cuối đợt; tổng token các lượt soát chạy trên Claude.
- Độ chính xác người soát: theo từng người soát (reviewer, Codex, công cụ soát bảo mật), số lỗi báo ra chia thành đúng và đã sửa / sai / bỏ qua có lý do.
- Lỗi lọt: lỗi phát hiện sau khi PR đã gộp, PR nào, lẽ ra lớp soát nào phải bắt.

| Giai đoạn | Kế hoạch | Trạng thái | Issue |
|---|---|---|---|
| GĐ1 đợt 1.1 – Lõi phân tích thư (monorepo, CI, 70/70 thư mẫu) | [gd1/1-1-loi-phan-tich-thu.md](gd1/1-1-loi-phan-tich-thu.md) | Xong (12/12/2026) | #15–#20 |
| GĐ1 đợt 1.2 – Máy chủ API và nền tảng M1–M4 | [gd1/1-2-nen-tang-api.md](gd1/1-2-nen-tang-api.md) | Xong 8/8 task (18/12/2026), nghiệm thu ở PR `dev → main` | #36–#43 |
| GĐ1 đợt 1.3 – Khung web và bản mẫu luồng ticket (dữ liệu tự dựng) | [gd1/1-3-khung-web-ban-mau.md](gd1/1-3-khung-web-ban-mau.md) | Xong (gộp `main` 15/12/2026, PR #70) | #55–#61 |
| GĐ1 đợt 1.4 – Giao diện quản trị GĐ1 nối API thật | [gd1/1-4-giao-dien-quan-tri.md](gd1/1-4-giao-dien-quan-tri.md) | Đang thực hiện (xong Task 1–6, 7A, 7K, 7B, 8A, 9; tiếp theo 8V, 8B) | #88–#102, #124, #139, #146, #153 |
