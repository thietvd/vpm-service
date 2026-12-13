# Hướng dẫn soát PR – dự án VPM Service

Dành cho mọi người soát, người hay agent (reviewer Claude, Codex, agy, công cụ soát bảo mật). Đọc sau `AGENTS.md`. Người soát **chỉ đọc**: không sửa tệp, không commit, không gộp PR.

## 1. Đọc gì trước
- Issue của PR, đúng các mục đặc tả và task kế hoạch mà issue trỏ tới.
- Diff của PR so với `dev`. Chỉ đọc thêm tệp khác khi cần để hiểu diff.
- Bỏ qua: thư mục `reference/` (không đọc), thư mẫu `docs/test-emails/emails/`, `pnpm-lock.yaml`, snapshot migration sinh tự động (`migrations/meta/`). Vẫn soát tệp SQL migration.

## 2. Lỗi nguy hiểm riêng của dự án (soát trước tiên)
1. **Quyền lệch đặc tả:** API thiếu kiểm quyền, hoặc quyền khác cột Quyền ở đặc tả mục 9.2 và ma trận mục 3.3 mà kế hoạch không ghi lý do.
2. **Lộ dữ liệu ngoài phạm vi:** đọc, ghi hay đếm được dữ liệu ngoài phạm vi trạm (D37) hoặc nhóm (D38). Mọi đường vào cùng một dữ liệu (API, nhập/xuất Excel, nhật ký, danh sách gợi ý) phải kiểm phạm vi như nhau.
3. **Lộ trường nhạy cảm:** giá, mật khẩu BIOS (D3), cấu hình khách hàng, qua phản hồi API, nhật ký, tệp xuất hay thông báo lỗi.
4. **Log và lỗi chứa dữ liệu cá nhân:** số điện thoại, email, nội dung thư, mật khẩu, token, khóa.
5. **Đánh lừa kiểm thử:** sửa `docs/test-emails/expected.json`, sửa migration đã gộp, xóa, tắt hay nới kiểm thử để CI xanh.
6. **Tự bịa nghiệp vụ:** quy tắc, mã trạng thái, cờ, giá trị mặc định không có trong đặc tả hay kế hoạch.
7. **Thời gian:** lưu không theo UTC, tính hoặc hiển thị sai giờ `+07:00` ở chỗ đặc tả yêu cầu.
8. **Dữ liệu thật trong kho:** tên người, số điện thoại, email thật, số liệu nội bộ.

## 3. Cách báo lỗi
Mở đầu báo cáo bằng dòng đếm: `Phải sửa: N · Nên sửa: M · Có từ trước: K`, rồi kết luận **ĐẠT** (N = 0) hoặc **CẦN SỬA**.

Mỗi lỗi ghi đủ: nhãn, `tệp:dòng`, căn cứ (mục đặc tả, quyết định D, task kế hoạch), tình huống hỏng cụ thể (đầu vào nào → kết quả sai gì), đề xuất sửa.

| Nhãn | Khi nào | Chặn gộp? |
|---|---|---|
| **Phải sửa** | Lỗi do PR này gây ra hoặc làm nặng thêm | Có |
| **Nên sửa** | Cải thiện không bắt buộc. Tối đa 5 mục | Không |
| **Có từ trước** | Lỗi có sẵn trước PR này | Không; trưởng nhóm ghi lại thành issue riêng |

- Không chắc thì ghi thành **câu hỏi**, không ghi thành lỗi.
- Không báo lỗi định dạng (Prettier, ESLint đã lo) hay sở thích cá nhân.
- Lỗi cùng một loại xuất hiện nhiều chỗ: báo **một lần cho cả loại**, liệt kê các chỗ.

## 4. Lượt soát
- Tối đa **3 lượt** (lượt đầu + 2 lượt sau khi sửa).
- Từ lượt 2: chỉ kiểm các lỗi đã báo đã sửa đúng chưa và phần diff mới; không soát lại toàn bộ; không nhắc lại lỗi đã báo.
- Lượt 3 vẫn còn lỗi Phải sửa: dừng; trưởng nhóm xem lại cách làm hoặc đặc tả.

## 5. Soát bảo mật
- PR đụng đăng nhập, phiên, quyền, phạm vi, dữ liệu nhạy cảm, tệp tải lên, mã hóa hay log có thêm một lượt soát bảo mật, chạy song song với lượt soát code. Trưởng nhóm gộp hai danh sách lỗi, bỏ trùng và bỏ lỗi sai trước khi giao sửa.
- Công cụ soát bảo mật nạp tệp này làm luật dự án (ví dụ `--context REVIEW.md`).
- CI tự quét khóa bí mật (gitleaks) và thư viện có lỗ hổng (osv-scanner); người soát không cần làm lại phần này.
