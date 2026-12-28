# Task 05 – API quên khai quyền thì từ chối

**Đọc trước:** [phần chung](README.md); Task 01 đã gộp; `core/permission.guard.ts`, `core/require-permission.ts`.

**Hiện trạng:** `PermissionGuard` cho qua khi không có `@RequirePermission`. Tám API chỉ cần đăng nhập đang dựa vào điều này. Hiện chưa có API nào quên khai.

## Phạm vi
Trong `apps/api/src/modules/m1-platform/`: `core/permission.guard.ts`, `core/require-permission.ts`, `auth.controller.ts`, `me.controller.ts`, `catalog.controller.ts`, `stations.controller.ts`. Kiểm thử: `apps/api/test/contracts/route-policy.ts`, `route-policy.test.ts`; mới `apps/api/test/m1/permission-guard.e2e.test.ts`. Không đổi quyền của API nào.

## Hợp đồng riêng
```ts
/** Any signed-in user. Without this, `@RequirePermission` or `@Public`, the guard refuses the call. */
export const AllowAnyUser = (): CustomDecorator<string> => SetMetadata(ALLOW_ANY_USER_KEY, true);
```

Guard và cổng của Task 01 đọc **theo cấp**: phương thức có khai `@RequirePermission` hoặc `@AllowAnyUser` thì chỉ xét phương thức, không thì xét lớp. Không gọi `getAllAndOverride` riêng cho từng khóa, vì sẽ không phân biệt được hai cấp. `@Public` giữ cách đọc cũ, vì ba guard khác cũng đọc nó. Kiểm "chưa đăng nhập" ngay sau `@Public`, trước khi xét quyền.

| Khai báo ở cấp được xét | Chưa đăng nhập | Đã đăng nhập |
|---|---|---|
| `@Public()` | Qua | Qua |
| `@RequirePermission(a, b)` | 401 | Có một trong các quyền thì qua, không thì 403 |
| `@AllowAnyUser()` | 401 | Qua |
| Không khai, hoặc `@RequirePermission()` rỗng | 401 | 403 `FORBIDDEN` |
| Khai cả `@AllowAnyUser` lẫn `@RequirePermission` cùng cấp, kể cả rỗng | 401 | Theo `@RequirePermission` |

Mọi 403 là `FORBIDDEN`. Lớp và phương thức khai khác nhau thì phương thức thắng, cả hai chiều. `@Public` đi cùng `@RequirePermission` hoặc `@AllowAnyUser`, ở bất kỳ cấp nào, là khai sai: cổng của Task 01 phải đỏ.

## Tiêu chí đạt

| ID | Ca | Bỏ gì để đỏ |
|---|---|---|
| T05-01 | Từng ô của bảng, hai chiều lớp và phương thức, với controller thử trong tệp kiểm thử; 403 phải đúng mã `FORBIDDEN` | Trả `true` khi không khai; đọc riêng từng khóa |
| T05-02 | Cổng của Task 01 phân biệt `LOGIN` (có `@AllowAnyUser`) với "không khai", và bắt `@Public` đi cùng khai báo khác | Bỏ `@AllowAnyUser` ở `GET /me`; thêm `@AllowAnyUser` vào phương thức của `GET /health` (lớp có `@Public`, bảng vẫn là `PUBLIC` nên chỉ luật khai sai bắt được) |
| T05-03 | Bảng `ROUTE_POLICY` có thêm `webOnly: true` cho API cấu hình hệ thống (đặc tả 3.3), khớp `@RequireWebSession` ở đúng tám API ghi; phiên `APP` (đăng nhập với `X-VPM-Client: APP`) đủ quyền nhận 403 `WEB_SESSION_REQUIRED` | Bỏ `@RequireWebSession` ở một API của trạm |
| T05-04 | `[Hồi quy]` Toàn bộ kiểm thử API và e2e | – |

**Bẫy:** API thử dùng phương thức ghi thì phải gửi `X-CSRF-Token`, không thì `CSRF_INVALID` che mất guard này. `/stations` vẫn từ chối người của khách hàng ở service; `CUSTOMER_SIGNER` vẫn đọc được `/catalog`.
