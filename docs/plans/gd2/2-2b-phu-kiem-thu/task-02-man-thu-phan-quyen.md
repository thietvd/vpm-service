# Task 02 – Sáu màn thư vào bộ kiểm phân quyền

**Đọc trước:** [phần chung](README.md); đặc tả 3.3, mục 8 (`EM-01`, `02`, `04`, `05`), 11.7; `apps/web/e2e/real/phan-quyen-gd1.spec.ts`.

## Phạm vi

| Tệp | Việc |
|---|---|
| `apps/web/e2e/real/screen-routes.ts` (mới) | `SCREEN_ROUTES`: mã màn → mẫu đường dẫn của 20 màn cần đăng nhập (không có `AUTH-01`), không import gì. Màn chi tiết: `EM-01 chi tiết`, `EM-04 chi tiết` |
| `apps/web/e2e/real/phan-quyen-gd1.spec.ts` | Sáu hợp đồng thư; đường dẫn suy từ `SCREEN_ROUTES`; vai trò; id sai |
| `apps/web/src/routes/management.test.tsx` | Tập route thật bằng tập `SCREEN_ROUTES` |
| `apps/web/e2e/real/email-health.spec.ts` | Giám sát thư tiếng Anh ở 360×740 |

Không sửa mã màn hình. Nhập `screen-routes` không ghi đuôi `.ts`.

## Hợp đồng riêng
Ngoài `/me`, `/me/preferences`, mỗi màn thư chỉ gọi đúng các GET sau, không có GET tham chiếu nào khác:

| Màn | GET |
|---|---|
| `EM-01` | `/emails` |
| `EM-01 chi tiết` | `/emails/:id`; `/emails/:id/source` chỉ khi bấm xem thư gốc |
| `EM-02` | `/emails/queue` |
| `EM-04` | `/emails/templates` |
| `EM-04 chi tiết` | `/emails/templates/:id` |
| `EM-05` | `/emails/health` |

## Tiêu chí đạt

| ID | Ca | Bỏ gì để đỏ |
|---|---|---|
| T02-01 | `ADMIN` mở 20 màn, vi và en, đúng tập GET; chi tiết thư không tự tải thư gốc | Thêm một GET thừa ở màn thư |
| T02-02 | `COORD` mở thêm hộp thư, chi tiết thư, hàng đợi; bị chặn ở mẫu và giám sát | Đổi quyền route `/mau-email` thành `email.handle` |
| T02-03 | `TEAM_LEAD`, `ENG`, `CUSTOMER_SIGNER`, vai trò tự tạo không mở màn thư nào | – |
| T02-04 | Chưa đăng nhập: về đăng nhập, giữ `next`, không gọi API nghiệp vụ | – |
| T02-05 | Id 0, quá lớn, `moi` ở thư và mẫu: báo không tìm thấy, không gọi API | `isValidRouteId` ở `apps/web/src/routes/route-access.ts` nhận mọi id |
| T02-06 | Route mới không có trong `SCREEN_ROUTES` thì Vitest đỏ | Xóa `EM-05` khỏi `SCREEN_ROUTES` |
| T02-07 | `[Bố cục]` Giám sát thư tiếng Anh ở 360×740 không tràn, vùng bấm đủ 48px | – |

**Bằng chứng thêm:** thời gian P1a–P1d trước và sau.
