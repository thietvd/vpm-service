# Task 05 – API quên khai quyền thì từ chối

**Đọc trước:** [phần chung](README.md); Task 01 đã gộp; `core/permission.guard.ts`, `core/require-permission.ts`.

**Hiện trạng:** `PermissionGuard` cho qua khi không có `@RequirePermission`. Tám API chỉ cần đăng nhập đang dựa vào điều này. Hiện chưa có API nào quên khai.

## Phạm vi
`core/permission.guard.ts`, `core/require-permission.ts`, `auth.controller.ts`, `me.controller.ts`, `catalog.controller.ts`, `stations.controller.ts`, `apps/api/test/contracts/route-policy.test.ts`, kiểm thử của guard. Không đổi quyền của API nào.

## Hợp đồng riêng
```ts
/** Any signed-in user. Without this, `@RequirePermission` or `@Public`, the guard refuses the call. */
export const AllowAnyUser = (): CustomDecorator<string> => SetMetadata(ALLOW_ANY_USER_KEY, true);
```

| Khai báo (phương thức trước, lớp sau) | Chưa đăng nhập | Đã đăng nhập |
|---|---|---|
| `@Public()` | Qua | Qua |
| `@RequirePermission(a, b)` | 401 | Có một trong các quyền thì qua, không thì 403 |
| `@AllowAnyUser()` | 401 | Qua |
| Không khai, hoặc `@RequirePermission()` rỗng | 401 | 403 `FORBIDDEN` |
| Khai cả `@AllowAnyUser` lẫn `@RequirePermission` cùng cấp | 401 | Theo `@RequirePermission` |

Phương thức khai `@AllowAnyUser` trong lớp có `@RequirePermission`: phương thức thắng.

## Tiêu chí đạt

| ID | Ca | Bỏ gì để đỏ |
|---|---|---|
| T05-01 | Từng ô của bảng trên, với controller thử nằm trong tệp kiểm thử | Trả `true` khi không khai |
| T05-02 | Cổng của Task 01 phân biệt `LOGIN` (có `@AllowAnyUser`) với "không khai" | Bỏ `@AllowAnyUser` ở `GET /me` |
| T05-03 | `[Hồi quy]` Toàn bộ kiểm thử API và e2e | – |

**Bẫy:** `/stations` vẫn từ chối người của khách hàng ở service; `CUSTOMER_SIGNER` vẫn đọc được `/catalog`.
