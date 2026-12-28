# Task 01 – Cổng quyền API và migration

**Đọc trước:** [phần chung](README.md); đặc tả 3.3, 9.2; `apps/api/src/modules/m1-platform/core/permission.guard.ts`.

## Phạm vi
Chỉ thêm `apps/api/test/contracts/`: `route-policy.ts`, `route-policy.test.ts`, `migrations.test.ts`, `migrations.lock.json`. Không sửa mã chạy thật, không sửa `.github/`.

## Hợp đồng riêng
- `ROUTE_POLICY: Record<"GET /đường/:id", RoutePolicy>`, `RoutePolicy` là `PUBLIC`, `LOGIN` (kèm lý do) hoặc `PERMISSION` (`anyOf`, `roles` là vai trò mặc định được dùng). API mới phải thêm một dòng.
- `DEFAULT_PERMISSIONS`: quyền mặc định của năm vai trò theo đặc tả 3.3.
- `migrations.lock.json`: tên migration → `<when trong _journal.json> <SHA-256>`. Migration mới thêm một dòng; không sửa dòng cũ.

## Tiêu chí đạt

| ID | Ca | Bỏ gì để đỏ |
|---|---|---|
| T01-01 | Khai báo của mọi controller và bộ định tuyến khớp bảng, hai chiều | Bỏ hoặc đổi `@RequirePermission` của `GET /audit` |
| T01-02 | Vai trò mặc định có đúng tập quyền, và đúng các API | Bỏ `TEAM_LEAD` ở `GET /teams` trong bảng |
| T01-03 | Không đăng nhập: 401 ở mọi API không công khai | `AuthGuard` cho qua |
| T01-04 | Theo dõi chính `PermissionGuard`: đúng handler; có mọi quyền trừ quyền cần thì guard từ chối, 403 `FORBIDDEN`; chỉ có một quyền cần thì guard cho qua, không 401, 403, 5xx | Guard cho qua riêng `GET /emails/health` (service vẫn trả 403); khai `GET /emails/:id` trước `/emails/queue` |
| T01-05 | Không có quyền nào vẫn dùng được API chỉ cần đăng nhập | – |
| T01-06 | Migration đã khóa không đổi, migration mới có trong khóa | Thêm một dòng trống vào `0017` |
| T01-07 | `schema.ts` không cần thêm migration | Thêm cột vào bảng `team` |
| T01-08 | CSDL sau mọi migration giống CSDL dựng thẳng từ `schema.ts`: cột, ràng buộc, index, enum | Bỏ một `CREATE INDEX` khỏi SQL, giữ ảnh chụp và khóa khớp |
| T01-09 | Mốc `when` tăng dần (CSDL đang chạy bỏ qua migration có mốc cũ hơn) | – |

**Bẫy:** gọi thử bằng id không tồn tại và không gửi nội dung để không đổi dữ liệu; `POST /auth/logout` gọi sau cùng vì kết thúc phiên thử.
