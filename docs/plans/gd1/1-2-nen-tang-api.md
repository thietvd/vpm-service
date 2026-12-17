# GĐ1 đợt 1.2 – Máy chủ API và nền tảng M1–M4: kế hoạch thực hiện

> **Cách thực hiện:** mỗi task là một issue GitHub (nhãn `gđ1` + độ khó), giao worker agy qua Orca theo bảng ở mục [Giao việc](#giao-việc) cuối file. Worker đọc `AGENTS.md`, làm theo đúng task trong issue (đọc cả mục Quyết định kỹ thuật, Ràng buộc chung, Điểm cần soát), viết kiểm thử trước. Tiến độ theo dõi trên issue, không đánh dấu trong file này.

**Mục tiêu:** dựng `apps/api` (NestJS + PostgreSQL) với đủ API và CSDL của M1 Nền tảng, M2 Khách hàng, M3 Thiết bị, M4 SLA và lịch; mọi API phân quyền ở máy chủ theo vai trò × trạm × nhóm KTV và mọi thao tác ghi có nhật ký. Giao diện web của các màn hình GĐ1 làm ở đợt 1.4 (đợt 1.3 làm khung web và bản mẫu).

**Kiến trúc:** một ứng dụng NestJS, mỗi module đặc tả một thư mục `src/modules/mN-…` (kiến trúc mục 3), Drizzle ORM truy cập CSDL, migration là tệp SQL trong `apps/api/src/migrations/`. Kiểm thử chạy cả ứng dụng thật với CSDL PGlite (PostgreSQL chạy trong tiến trình, không cần cài) và một job CI chạy lại trên PostgreSQL 17 thật. Schema kiểm đầu vào (zod) đặt ở `packages/shared` để web dùng lại.

**Công nghệ:** NestJS 12 (`@nestjs/platform-express`), Drizzle ORM + drizzle-kit, `pg`, `@electric-sql/pglite`, zod 4, `@node-rs/argon2`, `cookie-parser`, `read-excel-file` + `write-excel-file` (Task 8); kiểm thử Vitest + `supertest` + `unplugin-swc`.

**Căn cứ:** [đặc tả](../../dac-ta-he-thong-vpm.md) mục 3 (vai trò, phạm vi, ma trận quyền), 5.1–5.4 (FR-M1 … FR-M4), 6.2–6.4, 6.9, 7, 9.1–9.2, 11.1–11.2, 11.6, 13.4; quyết định D3, D7, D9, D10, D12, D25, D31, D36–D38, D40, D43, D45–D53; [kiến trúc](../../thiet-ke/kien-truc.md) mục 3–4, 6.

## Quyết định kỹ thuật của đợt

Chốt các điểm mở 1, 5, 6, 7, 8 của [kiến trúc mục 6](../../thiet-ke/kien-truc.md#6-điểm-còn-mở).

| # | Quyết định |
|---|---|
| K1 | **CSDL:** Drizzle ORM; schema từng module ở `src/modules/mN-…/schema.ts`; migration sinh bằng `drizzle-kit generate` vào `apps/api/src/migrations/` (trigger và dữ liệu khởi tạo dùng `drizzle-kit generate --custom`). Không sửa migration đã gộp. Cột `numeric` khai báo `mode: 'number'` để JSON trả số. Mọi mốc thời gian ghi vào CSDL lấy từ `new Date()` của Node (không dùng `now()` của SQL) để kiểm thử tua đồng hồ được trên cả PGlite lẫn PostgreSQL thật. |
| K2 | **Kiểm thử CSDL:** mặc định PGlite trong bộ nhớ, mỗi tệp kiểm thử một CSDL mới đã chạy đủ migration. Có biến `TEST_DATABASE_URL` thì dùng PostgreSQL thật (mỗi tệp kiểm thử tạo một database riêng rồi xóa). Migrator của Drizzle tách theo driver (`drizzle-orm/pglite/migrator`, `drizzle-orm/node-postgres/migrator`), nên `createDb` trả kèm hàm `migrate()` đúng driver. |
| K3 | **Phiên đăng nhập:** token ngẫu nhiên 32 byte trong cookie `vpm_session` (`HttpOnly`, `SameSite=Strict`, `Secure` khi `COOKIE_SECURE=true`, `Path=/api`); CSDL chỉ lưu SHA-256 của token. Hết hạn khi rảnh quá `auth.session_idle_minutes` hoặc quá `auth.session_absolute_hours` từ lúc đăng nhập. |
| K4 | **Chống CSRF và thứ tự kiểm:** với mỗi yêu cầu, lần lượt: (1) yêu cầu ghi (`POST/PUT/PATCH/DELETE`) có header `Origin` thì `Origin` phải bằng `APP_ORIGIN` (áp cả cho `POST /auth/login`), sai → 403 `CSRF_INVALID`; (2) kiểm phiên, trừ route `@Public()` → 401; (3) yêu cầu ghi trên route không `@Public()` phải có header `X-CSRF-Token` bằng `csrf_token` của phiên (trả ở `POST /auth/login` và `GET /me`) → 403 `CSRF_INVALID`; (4) kiểm `must_change_password`; (5) kiểm quyền. Gửi `POST /auth/login` khi trình duyệt còn cookie cũ vẫn đăng nhập được (phiên cũ bị thu hồi). |
| K5 | **Mật khẩu:** chuẩn hóa `normalize('NFC')` trước khi kiểm, băm và so; argon2id (`@node-rs/argon2`, `memoryCost` 19456, `timeCost` 2, `parallelism` 1), tối đa 4 phép băm chạy cùng lúc (các yêu cầu sau xếp hàng); độ dài 12–128 ký tự, không trùng tên đăng nhập (OWASP ASVS L2 mục 2.1). `POST /auth/login` giới hạn 10 yêu cầu/phút mỗi IP trong bộ nhớ tiến trình (vượt → 429 `RATE_LIMITED`); ngưỡng lấy từ biến `LOGIN_RATE_LIMIT_PER_MIN` (mặc định 10; `createTestApp` đặt `0` = tắt, riêng ca kiểm 429 bật lại). IP lấy từ `req.ip` với `trust proxy` theo biến `TRUST_PROXY` (sau Caddy đặt số tầng proxy, ví dụ `1`), để giới hạn và `user_session.ip` đúng IP người dùng. |
| K6 | **Kiểm đầu vào:** zod 4; schema yêu cầu/phản hồi ở `packages/shared/src/schemas/`, thân yêu cầu dùng `.strict()` (trường lạ → 400); API dùng một `ZodValidationPipe` chung. |
| K7 | **Đóng gói:** mỗi gói `packages/*` có `tsconfig.build.json` (`rootDir: "src"`, `outDir: "dist"`, `declaration: true`, `noEmit: false`) và `exports` `{ ".": { "@vpm/source": "./src/index.ts", "types": "./dist/index.d.ts", "default": "./dist/index.js" } }`. `tsconfig.json` dùng cho `typecheck` (của mọi gói và `apps/api`) đặt `customConditions: ["@vpm/source"]` nên kiểm kiểu đọc thẳng `src/`, không cần build; `tsconfig.build.json` không đặt điều kiện này nên build đọc `dist/*.d.ts` (`pnpm -r build` tự build theo thứ tự `shared → email-parser → api`). `apps/api` build bằng `tsc` (`experimentalDecorators`, `emitDecoratorMetadata`), chạy `node dist/main.js`. Vitest của `apps/api` đặt `resolve.conditions` gồm `@vpm/source` (hoặc alias `@vpm/*` vào `src/`) và dùng `unplugin-swc` bật `legacyDecorator` + `decoratorMetadata`. |
| K8 | **Mã hóa trường bí mật** (`bios_password_enc`, sau này `.eml`): AES-256-GCM của `node:crypto` (`authTagLength: 16`); khóa ở biến `DATA_KEYS` (`<số khóa>:<base64 32 byte>`, nhiều khóa cách nhau dấu phẩy) và `DATA_KEY_CURRENT`; bản mã = `[số khóa 1 byte][iv 12 byte][tag 16 byte][dữ liệu]` (ngắn hơn 29 byte → lỗi), nên xoay khóa mà vẫn giải được bản cũ. Bắt buộc khi `production`; môi trường `test`/`development` thiếu thì tự sinh một khóa ngẫu nhiên trong bộ nhớ. |
| K9 | **Bảng và cột kỹ thuật ngoài đặc tả mục 6:** `user_session` (phiên), `system_setting` (cấu hình hệ thống FR-M1-10), `role_permission` (đặc tả 6.2 cho phép); cột `user.all_stations` (đặc tả 6.2 cho phép), `user.failed_login_count`, `user.locked_until` (khóa tạm FR-M1-01); `role.name_vi`, `role.name_en` thay cho `role.name` (tên song ngữ FR-M1-07). Bảng nối thuần `user_role`, `role_permission`, `user_station`, `user_branch` (Task 5) dùng **khóa chính ghép** (`user_id, role_id`…) thay cho `id` tự tăng – ngoại lệ của Ràng buộc chung, giống `equipment_contact` (Task 7) (chủ dự án duyệt 14/12/2026). |
| K10 | **Module NestJS** (tránh vòng phụ thuộc): `DbModule` `@Global()` xuất token `DB`; `CoreModule` `@Global()` (thư mục `m1-platform/core/`) gồm `AuditService`, `SettingsService`, `SessionService`, `ScopeService`, `PermissionService` (tính quyền từ `user_role` + `role_permission`), `CatalogService` (đọc và kiểm mã danh mục), các guard – không nhập module nghiệp vụ nào; `M1Module` (người dùng, vai trò, trạm, nhóm, danh mục, cấu hình, nhật ký) được nhập `M2Module` để kiểm chi nhánh; `M2Module`, `M3Module`, `M4Module` chỉ phụ thuộc `CoreModule` và service xuất ra của module khác theo chiều M3 → M2, M4; M4 → M2. Bảng `user_branch` thuộc schema M1 (cùng nhóm `user_role`, `user_station`). |

## Ràng buộc chung

- Giữ ràng buộc của đợt 1.1: TypeScript `strict`, `noUncheckedIndexedAccess`, ESM `NodeNext`, import tương đối ghi đuôi `.js`, Node `>=24`.
- Thư viện chạy chỉ gồm: `@nestjs/common`, `@nestjs/core`, `@nestjs/platform-express`, `reflect-metadata`, `rxjs`, `drizzle-orm`, `pg`, `@electric-sql/pglite`, `zod`, `cookie-parser`, `@node-rs/argon2`, `read-excel-file`, `write-excel-file`. Thư viện phát triển thêm: `drizzle-kit`, `@nestjs/testing`, `supertest`, `unplugin-swc`, `@swc/core`, `@types/pg`, `@types/express`, `@types/cookie-parser`, `@types/supertest`, `@types/multer`. Cần thư viện khác thì hỏi trong issue. Task thêm thư viện chạy `pnpm audit --prod` và dán kết quả vào PR.
- **Quy ước API** (đặc tả 9.1): tiền tố `/api/v1`; JSON UTF-8; phân trang `page` (mặc định 1) và `page_size` (mặc định 50, tối đa 200), trả `{ "total": n, "items": [...] }` – áp cho `GET /users`, `/audit`, `/customers`, `/customers/{id}/contacts`, `/equipment`, `/equipment/{id}/log`, `/equipment/{id}/tickets`; danh sách nhỏ (`/roles`, `/stations`, `/teams`, `/catalog/{group}`, `/customers/{id}/branches`, `/sla/levels`, `/sla/calendars`) trả mảng phẳng; thời gian trả dạng ISO 8601 kèm `+07:00`, đến giây (ví dụ `2026-12-12T08:30:00+07:00`); ngày dạng `YYYY-MM-DD`; tên trường JSON giữ đúng tên cột đặc tả (snake_case).
- **Lỗi** dạng `{ "code", "message", "details"? }`; `message` tiếng Anh cho lập trình viên, web dịch theo `code` (đợt 1.3). Mã lỗi định nghĩa một chỗ trong `packages/shared/src/api.ts`:

| HTTP | `code` |
|---|---|
| 400 | `VALIDATION_FAILED` (`details.issues` từ zod) |
| 401 | `UNAUTHENTICATED`, `INVALID_CREDENTIALS`, `ACCOUNT_LOCKED` (`details.locked_until`), `ACCOUNT_DISABLED` |
| 403 | `FORBIDDEN`, `CSRF_INVALID`, `PASSWORD_CHANGE_REQUIRED` |
| 404 | `NOT_FOUND` (kể cả bản ghi ngoài phạm vi trạm của người gọi) |
| 409 | `CONFLICT` (`details.field`), `STALE_VERSION` |
| 413 | `PAYLOAD_TOO_LARGE` |
| 429 | `RATE_LIMITED` (`details.reason` tùy chọn, ví dụ `'LOCK_TIMEOUT'`) |
| 422 | mã quy tắc riêng do từng task định nghĩa, ví dụ `STATION_CYCLE`, `LAST_ADMIN` |
| 500 | `INTERNAL_ERROR` (không trả stack); `HttpException` 4xx khác của Nest/Express (JSON sai cú pháp…) giữ đúng mã HTTP, `code` theo bảng này (400 → `VALIDATION_FAILED`) |

- **CSDL:** tên bảng/cột theo đặc tả mục 6 (bảng `user` phải được trích dẫn trong SQL – Drizzle tự làm); khóa chính `id integer generated always as identity`; thời gian `timestamptz`; mọi bảng (trừ `audit_log`, `user_session`) có `created_at`, `created_by`, `updated_at`, `updated_by` (`*_by` là `user.id`, `null` khi hệ thống ghi).
- **Nhật ký:** mọi thao tác ghi gọi `AuditService.write` (Task 1) **trong cùng giao dịch** với thay đổi; trường bí mật (`password_hash`, `bios_password_enc`) ghi `***`. Dòng nhật ký của 4 trường giá thiết bị (`EQUIPMENT_SENSITIVE_FIELDS`, Task 7) lưu giá trị thật nhưng mọi API đọc nhật ký (`GET /audit`, `GET /equipment/{id}/log`) che `old_value`/`new_value` thành `***` khi người gọi không có `equipment.view_sensitive` (D3).
- **Phân quyền:** mọi endpoint trừ `GET /health` và `POST /auth/login` cần phiên (Task 2); endpoint nghiệp vụ gắn `@RequirePermission(...)` (Task 3) đúng cột Quyền của đặc tả 9.2. Bản ghi ngoài phạm vi trạm trả `404 NOT_FOUND`, danh sách tự lọc theo phạm vi; thao tác ghi kiểm phạm vi cả bản ghi hiện có lẫn giá trị mới (ví dụ đổi `station_id` của thiết bị sang trạm ngoài phạm vi → 404).
- **Log:** không ghi thân yêu cầu, mật khẩu, token, SĐT, email; logger của ứng dụng và bộ lọc lỗi đưa mọi chuỗi tự do qua `maskPii` (Task 1).
- Kiểm thử chỉ dùng dữ liệu tự dựng (`example.com`, SĐT `0900000…`, trạm `HN`/`HCM`/`DN`); không đọc `reference/`.
- **Lệnh kiểm tra xong:** `pnpm lint && pnpm typecheck && pnpm build && pnpm test`. PR có migration hoặc sửa `.github/**` do **chủ dự án gộp**.

## Câu hỏi và quyết định của chủ dự án

Trưởng nhóm điền câu trả lời vào task bị chặn trước khi giao.

| # | Câu hỏi và kết luận | Ảnh hưởng |
|---|---|---|
| Q1 | **✔ Đã chốt 17/12/2026, xem D46.** `equipment_type` lưu mã model (`EQUIPMENT_TYPE`) như trên iService. Dòng máy (`EQUIPMENT_LINE`) suy từ `parent_code` của mã model. Khi chưa biết dòng, để trống cho `ADMIN` bổ sung ở màn hình danh mục. | Task 7 (danh mục, bộ lọc), Task 8 (cột nhập) |
| Q2 | **✔ Đã chốt 17/12/2026, xem D52.** Khi nhập thiết bị, tên chi nhánh chưa có trong danh mục của khách hàng thì **tự tạo** chi nhánh từ tên và địa chỉ ở cùng dòng, chỉ khi bật tùy chọn `create_missing_branches`; chạy thử liệt kê trước các chi nhánh sẽ tạo. | Task 8 |
| Q3 | **✔ Đã chốt 17/12/2026, xem D47.** Khi tra mã khớp đúng một máy, chỉ `IN_USE` là đang sử dụng. Mọi trạng thái khác và trạng thái trống đều trả `KHONG_CON_SU_DUNG`. | Task 7 |
| Q4 | **✔ Đã chốt 17/12/2026, xem D47.** `equipment_status` cho phép `NULL` vì dữ liệu cũ trên iService có máy trống trạng thái. | Task 7, 8 |
| Q5 | **✔ Đã chốt 17/12/2026, xem D48, D53.** `branch_id`, `sla_level_id` cho phép `NULL`. `customer_id`, `station_id` vẫn bắt buộc. Cây module **nhập phẳng một cấp** (chốt 17/12/2026, xem D53): tệp nhập không có cột cha, `parent_id = NULL`. | Task 7 (cột, bộ lọc `has_sla`), Task 8 (cột nhập, module một cấp) |
| Q6 | `COORD` được đổi **trưởng nhóm** (`team.lead_user_id`) của nhóm thuộc trạm mình không? Ma trận 3.3 cho `COORD` quản lý nhóm KTV trạm mình, còn D38 ghi "`ADMIN` sửa được". Kế hoạch tạm cho `COORD` đổi được (theo 3.3, `AD-06`, 9.2), vẫn giữ ràng buộc D38. | Task 4 |
| Q7 | **✔ Đã chốt 15/12/2026, xem D50.** Ưu tiên lịch khách hàng + trạm → khách hàng → trạm → mặc định. Ở cả hai lượt có trạm, xét từ trạm của máy qua các trạm cha đến gốc. | Task 6 (đã gộp, PR #73) |

Trưởng nhóm chốt, khác cột Quyền 9.2 có lý do: `COORD` có `customer.view` (đọc khách hàng, chi nhánh, liên hệ – cần để thêm/sửa liên hệ FR-M2-06 và xem thiết bị `EQ-01`/`EQ-02`; không ghi khách hàng, không xem cấu hình); `GET /stations` cho người dùng nội bộ trong phạm vi của họ và `GET /catalog/{group}` cho mọi người đã đăng nhập (giao diện cần tên trạm, nhãn danh mục; ghi vẫn chỉ `ADMIN`); `TEAM_LEAD` `GET /teams` chỉ thấy nhóm mình phụ trách hoặc là thành viên (phạm vi nhóm D38). Endpoint thêm ngoài 9.2: `GET /teams/candidates`, `GET /equipment/{id}/bios-password`, `GET /equipment/import/template`, `POST /sla/levels`, `PUT /me`. Người không có `customer.manage` xem nhật ký thấy dòng `entity = 'customer_config'` bị che `***` (cấu hình chỉ `ADMIN` xem).

Đã chốt theo đặc tả, không cần hỏi: `COORD` không xem `customer_config` (đặc tả 9.2: chỉ `ADMIN`); `COORD` xem toàn bộ nhật ký (mục 3.3, `AD-05`), `TEAM_LEAD`/`ENG` xem nhật ký theo ticket ở GĐ3; `TEAM_LEAD` được `GET /teams` (9.2); tiêu đề cột Excel tiếng Việt (mục 11.7).

## Điểm cần soát (không task nào có sẵn kiểm thử, đã giao vào task sở hữu)

1. Ô Excel `terminal_no`/`serial_no` kiểu số (Excel đã bỏ số 0 đầu) → lỗi dòng `CELL_MUST_BE_TEXT`, không nhập sai mã (Task 8).
2. Người gọi đọc/sửa bản ghi ngoài phạm vi trạm bằng `id` (thiết bị, nhóm, trạm) → `404`, không lộ dữ liệu; tra cứu theo mã và xuất Excel cũng lọc phạm vi (Task 4, 7, 8).
3. Sau khi cấp lại mật khẩu, khóa tài khoản hoặc tự đổi mật khẩu → các phiên cũ bị thu hồi ngay, gọi API trả `401` (Task 2, 3).
4. Thao tác ghi lỗi giữa chừng → không còn dòng `audit_log` nào của thao tác đó; `UPDATE`/`DELETE` trên `audit_log` bị CSDL từ chối (Task 1).
5. Hai người cùng sửa một lịch/giờ cam kết từ cùng một phiên bản → người sau nhận `409 STALE_VERSION`, không mất thay đổi của người trước (Task 6).

---

### Task 1: Dựng `apps/api`, CSDL, bộ kiểm thử và nhật ký thao tác

Độ khó: **phức tạp** (nhiều công cụ ghép với nhau, dễ vỡ).

**Files:**
- Create: `apps/api/{package.json,tsconfig.json,tsconfig.build.json,vitest.config.ts,drizzle.config.ts,README.md}` (README: lệnh chạy, sinh migration, tạo ADMIN), `.env.example` (chỉ tên biến, không giá trị thật)
- Create: `apps/api/src/{main.ts,app.module.ts}`, `src/config/env.ts`, `src/db/{client.ts,db.module.ts,schema.ts}`, `src/common/{errors.ts,error.filter.ts,zod.pipe.ts,serialize.interceptor.ts,mask-pii.ts,request-context.ts}`, `src/modules/m1-platform/{schema.ts,m1.module.ts}`, `src/modules/m1-platform/core/{core.module.ts,audit.service.ts,audit-diff.ts}`, `src/modules/health/health.controller.ts`, `src/migrations/`
- Create: `apps/api/test/helpers/{test-db.ts,test-app.ts}`
- Create: `packages/shared/src/{api.ts,time.ts}`, `packages/*/tsconfig.build.json`
- Modify: `packages/shared/package.json`, `packages/email-parser/package.json` (`exports`, `build` theo K7), `package.json` gốc (script `build` = `pnpm -r build`), `.github/workflows/ci.yml`
- Test: `packages/shared/test/{api.test.ts,time.test.ts}`, `apps/api/test/{health.e2e.test.ts,errors.test.ts,serialize.test.ts,mask-pii.test.ts,env.test.ts,audit.test.ts}`

**Interfaces:**
- Produces (`@vpm/shared`): `API_ERROR_CODES` (mảng `as const` các mã ở bảng Lỗi trừ mã 422), kiểu `ApiErrorBody`; `pageQuerySchema` (zod, ép kiểu chuỗi query) và `type Page<T> = { total: number; items: T[] }`; `toVnIso(d: Date): string`.
- Produces (`apps/api`):
  - `loadEnv(env: NodeJS.ProcessEnv): Env` – biến `NODE_ENV` (`development|test|production`), `PORT` (3000), `DATABASE_URL` (bắt buộc khi `production`), `PGLITE_DIR` (chỉ khi không có `DATABASE_URL`, môi trường phát triển), `APP_ORIGIN` (bắt buộc khi `production`), `COOKIE_SECURE` (mặc định `true` khi `production`), `TRUST_PROXY` (mặc định không tin proxy), `LOGIN_RATE_LIMIT_PER_MIN` (Task 2), `MIGRATIONS_DIR` (mặc định thư mục `src/migrations` tính từ gốc gói `apps/api`, kể cả khi chạy `dist/`); thiếu biến thì ném lỗi nêu **tên** biến, không in giá trị.
  - `createDb(cfg: { kind: 'pg'; url: string } | { kind: 'pglite'; dataDir?: string }): Promise<{ db: Db; migrate(): Promise<void>; close(): Promise<void> }>`; `type Db` = `PgDatabase` chung cho cả hai driver; `migrate()` chạy thư mục `MIGRATIONS_DIR` bằng migrator đúng driver (K2) – `tsc` không chép tệp `.sql` sang `dist/`, nên đường dẫn tính từ gốc gói, không từ `import.meta.url` của tệp đã build. `DbModule` `@Global()` cung cấp `Db` qua token `DB` (`@Inject(DB)`, vì kiểu `Db` không phải lớp).
  - `class ApiError extends Error { constructor(status: number, code: string, message: string, details?: Record<string, unknown>) }`; bộ lọc lỗi toàn cục chuyển `ApiError`, lỗi zod và mọi `HttpException` của Nest/Express thành `ApiErrorBody` theo bảng Lỗi; chỉ lỗi không phải `HttpException` mới thành 500.
  - `interface AuditActor { userId: number | null; source: 'WEB' | 'APP' | 'SYSTEM' | 'EMAIL' }`; `actorFrom(req): AuditActor` (header `X-VPM-Client: app` → `APP`, còn lại `WEB`).
  - `auditDiff(entity: string, entityId: string | number, before: Record<string, unknown> | null, after: Record<string, unknown> | null, opts?: { secretFields?: string[] }): AuditRow[]` – hàm thuần; tạo mới (`before = null`) sinh một dòng cho mỗi trường khác `null` của `after`; sửa sinh một dòng cho mỗi trường đổi giá trị; luôn bỏ qua `id`, `created_at`, `created_by`, `updated_at`, `updated_by`; giá trị: `Date` → `toVnIso`, đối tượng/mảng → `JSON.stringify`, còn lại `String(v)`, `null` giữ `null`.
  - `AuditService.write(tx: Db, actor: AuditActor, rows: AuditRow[]): Promise<void>`.
  - `maskPii(s: string): string` – thay email bằng `[email]`, chuỗi 9–11 chữ số (cho phép `+84`, dấu cách, chấm, gạch ngang) bằng `[phone]`. Logger của ứng dụng (`LoggerService` thay cho logger mặc định của Nest) và bộ lọc lỗi đưa thông điệp qua `maskPii`.
  - Interceptor tuần tự hóa đổi mọi `Date` thành `toVnIso` ở mọi cấp, **bỏ qua** `Buffer`, `Uint8Array`, `StreamableFile` (tệp Excel của Task 8).
  - `CoreModule` (`@Global()`, K10) xuất `AuditService`; các task sau thêm service lõi vào đây.
  - `createTestApp(): Promise<{ app: INestApplication; db: Db; close(): Promise<void> }>` (CSDL theo K2, đã migrate).
- Bảng `audit_log` đúng cột đặc tả 6.2 (`id` kiểu `bigint`; `field`, `old_value`, `new_value` cho phép `null`; `source` kiểm `IN ('WEB','APP','SYSTEM','EMAIL')`; chỉ mục `(entity, entity_id, at)`), kèm trigger `BEFORE UPDATE OR DELETE` và `BEFORE TRUNCATE` ném lỗi `audit_log is append-only`.

- [ ] **Bước 1: Viết kiểm thử thất bại:**
  - `time.test.ts`: `toVnIso(new Date('2026-12-12T01:30:00.789Z')) === '2026-12-12T08:30:00+07:00'`; `toVnIso(new Date('2026-12-31T17:00:00Z')) === '2027-01-01T00:00:00+07:00'`.
  - `api.test.ts`: `pageQuerySchema.parse({})` → `{ page: 1, page_size: 50 }`; `parse({ page: '2', page_size: '200' })` → `{ page: 2, page_size: 200 }`; `page_size: '201'`, `page: '0'` → ném lỗi.
  - `env.test.ts`: thiếu `DATABASE_URL` khi `NODE_ENV=production` → lỗi có chữ `DATABASE_URL`.
  - `mask-pii.test.ts`: `maskPii('gọi 0900 000 123 hoặc a.b@example.com')` → `'gọi [phone] hoặc [email]'`; `'+84900000123'` → `'[phone]'`; `'090-000-0123'` → `'[phone]'`; `'INC000123456'` giữ nguyên (mã INC không phải SĐT vì có chữ đứng trước liền).
  - `serialize.test.ts`: interceptor đổi `{ at: Date, list: [{ d: Date }], n: null }` thành chuỗi `+07:00` ở mọi cấp, giữ `null`; `Buffer` và `StreamableFile` đi qua nguyên vẹn.
  - `errors.test.ts`: `ApiError(422,'STATION_CYCLE',…)` → HTTP 422 thân `{ code: 'STATION_CYCLE', message, details }`; lỗi lạ → 500 `{ code: 'INTERNAL_ERROR' }` không có `stack`.
  - `health.e2e.test.ts`: `GET /api/v1/health` → 200 `{ status: 'ok', db: 'ok' }`; `GET /api/v1/khong-co` → 404 `{ code: 'NOT_FOUND' }`; gửi JSON sai cú pháp tới một route kiểm thử `POST` → 400 `VALIDATION_FAILED`; thân JSON 2 MB → 413 `PAYLOAD_TOO_LARGE`.
  - `audit.test.ts`: `auditDiff('customer', 7, null, { name: 'A', alias: null })` → đúng 1 dòng `{ field: 'name', old_value: null, new_value: 'A' }`; `auditDiff('user', 1, { password_hash: 'x' }, { password_hash: 'y' }, { secretFields: ['password_hash'] })` → `old_value: '***', new_value: '***'`; ghi 2 dòng trong giao dịch rồi ném lỗi → bảng còn 0 dòng; `UPDATE audit_log …` và `DELETE FROM audit_log` → lỗi có chữ `append-only`.
- [ ] **Bước 2: Chạy** `pnpm install && pnpm test` → FAIL.
- [ ] **Bước 3: Viết** mã theo Interfaces và K1, K2, K6, K7, K10. `main.ts`: `setGlobalPrefix('api/v1')`, `cookie-parser`, `app.set('trust proxy', …)` theo `TRUST_PROXY`, tắt `x-powered-by`, giới hạn thân JSON 1 MB, bộ lọc lỗi và interceptor toàn cục. Migration đầu tiên tạo `audit_log` + trigger (`--custom` cho trigger). K7: không đặt `customConditions` trong `tsconfig.base.json` (vì `tsconfig.build.json` kế thừa tệp này) mà đặt trong `tsconfig.json` của từng gói; cấu hình Vitest của **mọi** gói (kể cả `email-parser`, vốn nhập `@vpm/shared`) đọc gói khác từ `src/` – ưu tiên alias, và thêm một kiểm thử chứng minh `pnpm test` chạy được khi chưa có `dist/`; `vitest.config.ts`, `drizzle.config.ts` nằm trong `include` của `tsconfig.json` để ESLint (`projectService`) đọc được. Kiểm chứng `drizzle-kit generate` đọc được schema khi `src/db/schema.ts` nhập lại các tệp schema module bằng đuôi `.js`; nếu không được thì trỏ `drizzle.config.ts` vào schema đã build (`dist/db/schema.js`) và ghi cách chạy vào `apps/api/README.md`.
- [ ] **Bước 4: Viết** CI: job `check` thêm bước `pnpm build` trước `pnpm test`; job mới `api-postgres` có `services: postgres:17` (`POSTGRES_PASSWORD: postgres`), `TEST_DATABASE_URL=postgres://postgres:postgres@localhost:5432/postgres`, chạy `pnpm install --frozen-lockfile`, `pnpm build`, `pnpm --filter @vpm/api test`.
- [ ] **Bước 5: Chạy** lệnh kiểm tra xong → PASS; trong `apps/api` chạy `node --input-type=module -e "import('@vpm/email-parser').then(m => console.log(typeof m.processBatch))"` → `function` (gói dùng được ở dạng đã build).
- [ ] **Bước 6: Commit** – "Dựng apps/api: NestJS, Drizzle, PGlite, nhật ký thao tác".

**Xong khi:** hai job CI xanh. Nếu NestJS 12 chưa chạy được với TypeScript 6.0 hoặc PGlite thì dừng và hỏi, không đổi công nghệ.

---

### Task 2: Đăng nhập, phiên, CSRF, mật khẩu và hồ sơ cá nhân

Độ khó: **phức tạp** (bảo mật). Căn cứ: FR-M1-01, 03, 08, 10, 13; D43; 11.1; K3–K5.

**Files:**
- Create: `apps/api/src/modules/m1-platform/core/{session.service.ts,auth.guard.ts,csrf.guard.ts,password.ts,settings.service.ts,login-rate-limit.ts}`, `apps/api/src/modules/m1-platform/{auth.controller.ts,auth.service.ts,me.controller.ts,preferences.service.ts}`
- Create: `packages/shared/src/{settings.ts,schemas/auth.ts,schemas/me.ts}`
- Modify: `m1-platform/schema.ts` (bảng `user`, `user_session`, `system_setting`, `user_preference`), migration mới
- Test: `apps/api/test/m1/{password.test.ts,auth.e2e.test.ts,me.e2e.test.ts,settings.test.ts}`

**Interfaces:**
- Consumes: `AuditService`, `createTestApp`, `ApiError` (Task 1).
- Produces (`@vpm/shared`): `SYSTEM_SETTINGS` – bản ghi khóa → `{ schema, default }`: `timezone` (`'+07:00'`, chỉ nhận đúng giá trị này), `bam_don_threshold_seconds` (60; 1–3600), `offline_max_delay_hours` (24; 1–168), `eml_retention_months` (24; 1–120), `auth.max_failed_logins` (5; 3–20), `auth.lockout_minutes` (15; 1–1440), `auth.session_idle_minutes` (30; 5–1440), `auth.session_absolute_hours` (12; 1–720); kiểu `SettingKey`.
- Produces (`apps/api`):
  - `SettingsService.get<K extends SettingKey>(key: K): Promise<SettingValue<K>>` (chưa lưu thì trả mặc định), `SettingsService.setMany(actor, values)`.
  - `hashPassword(plain): Promise<string>`, `verifyPassword(hash, plain): Promise<boolean>`, `checkPasswordPolicy(pw: string, username: string): 'TOO_SHORT' | 'TOO_LONG' | 'SAME_AS_USERNAME' | null` (đếm theo ký tự Unicode, so tên không phân biệt hoa thường); cả ba hàm chuẩn hóa NFC trước (K5).
  - `generateTempPassword(): string` – 16 ký tự bảng base58, sinh bằng `crypto.randomInt`.
  - `SessionService.create(userId, ip, userAgent): Promise<{ token: string; csrfToken: string }>`, `SessionService.revokeAllForUser(userId, exceptSessionId?)`.
  - Guard toàn cục: thiếu/hết hạn phiên → 401 `UNAUTHENTICATED`; người dùng `locked` → 401 `UNAUTHENTICATED`; `must_change_password = true` → 403 `PASSWORD_CHANGE_REQUIRED` cho mọi route trừ `GET /me`, `POST /auth/password`, `POST /auth/logout`; decorator `@Public()` bỏ qua guard. `req.user = { id, sessionId }`.
  - `MeDto`: `id, username, full_name, email, phone, locale, must_change_password, roles: string[], permissions: string[], stations: { all: boolean; ids: number[] }, team_id, csrf_token` – Task 3 điền `roles`, `permissions`, `stations`; Task 2 trả mảng rỗng.
- Bảng `user` theo đặc tả 6.2 + cột K9; `username` lưu đã cắt khoảng trắng và viết thường, duy nhất; `locale` `vi|en` (mặc định `vi`). `user_session`: `id` (uuid), `token_hash` (duy nhất), `csrf_token`, `user_id`, `created_at`, `last_seen_at`, `expires_at`, `revoked_at`, `ip`, `user_agent`. `system_setting`: `key` (khóa chính), `value` (`jsonb`). `user_preference`: duy nhất `(user_id, screen_code)`.
- API: `POST /auth/login` `{ username, password }` → 200 `{ user: MeDto }` + cookie; `POST /auth/logout` → 204; `POST /auth/password` `{ current_password, new_password }` → 204; `GET /me`; `PUT /me` `{ full_name, email, phone, locale }` (FR-M1-03); `GET /me/preferences?screen_code=`, `PUT /me/preferences` `{ screen_code, columns_json: string[], filters_json: object }` (`screen_code` khớp `^[A-Z]+-\d{2}$`, `columns_json` tối đa 100 phần tử, `filters_json` tối đa 10 KB).
- Mã 422 của task: `CURRENT_PASSWORD_INVALID`, `PASSWORD_POLICY` (`details.reason` = kết quả `checkPasswordPolicy`), `PASSWORD_REUSED`.

- [ ] **Bước 1: Viết kiểm thử thất bại** (người dùng tạo thẳng trong CSDL bằng hàm trợ giúp của kiểm thử):
  - `password.test.ts`: chính sách – 11 ký tự → `TOO_SHORT`, 129 → `TOO_LONG`, `'Admin.Example'` với tên `admin.example` → `SAME_AS_USERNAME`, 12 ký tự tiếng Việt có dấu → `null`; băm rồi kiểm đúng/sai; `generateTempPassword()` dài 16 và qua chính sách.
  - `auth.e2e.test.ts`:
    - đăng nhập đúng → 200, cookie `vpm_session` có `HttpOnly`, `SameSite=Strict`, `Path=/api`; thân có `user.csrf_token`; `last_login_at` được ghi; `audit_log` có dòng `entity='auth'`, `field='LOGIN_OK'`; đăng nhập lại khi còn cookie cũ → 200.
    - tên không tồn tại → 401 `INVALID_CREDENTIALS`; sai mật khẩu → 401 `INVALID_CREDENTIALS`, `failed_login_count = 1`.
    - sai 3 lần rồi đúng → 200 và `failed_login_count = 0`; sai 5 lần liền → lần thứ 5 trả 401 `ACCOUNT_LOCKED` có `details.locked_until`; lần 6 đúng mật khẩu vẫn `ACCOUNT_LOCKED`; tua đồng hồ (`vi.setSystemTime`) qua 15 phút → đăng nhập được, bộ đếm về 0.
    - người dùng `locked = true`: mật khẩu đúng → 401 `ACCOUNT_DISABLED`; mật khẩu sai → 401 `INVALID_CREDENTIALS`.
    - mật khẩu đặt ở dạng NFC, đăng nhập bằng dạng NFD của cùng chuỗi → 200.
    - (app kiểm thử riêng với `LOGIN_RATE_LIMIT_PER_MIN=10`) yêu cầu đăng nhập thứ 11 trong 1 phút từ cùng IP → 429 `RATE_LIMITED`; với `TRUST_PROXY=1` và header `X-Forwarded-For` khác nhau, hai IP được đếm riêng.
    - `PUT /me` thiếu `X-CSRF-Token` → 403 `CSRF_INVALID`; token sai → 403; đúng → 200. `POST /auth/login` với `Origin: https://evil.example.com` → 403 `CSRF_INVALID`.
    - rảnh 31 phút → 401 `UNAUTHENTICATED`; dùng liên tục quá 12 giờ → 401.
    - đổi mật khẩu đúng → 204, phiên khác của cùng người bị thu hồi (401), phiên hiện tại vẫn dùng được; mật khẩu hiện tại sai → 422 `CURRENT_PASSWORD_INVALID`; mật khẩu mới trùng cũ → 422 `PASSWORD_REUSED`.
    - `must_change_password = true` → `GET /me` 200, `PUT /me` 403 `PASSWORD_CHANGE_REQUIRED`; đổi mật khẩu xong → cờ về `false`.
    - đăng xuất → 204, gọi lại `GET /me` → 401.
  - `me.e2e.test.ts`: `PUT /me/preferences` rồi `GET` trả đúng giá trị; `screen_code: 'eq01'` → 400; `PUT /me` đổi `locale: 'en'` sinh dòng `audit_log` `field='locale'`.
  - `settings.test.ts`: `get('auth.max_failed_logins')` chưa lưu → 5; `setMany` giá trị 2 → lỗi kiểm; lưu 7 → đọc lại 7 và có nhật ký.
- [ ] **Bước 2: Chạy** `pnpm --filter @vpm/api test` → FAIL.
- [ ] **Bước 3: Viết** mã theo Interfaces. Tên đăng nhập không tồn tại vẫn chạy `verifyPassword` với một hash giả để thời gian trả lời như nhau; không ghi tên đăng nhập lạ vào `audit_log`. Đăng nhập sai không tăng bộ đếm khi tài khoản đang bị khóa tạm. Lần sai làm đạt ngưỡng: đặt `locked_until`, bộ đếm về 0, ghi `audit_log` `field='LOCKED'`. Đăng nhập đúng: `failed_login_count = 0`, `locked_until = null`. `ACCOUNT_DISABLED` chỉ trả **sau** khi mật khẩu đúng. `last_seen_at` chỉ ghi lại khi cũ hơn 60 giây. Thứ tự guard theo K4.
- [ ] **Bước 4: Chạy** lệnh kiểm tra xong → PASS.
- [ ] **Bước 5: Commit** – "M1: đăng nhập, phiên, CSRF, mật khẩu, hồ sơ cá nhân".

---

### Task 3: Vai trò, quyền, cây trạm, phạm vi và quản lý người dùng

Độ khó: **phức tạp** (phân quyền). Căn cứ: 3.1–3.3, FR-M1-02, 04, 12, 13; D31, D36, D37, D43, D45.

**Files:**
- Create: `packages/shared/src/{permissions.ts,schemas/users.ts,schemas/stations.ts,schemas/roles.ts}`
- Create: `apps/api/src/modules/m1-platform/core/{permission.guard.ts,require-permission.ts,permission.service.ts,scope.service.ts}`, `apps/api/src/modules/m1-platform/{roles.controller.ts,roles.service.ts,stations.controller.ts,stations.service.ts,users.controller.ts,users.service.ts}`, `apps/api/src/cli/create-admin.ts`
- Modify: `m1-platform/schema.ts` (bảng `role`, `role_permission`, `user_role`, `station`, `user_station`), migration mới + migration `--custom` khởi tạo vai trò; `me.controller.ts` (điền `roles`, `permissions`, `stations`)
- Test: `apps/api/test/m1/{scope.test.ts,roles.e2e.test.ts,stations.e2e.test.ts,users.e2e.test.ts}`

**Interfaces:**
- Produces (`@vpm/shared`): `PERMISSIONS` (mảng `as const`) = `user.manage`, `role.manage`, `station.manage`, `team.view`, `team.manage`, `catalog.manage`, `settings.manage`, `audit.view`, `customer.view`, `customer.manage`, `contact.manage`, `equipment.view`, `equipment.manage`, `equipment.view_sensitive`, `sla.manage`; kiểu `Permission`; `ROLE_CODES` = `ADMIN`, `COORD`, `TEAM_LEAD`, `ENG`, `CUSTOMER_SIGNER`.
- Khởi tạo vai trò theo ma trận 3.3 (ADMIN có mọi quyền, không lưu trong `role_permission`):

| Vai trò | `role_permission` khởi tạo |
|---|---|
| `ADMIN` | (ngầm định toàn bộ `PERMISSIONS`) |
| `COORD` | `customer.view`, `contact.manage`, `equipment.view`, `team.view`, `team.manage`, `audit.view` |
| `TEAM_LEAD` | `team.view` (quyền ticket thêm ở GĐ3, gồm đủ quyền ticket của `ENG`) |
| `ENG`, `CUSTOMER_SIGNER` | (chưa có quyền M1–M4; quyền ticket thêm ở GĐ3) |

- Produces (`apps/api`):
  - `@RequirePermission(...codes: Permission[])` – đạt khi người gọi có **ít nhất một** mã; không đạt → 403 `FORBIDDEN`.
  - `ScopeService.forUser(userId): Promise<UserScope>`; `interface UserScope { allStations: boolean; stationIds: number[]; ledTeamIds: number[] }` – `stationIds` gồm trạm được gán và **mọi trạm con các cấp** (CTE đệ quy, D37), sắp tăng dần; `ledTeamIds` Task 4 điền (Task 3 trả `[]`). `inScope(scope, stationId): boolean`.
  - `PermissionService.permissionsOf(userId): Promise<Permission[]>` (trong `core/`, K10; guard quyền, `UsersService`, `GET /me` cùng dùng).
- API:
  - `GET /roles`, `POST /roles` `{ code, name_vi, name_en, permissions }`, `PUT /roles/{id}` `{ name_vi, name_en, permissions }` – quyền `role.manage`; `code` khớp `^[A-Z][A-Z0-9_]{1,31}$`, không đổi sau khi tạo; sửa vai trò `ADMIN` → 422 `ROLE_PROTECTED`.
  - `GET /stations` (mọi người dùng nội bộ; trả các trạm trong phạm vi người gọi), `POST /stations`, `PUT /stations/{id}` `{ parent_id, name, type, province, city, active }` – quyền `station.manage`; `type` `OPT|BRANCH`; cha không tồn tại → 404; tạo vòng (kể cả tự làm cha) → 422 `STATION_CYCLE`.
  - `GET /users` (`page`, `page_size`, `q` tìm trong `username`/`full_name`, `role`, `station_id`, `locked`), `GET /users/{id}`, `POST /users` `{ username, full_name, email?, phone?, locale, role_codes, station_ids, all_stations, customer_id? }` → 201 `{ user, temp_password }`, `PUT /users/{id}` (như trên, trừ `username`; thêm `locked`), `POST /users/{id}/reset-password` → 200 `{ temp_password }` – quyền `user.manage`. Không trả `password_hash`.
  - Quy tắc: có vai trò `CUSTOMER_SIGNER` mà thiếu `customer_id` → 422 `SIGNER_CUSTOMER_REQUIRED`; `CUSTOMER_SIGNER` có `station_ids` hoặc `all_stations` → 422 `SIGNER_NO_STATIONS`; `CUSTOMER_SIGNER` đi kèm bất kỳ vai trò nào khác → 422 `SIGNER_ROLE_EXCLUSIVE`; người không có vai trò `CUSTOMER_SIGNER` mà có `customer_id` → 422 `CUSTOMER_ONLY_FOR_SIGNER`; có vai trò `ADMIN` mà không bật `all_stations` → 422 `ADMIN_REQUIRES_ALL_STATIONS` (D45, kiểm sau các bước phân quyền 403); gỡ vai trò `ADMIN` hoặc khóa người dùng `ADMIN` cuối cùng còn hoạt động → 422 `LAST_ADMIN`. Tạo mới và cấp lại mật khẩu đặt `must_change_password = true`; cấp lại mật khẩu còn xóa khóa tạm và thu hồi mọi phiên; `locked = true` thu hồi mọi phiên.
  - CLI `pnpm --filter @vpm/api admin:create -- --username <u> --full-name <tên>`: tạo người dùng `ADMIN` + `all_stations`, in mật khẩu tạm một lần, nhật ký `source = 'SYSTEM'`; tên đã có → báo lỗi, không đổi gì.

- [ ] **Bước 1: Viết kiểm thử thất bại:**
  - `scope.test.ts` với cây `HN → HN-1 → HN-1a`, `HCM`: gán `HN` → `stationIds` = [HN, HN-1, HN-1a]; gán `HN-1` → [HN-1, HN-1a]; gán `HN-1a` và `HCM` → [HN-1a, HCM]; `all_stations` → `allStations: true`; trạm con ngừng hoạt động vẫn nằm trong phạm vi.
  - `stations.e2e.test.ts`: đặt cha của `HN` là `HN-1a` → 422 `STATION_CYCLE`; tự làm cha → 422; người có phạm vi `HN-1` gọi `GET /stations` chỉ thấy `HN-1`, `HN-1a`; `COORD` gọi `POST /stations` → 403.
  - `roles.e2e.test.ts`: `PUT` vai trò `COORD` thêm `sla.manage` → người `COORD` gọi được API cần `sla.manage` (dùng một route kiểm thử đăng ký riêng trong test app); quyền lạ `x.y` → 400; sửa `ADMIN` → 422 `ROLE_PROTECTED`; mỗi lần sửa có dòng `audit_log` `entity='role'`.
  - `users.e2e.test.ts`: tạo người dùng → có `temp_password`, đăng nhập bằng mật khẩu đó → `must_change_password: true`; `GET /me` trả `roles`, `permissions`, `stations` đúng; `CUSTOMER_SIGNER` thiếu `customer_id` → 422; có `station_ids` → 422 `SIGNER_NO_STATIONS`; `role_codes: ['CUSTOMER_SIGNER','COORD']` → 422 `SIGNER_ROLE_EXCLUSIVE`; `COORD` có `customer_id` → 422 `CUSTOMER_ONLY_FOR_SIGNER`; gỡ `ADMIN` của ADMIN cuối → 422 `LAST_ADMIN`; cấp lại mật khẩu → phiên cũ của người đó 401, `audit_log` ghi `password_hash` là `***`; khóa người dùng → phiên của họ 401; `COORD` gọi `GET /users` → 403; thân trả về không có `password_hash`.
- [ ] **Bước 2: Chạy** → FAIL. **Bước 3: Viết** mã theo Interfaces; quyền tính ở mỗi yêu cầu từ CSDL (không lưu trong phiên) để sửa vai trò có hiệu lực ngay.
- [ ] **Bước 4: Chạy** lệnh kiểm tra xong → PASS. **Bước 5: Commit** – "M1: vai trò, quyền, cây trạm, phạm vi, người dùng".

---

### Task 4: Nhóm KTV, danh mục, cấu hình hệ thống và xem nhật ký

Độ khó: **vừa**. Căn cứ: FR-M1-05, 06, 10, 11; 3.2; 6.9; 7; D12, D38.

**Files:**
- Create: `packages/shared/src/{catalog.ts,schemas/teams.ts,schemas/catalog.ts}`
- Create: `apps/api/src/modules/m1-platform/core/catalog.service.ts`, `apps/api/src/modules/m1-platform/{teams.controller.ts,teams.service.ts,catalog.controller.ts,settings.controller.ts,audit.controller.ts}`
- Modify: `m1-platform/schema.ts` (bảng `team`, `catalog`; khóa ngoại `user.team_id`), migration mới + migration `--custom` khởi tạo danh mục; `core/scope.service.ts` (điền `ledTeamIds`); `users.service.ts`, `packages/shared/src/schemas/users.ts` (`team_id`, quy tắc trưởng nhóm và thành viên khi sửa người dùng); bổ sung sau Task 3: `roles.service.ts`, `core/caller-verification.service.ts`, `db/pg-utils.ts`, `config/env.ts`
- Test: `apps/api/test/m1/{teams.e2e.test.ts,catalog.e2e.test.ts,settings.e2e.test.ts,audit.e2e.test.ts,admin-lock-timeout.e2e.test.ts}`; sửa `roles.e2e.test.ts`

**Interfaces:**
- Consumes: `ScopeService`, `@RequirePermission`, `CallerVerificationService` (Task 3), `SettingsService` (Task 2), `AuditService` (Task 1).
- Produces (`@vpm/shared`): `CATALOG_GROUPS` – bản ghi nhóm → `{ extensible: boolean }`: `EQUIPMENT_STATUS`, `SERVICE_STATUS`, `BRANCH_TYPE`, `GENDER` (`extensible: false` – bộ giá trị cố định theo mục 7), `OS`, `EQUIPMENT_TYPE` (`extensible: true`); `CATALOG_LEGACY_CODES: Partial<Record<CatalogGroup, Record<string, string>>>` – theo từng nhóm, mã số cũ → mã mới (ví dụ `EQUIPMENT_STATUS['3'] = 'SUSPENDED_SERVICE'`), kèm `legacyCodeOf(group, code): string | null` cho chiều ngược (mục 7, ánh xạ hai chiều); `EQUIPMENT_SENSITIVE_FIELDS` = `list_price`, `sales_price`, `settlement_price`, `cost_price` (dùng để che nhật ký, Task 7 dùng lại).
- Produces (`apps/api`): `CatalogService.assertCode(group, code, opts?: { current?: string | null }): Promise<string>` – trả mã chuẩn của danh mục (so không phân biệt hoa thường); mã không có → 422 `CATALOG_CODE_UNKNOWN` (`details.field` do nơi gọi gắn); mã đã ngừng dùng → 422 `CATALOG_CODE_INACTIVE`, **trừ khi** bằng `opts.current` (giữ nguyên giá trị cũ khi sửa bản ghi).
- Khởi tạo danh mục (`code` – `label_en` – `label_vi`, mã số cũ theo thứ tự):
  - `EQUIPMENT_STATUS`: `IN_USE` In Use – Đang sử dụng; `TO_BE_INSTALLED` To be installed – Chờ lắp đặt; `SUSPENDED_SERVICE` Suspended Service – Tạm ngừng dịch vụ; `SCRAPPED` Scrapped – Đã thanh lý; `RETURNED_BACK` Returned Back – Đã trả lại; `DEMO`; `PILOT`; `TEST` (nhãn Việt giữ nguyên).
  - `SERVICE_STATUS`: `IN_SERVICE` In Service – Đang phục vụ; `OUT_OF_SERVICE` Out of Service – Ngừng phục vụ.
  - `BRANCH_TYPE`: `ONSITE` Onsite – Tại chi nhánh; `OFFSITE` Offsite – Ngoài chi nhánh; `TEST` TEST – Thử nghiệm.
  - `GENDER`: `MALE` Male – Nam; `FEMALE` Female – Nữ.
  - `OS`: `WIN_XP` Windows XP, `WIN_2000` Windows 2000, `WIN_NT` Windows NT, `WIN_XPE` Windows XPE, `WIN_7` Windows 7, `WIN_10` Windows 10 (không có mã số cũ).
  - `EQUIPMENT_TYPE`: để trống ở Task 4, Task 7 khởi tạo cùng `EQUIPMENT_LINE` theo D46.
- API:
  - `GET /teams?station_id=` – quyền `team.view` hoặc `team.manage`; người có `team.manage` thấy các nhóm thuộc trạm trong phạm vi mình, người chỉ có `team.view` (`TEAM_LEAD`) thấy nhóm mình phụ trách hoặc là thành viên; mỗi nhóm kèm danh sách thành viên `{ id, full_name }`.
  - `POST /teams` `{ station_id, name, lead_user_id, active }`, `PUT /teams/{id}` `{ name, lead_user_id, active, member_ids }` – quyền `team.manage`; trạm của nhóm ngoài phạm vi người gọi → 404.
  - `GET /teams/candidates?station_id=` – quyền `team.manage`; `station_id` ngoài phạm vi người gọi → 404; người dùng nội bộ có phạm vi trạm chứa `station_id` `{ id, username, full_name, roles, team_id }` (để chọn trưởng nhóm, thành viên mà không mở `GET /users`).
  - `GET /catalog/{group}?include_inactive=` (mọi người dùng đã đăng nhập), `PUT /catalog/{group}` `{ items: [{ code, parent_code?, label_vi, label_en, sort, active }] }` – quyền `catalog.manage`; thêm hoặc sửa từng mã, mã không có trong danh sách giữ nguyên, **không xóa mã**; `code` khớp `^[A-Za-z0-9_.-]{1,40}$`, duy nhất trong nhóm không phân biệt hoa thường; nhóm lạ → 404.
  - `GET /settings`, `PUT /settings` `{ <khóa>: <giá trị> }` – quyền `settings.manage`; trả mỗi khóa `{ value, default }`.
  - `GET /audit?entity=&entity_id=&user_id=&from=&to=&page=&page_size=` – quyền `audit.view`; sắp `at` giảm dần rồi `id` giảm dần.
- Quy tắc nhóm (D12, D38): `lead_user_id` phải có vai trò `TEAM_LEAD` → 422 `TEAM_LEAD_NOT_ELIGIBLE`; `team.station_id` phải nằm trong phạm vi trạm của trưởng nhóm → 422 `TEAM_LEAD_OUT_OF_SCOPE`; mỗi `member_ids` phải là người dùng nội bộ (không phải `CUSTOMER_SIGNER`) có phạm vi trạm chứa `team.station_id`, sai hoặc `id` không tồn tại → 422 `TEAM_MEMBER_OUT_OF_SCOPE` (`details.user_ids`, cùng một mã để không dò được người dùng ngoài phạm vi); chỉ sau khi qua kiểm phạm vi mới kiểm thành viên đang ở một nhóm khác còn hoạt động → 409 `CONFLICT` (`details.user_id`); bỏ thành viên khỏi danh sách thì `user.team_id = null`. `POST/PUT /users` (Task 3) nhận thêm `team_id?: number | null` (FR-M1-02) với đúng các quy tắc này; đổi trạm của một thành viên làm phạm vi của họ không còn chứa trạm của nhóm → 422 `TEAM_MEMBER_OUT_OF_SCOPE`. `ledTeamIds` gồm **mọi** nhóm có `lead_user_id` = người đó, kể cả nhóm ngừng hoạt động (đúng định nghĩa mục 3.2). Khi sửa người dùng (Task 3): gỡ vai trò `TEAM_LEAD` của người đang làm trưởng nhóm → 422 `TEAM_LEAD_NOT_ELIGIBLE`; đổi trạm làm trạm của một nhóm họ phụ trách ra ngoài phạm vi → 422 `TEAM_LEAD_OUT_OF_SCOPE` (`details.team_ids`).
- Danh mục (FR-M1-06): nhóm `extensible: false` thêm mã mới → 422 `CATALOG_NOT_EXTENSIBLE`; mọi nhóm sửa nhãn, `sort` và ngừng dùng (`active = false`) được.
- `GET /audit`: người gọi không có `equipment.view_sensitive` thấy `old_value`/`new_value` của dòng `entity = 'equipment'` có `field` thuộc `EQUIPMENT_SENSITIVE_FIELDS` là `***`; người không có `customer.manage` thấy mọi dòng `entity = 'customer_config'` là `***`; người không có `user.manage` thấy `old_value`/`new_value` của dòng `entity = 'user'` có `field` là `email` hoặc `phone` là `***` (CSDL vẫn lưu giá trị thật theo FR-M1-05). Mọi quy tắc che: giá trị khác `null` đổi thành `***`, giữ nguyên `null`.
- **Bổ sung sau Task 3 (chủ dự án chốt 14/12/2026):**
  - Khóa bộ quyền vai trò `CUSTOMER_SIGNER` (dùng mã `ROLE_PROTECTED`; vai trò `ADMIN` giữ nguyên khóa toàn bộ như Task 3): `PUT /roles/{id}` gửi `permissions` khác `[]` cho `CUSTOMER_SIGNER` → 422 `ROLE_PROTECTED` (kiểm sau bước phân quyền 403 của người gọi); chỉ sửa `name_vi`/`name_en` vẫn được (quyền ký ticket do mã cấp ở GĐ3).
  - Mọi thao tác ghi phân quyền và nhóm KTV (Task 3 và `POST /teams`, `PUT /teams/{id}` của task này; không áp cho `PUT /catalog/{group}`, `PUT /settings`) đi qua `CallerVerificationService.verifyInTx`: đặt thời hạn chờ khóa ngay sau `BEGIN` theo biến `ADMIN_LOCK_TIMEOUT_MS` (mặc định `5000`, dùng `set_config('lock_timeout', '<ms>ms', true)` vì `SET LOCAL` không nhận tham số `$1`) rồi lấy khóa `RBAC_ADMIN`; mọi lỗi hết thời gian chờ khóa trong giao dịch (SQLSTATE `55P03`, kể cả ở bước `FOR UPDATE` sau khóa advisory) → `429 RATE_LIMITED` (`details: { reason: 'LOCK_TIMEOUT' }`), giao dịch rollback, không ghi gì.

- [ ] **Bước 1: Viết kiểm thử thất bại:**
  - `teams.e2e.test.ts`: trưởng nhóm có trạm `HN` lập nhóm ở `HN-1a` → 201 (kế thừa D37); lập ở `HCM` → 422 `TEAM_LEAD_OUT_OF_SCOPE`; trưởng nhóm không có vai trò `TEAM_LEAD` → 422; một người phụ trách 2 nhóm → `ScopeService.forUser` trả `ledTeamIds` đủ 2 nhóm; `COORD` phạm vi `HCM` sửa nhóm ở `HN` → 404; thành viên đã ở nhóm khác → 409; thành viên là KTV trạm `HCM` cho nhóm ở `HN` → 422 `TEAM_MEMBER_OUT_OF_SCOPE`, `id` 99999 → cùng mã; `TEAM_LEAD` `GET /teams` chỉ thấy nhóm mình, `POST /teams` → 403; `GET /teams/candidates?station_id=<HN-1a>` thấy KTV gán `HN`, không thấy KTV `HCM`; `COORD` phạm vi `HN` gọi với `station_id` của `HCM` → 404; `ADMIN` `PUT /users/{id}` `{ team_id }` gán KTV vào nhóm → 200, gán vào nhóm ở trạm ngoài phạm vi của KTV → 422 `TEAM_MEMBER_OUT_OF_SCOPE`; đổi trạm của thành viên ra ngoài trạm của nhóm → 422 `TEAM_MEMBER_OUT_OF_SCOPE`; trưởng nhóm có 1 nhóm ngừng hoạt động vẫn tính trong `ledTeamIds` (mục 3.2); gỡ trạm `HN` của trưởng nhóm qua `PUT /users/{id}` → 422 `TEAM_LEAD_OUT_OF_SCOPE`.
  - `catalog.e2e.test.ts`: `GET /catalog/EQUIPMENT_STATUS` trả 8 mã đúng thứ tự mục 7; thêm `WIN_11` vào `OS` → 200; thêm mã vào `GENDER` → 422 `CATALOG_NOT_EXTENSIBLE`; ngừng dùng `DEMO` → 200 và `CatalogService.assertCode('EQUIPMENT_STATUS','DEMO')` → 422 `CATALOG_CODE_INACTIVE`, nhưng với `{ current: 'DEMO' }` → `'DEMO'`; thêm `win_xp` vào `OS` → 409 (trùng không phân biệt hoa thường); sửa `label_vi` của `IN_USE` → 200 kèm nhật ký; `ENG` gọi `PUT` → 403.
  - `settings.e2e.test.ts`: `GET /settings` có đủ 8 khóa với `default`; `PUT { "auth.lockout_minutes": 0 }` → 400; `PUT { "auth.max_failed_logins": 3 }` rồi đăng nhập sai 3 lần → khóa.
  - `audit.e2e.test.ts`: sau khi sửa một trạm, `GET /audit?entity=station&entity_id=<id>` có dòng với `old_value`/`new_value` đúng; `COORD` gọi → 200; `ENG` gọi → 403; `page_size=201` → 400; dòng tự dựng `entity='equipment', field='sales_price'` hiện giá trị thật với `ADMIN`, `***` với `COORD`; sửa `email` và `phone` một người dùng rồi `GET /audit?entity=user` → `ADMIN` thấy giá trị thật, `COORD` thấy `***` (trường `null` giữ `null`).
  - `roles.e2e.test.ts` (bổ sung): `PUT /roles/<id CUSTOMER_SIGNER>` thêm `customer.view` → 422 `ROLE_PROTECTED`, bộ quyền không đổi; chỉ sửa `name_vi` → 200.
  - `admin-lock-timeout.e2e.test.ts` (chỉ chạy khi có `TEST_DATABASE_URL`, trong job `api-postgres`; `describe.skipIf(!process.env['TEST_DATABASE_URL'])` vì PGlite chỉ có một kết nối – được phép theo kế hoạch này): tạo app với `ADMIN_LOCK_TIMEOUT_MS: '200'`, một giao dịch giữ `RBAC_ADMIN` quá 200 ms, yêu cầu `PUT /users/{id}` song song → 429 `RATE_LIMITED` kèm `details.reason = 'LOCK_TIMEOUT'`, dữ liệu và `audit_log` không đổi.
- [ ] **Bước 2: Chạy** → FAIL. **Bước 3: Viết** mã. **Bước 4: Chạy** lệnh kiểm tra xong → PASS. **Bước 5: Commit** – "M1: nhóm KTV, danh mục, cấu hình, xem nhật ký".

---

### Task 5: M2 – Khách hàng, chi nhánh, người liên hệ và cấu hình khách hàng

Độ khó: **vừa**. Căn cứ: FR-M2-01 … 05, 07, 08; 3.2 (`CUSTOMER_SIGNER`); 6.2, 6.4 (`customer_config`); D7, D9, D10, D25, D40.

**Files:**
- Create: `packages/shared/src/{text.ts,schemas/customers.ts}`
- Create: `apps/api/src/modules/m2-customers/{m2.module.ts,schema.ts,customers.controller.ts,customers.service.ts,branches.service.ts,contacts.service.ts,customer-config.service.ts}`
- Modify: `apps/api/src/db/schema.ts`; `m1-platform/schema.ts` (bảng `user_branch`, khóa ngoại `user.customer_id`, K10); `m1-platform/users.service.ts`, `packages/shared/src/schemas/users.ts` (`branch_ids`); `m1-platform/m1.module.ts` (nhập `M2Module`); migration mới
- Test: `packages/shared/test/text.test.ts`, `apps/api/test/m2/{customers.e2e.test.ts,contacts.e2e.test.ts,customer-config.e2e.test.ts,signer-branches.e2e.test.ts}`

**Interfaces:**
- Produces (`@vpm/shared`): `normalizeText(v: string | null | undefined): string | null` – cắt khoảng trắng đầu cuối, bỏ mọi dấu `'` đứng đầu rồi cắt lại, chuỗi rỗng → `null` (FR-M2-05); `digitsOnly(s: string): string`; `BANK_NOTIFY_EVENTS` = `NEW`, `ASSIGN`, `PAUSE`, `ARRIVED`, `SOLVING`, `SOLVED`, `APPROVAL` (7 sự kiện D9/D40: tạo mới, điều phối, tạm dừng, đến nơi, bắt đầu sửa, đã giải quyết, chờ duyệt); `SIGNATURE_STAGES` = `BEFORE_SUBMIT`, `AT_APPROVAL`, `BOTH`; `CUSTOMER_LEVELS` = `VIP`, `MEDIUM`, `NORMAL`.
- Produces (`apps/api`): `CustomersService.exists(id): Promise<boolean>`, `BranchesService.belongsTo(branchId, customerId): Promise<boolean>`, `ContactsService.belongTo(contactIds: number[], customerId): Promise<boolean>` (Task 6, 7, 8 dùng).
- Bảng theo đặc tả 6.2: `customer` (không có trường tài khoản ngân hàng, D25; `level` cho phép `null`), `branch` (`type` là mã `BRANCH_TYPE`, kiểm bằng `CatalogService.assertCode`; `latitude`/`longitude` `numeric(9,6)`, trong khoảng ±90/±180), `contact` (`gender` là mã `GENDER`); `customer_config` (`customer_id` khóa chính; `signature_stage` cho phép `null` = chưa cấu hình; `bank_notify_config`, `d10_review_rules` kiểu `jsonb`).
- API (đặc tả 9.2: quyền đọc khách hàng/chi nhánh/liên hệ `customer.view`, ghi khách hàng/chi nhánh `customer.manage`, ghi liên hệ `contact.manage`; **cấu hình khách hàng đọc và ghi đều `customer.manage`**):
  - `GET /customers?q=&active=` (tìm `name`/`alias` chứa `q`, không phân biệt hoa thường; ký tự `%` `_` trong `q` được thoát), `GET /customers/{id}`, `POST /customers`, `PUT /customers/{id}`.
  - `GET/POST /customers/{id}/branches`, `PUT /customers/{id}/branches/{branchId}`.
  - `GET /customers/{id}/contacts?q=` (`q` khớp `name` hoặc – khi `q` có từ 3 chữ số – khớp chữ số của một trong ba SĐT), `POST /customers/{id}/contacts`, `PUT /customers/{id}/contacts/{contactId}`.
  - `GET /customers/{id}/config` – chưa lưu thì trả mặc định `{ signature_stage: null, bank_notify_config: { to: [], cc: [], events: <7 sự kiện = false> }, d10_review_rules: DEFAULT_REVIEW_RULES, is_default: true }` (`DEFAULT_REVIEW_RULES` nhập từ `@vpm/email-parser`); `PUT /customers/{id}/config` lưu cả bản (`to`, `cc` tối đa 20 địa chỉ email hợp lệ mỗi danh sách; `d10_review_rules` tối đa 50 quy tắc `{ match: 'prefix' | 'contains', pattern }`, `pattern` 1–200 ký tự sau khi cắt).
  - Người dùng (`POST /users` và `PUT /users/{id}` của Task 3) nhận thêm `branch_ids` – chỉ cho `CUSTOMER_SIGNER` (người khác gửi → 422 `CUSTOMER_ONLY_FOR_SIGNER`); chi nhánh không thuộc `user.customer_id` → 422 `BRANCH_NOT_OF_CUSTOMER`; `customer_id` không tồn tại → 422 `CUSTOMER_NOT_FOUND`; đổi `customer_id` mà không gửi `branch_ids` mới → xóa `user_branch` cũ. Không có dòng `user_branch` = toàn bộ chi nhánh của khách hàng (mục 3.2).
- Mọi trường chữ đi qua `normalizeText` trước khi kiểm bắt buộc và lưu; bắt buộc: khách hàng `name`, `register_address`; chi nhánh `name`, `type`; liên hệ `name`, `gender`, `mobile_phone`.

- [ ] **Bước 1: Viết kiểm thử thất bại:**
  - `text.test.ts`: `normalizeText("  'Ngân hàng A ")` → `'Ngân hàng A'`; `"''B"` → `'B'`; `'   '` → `null`; `undefined` → `null`; `digitsOnly('0900.000 123')` → `'0900000123'`.
  - `customers.e2e.test.ts`: tạo khách hàng tên `"'TPBank Test "` → lưu `'TPBank Test'`; thiếu `register_address` → 400; gửi trường `bank_account` → 400 (zod `strict`); tìm `q=tpb` thấy; `q=%` không trả tất cả; chi nhánh tọa độ `latitude: 91` → 400; `type: 'XYZ'` → 400; `COORD` đọc được, `COORD` tạo khách hàng → 403.
  - `contacts.e2e.test.ts`: tìm `q=000123` khớp liên hệ có SĐT `0900 000 123`; thiếu `mobile_phone` → 400; `COORD` tạo liên hệ → 201 kèm nhật ký.
  - `customer-config.e2e.test.ts`: `GET` khách hàng mới → `is_default: true`, có 2 quy tắc D10 mặc định; `COORD` `GET` → 403; `PUT` sự kiện lạ `CLOSE` → 400; `match: 'regex'` → 400; lưu rồi `GET` → đúng giá trị, `is_default: false`; `COORD` xem `GET /audit?entity=customer_config` thấy `***`, `ADMIN` thấy giá trị.
  - `signer-branches.e2e.test.ts`: `POST /users` tạo `CUSTOMER_SIGNER` kèm `branch_ids` đúng khách hàng → 201 và `user_branch` có dòng ngay; gán chi nhánh của khách hàng khác → 422 `BRANCH_NOT_OF_CUSTOMER`; đổi `customer_id` → `user_branch` cũ bị xóa.
- [ ] **Bước 2: Chạy** → FAIL. **Bước 3: Viết** mã. **Bước 4: Chạy** lệnh kiểm tra xong → PASS. **Bước 5: Commit** – "M2: khách hàng, chi nhánh, liên hệ, cấu hình khách hàng".

---

### Task 6: M4 – Mức SLA, giờ cam kết, lịch làm việc, ngày lễ và cấu hình SLA

Độ khó: **vừa** (có phiên bản và thứ tự chọn lịch – dễ sai âm thầm). Căn cứ: FR-M4-01 … 05; 6.4; 11.6; D17, D22, D41, D50.

**Files:**
- Create: `packages/shared/src/schemas/sla.ts`
- Create: `apps/api/src/modules/m4-sla-config/{m4.module.ts,schema.ts,sla-levels.controller.ts,sla-levels.service.ts,calendars.controller.ts,calendars.service.ts,sla-config.controller.ts,sla-config.service.ts}`
- Modify: `apps/api/src/db/schema.ts`; migration mới + migration `--custom` khởi tạo
- Test: `apps/api/test/m4/{sla-levels.e2e.test.ts,calendars.e2e.test.ts,calendar-resolve.test.ts,sla-config.e2e.test.ts}`

**Interfaces:**
- Consumes: `StationsService.ancestorIds` (Task 3), `CustomersService.exists` (Task 5). Toàn bộ API của task chỉ `ADMIN` (`sla.manage`, đặc tả 9.2).
- Bảng theo đặc tả 6.4. **Phiên bản (FR-M4-04):** dòng `sla_commitment`, `work_calendar` (kèm `holiday` của nó) và `sla_config` không bao giờ bị sửa; mỗi lần đổi chèn dòng mới `version + 1` (`rule_version + 1` với `sla_config`); gửi giá trị giống phiên bản mới nhất thì không tạo phiên bản. Mỗi lệnh ghi gửi kèm `base_version` = phiên bản mới nhất người gọi đã đọc (`null` khi chưa có); lệch → 409 `STALE_VERSION`. `sla_commitment` duy nhất `(sla_level_id, with_part, version)`; giờ `numeric(6,2)` lớn hơn 0 và không quá 1000; `early_arrival_warn_minutes` cho phép `null` (= dùng ngưỡng của `sla_config`, D17). `work_calendar` duy nhất `(customer_id, station_id, version)` với `NULLS NOT DISTINCT`; giờ dạng `HH:MM`, `end > start`; thứ Bảy, Chủ nhật cho phép `null` cả cặp (= nghỉ), không được `null` một nửa; `timezone` chỉ nhận `'+07:00'`. `holiday` thuộc một phiên bản lịch, duy nhất `(calendar_id, date)`; tạo phiên bản lịch mới thì chép ngày lễ sang (đổi ngày lễ cũng là tạo phiên bản mới). `sla_config` duy nhất `(customer_id, rule_version)`, phiên bản đầu `rule_version` 1; mặc định `feedback_threshold_minutes` 30, `early_arrival_warn_minutes` 180, `subtract_pause` `false`, `running_hours_per_day` 13 (ticket GĐ3 lưu `rule_version` đã dùng để tính lại được).
- Khởi tạo: `sla_level` `Service Level A` … `D` (chưa có giờ cam kết – ánh xạ hợp đồng còn chờ, mục 16.2 dòng 2); lịch mặc định hệ thống (`customer_id` và `station_id` đều `null`): thứ Hai–Sáu 08:30–18:00, thứ Bảy 08:30–12:00, Chủ nhật nghỉ, `+07:00`, `version` 1, `effective_from` `2000-01-01T00:00:00+07:00`, không ngày lễ.
- Produces (`apps/api`): `CalendarsService.resolve(customerId: number | null, stationId: number | null, at: Date): Promise<ResolvedCalendar>` – thử lần lượt (1) khách hàng + trạm → (2) khách hàng → (3) trạm → (4) mặc định (FR-M4-03, D50, PR #73). Ở (1) và (3), mỗi lượt đều xét từ trạm của máy qua các trạm cha đến gốc. Với từng lịch, lấy phiên bản có `effective_from ≤ at`, sắp `effective_from` giảm dần rồi `version` giảm dần, lấy dòng đầu. Nếu chưa có phiên bản hiệu lực tại `at`, thử lịch tiếp theo trong thứ tự trên. `SlaConfigService.current(customerId)` (phiên bản mới nhất hoặc mặc định). `interface ResolvedCalendar { calendarId: number; version: number; scope: 'CUSTOMER_STATION' | 'CUSTOMER' | 'STATION' | 'DEFAULT'; weekday: [string, string]; saturday: [string, string] | null; sunday: [string, string] | null; holidays: string[] }`. `SlaLevelsService.currentCommitment(levelId, withPart)`.
- API (quyền `sla.manage`; M3 lấy tên mức SLA qua `SlaLevelsService`, không qua API):
  - `GET /sla/levels` → mỗi mức kèm `commitments: { without_part, with_part }` (phiên bản mới nhất hoặc `null`); `POST /sla/levels` `{ name }`; `PUT /sla/levels/{id}` `{ name?, active?, commitments?: [{ with_part, response_hours, handling_hours, tat_hours, early_arrival_warn_minutes, base_version }] }` – `base_version` khác phiên bản mới nhất (hoặc khác `null` khi chưa có) → 409 `STALE_VERSION`; giá trị không đổi thì không tạo phiên bản.
  - `GET /sla/calendars` (phiên bản mới nhất của mỗi phạm vi), `GET /sla/calendars/{id}` (một phiên bản + ngày lễ), `POST /sla/calendars` `{ customer_id, station_id, weekday_start, …, effective_from?, holidays: [{ date, name }] }` – phạm vi đã có lịch → 409 `CONFLICT`; `PUT /sla/calendars/{id}` (thân như `POST` + `base_version`, không đổi phạm vi; `id` là phiên bản bất kỳ của phạm vi dùng làm bản gốc để chép, kể cả phiên bản đang hiệu lực khi đã có phiên bản tương lai) – tạo phiên bản mới với `effective_from` gửi lên (mặc định lúc gọi); `GET /sla/holidays?calendar_id=`; `PUT /sla/holidays` `{ calendar_id, base_version, effective_from?, holidays }` – tạo phiên bản lịch mới chép giờ của `calendar_id`, thay danh sách ngày lễ (đặc tả 9.2).
  - `GET /customers/{id}/sla-config` (chưa lưu → mặc định kèm `is_default: true`), `PUT /customers/{id}/sla-config` (kèm `base_version`); khách hàng không tồn tại → 404.

- [ ] **Bước 1: Viết kiểm thử thất bại:**
  - `sla-levels.e2e.test.ts`: `GET` trả 4 mức A–D, `commitments` đều `null`; khai báo `4/4/8` (không thay linh kiện) và `4/14/18` (có thay) cho mức A → mỗi loại `version` 1; sửa giờ phản hồi thành 8 với `base_version: 1` → `version` 2 và dòng `version` 1 vẫn còn nguyên; gửi lại `base_version: 1` → 409 `STALE_VERSION`; gửi đúng giá trị cũ → không tạo phiên bản; `tat_hours: 0` → 400.
  - `calendars.e2e.test.ts`: lịch mặc định có sẵn; tạo lịch khách hàng A; tạo lần hai cùng phạm vi → 409; `PUT /sla/holidays` thêm `2027-01-01` → phiên bản 2 có ngày lễ, phiên bản 1 không; gửi `base_version: 1` lần nữa → 409 `STALE_VERSION`; tạo phiên bản 3 `effective_from` năm sau rồi `PUT` từ phiên bản 2 (`base_version: 3`, `effective_from` hôm nay) → phiên bản 4, `resolve` hôm nay trả phiên bản 4; `saturday_start` có mà `saturday_end` `null` → 400; `weekday_end` 08:00 < `weekday_start` → 400.
  - `calendar-resolve.test.ts`: có lịch (khách hàng A + trạm HN), (A), (trạm HN), mặc định → `resolve(A, HN)` = `CUSTOMER_STATION`; `resolve(A, HCM)` = `CUSTOMER`; `resolve(B, HN)` = `STATION`; `resolve(B, HCM)` = `DEFAULT`; lịch (A) có `effective_from` ngày mai → `resolve(A, HCM, bây giờ)` = `DEFAULT`; hai phiên bản của (A) → lấy phiên bản hiệu lực tại `at`, không lấy phiên bản sau `at`; hai phiên bản cùng `effective_from` → lấy `version` lớn hơn.
  - `calendar-resolve.test.ts` (Q7): lịch khách hàng + trạm cha ưu tiên hơn lịch riêng của khách hàng. Lịch riêng của khách hàng ưu tiên hơn lịch trạm. Trong mỗi lượt xét trạm, ưu tiên trạm gần máy nhất có lịch hiệu lực, bỏ qua lịch chưa hiệu lực và tiếp tục lên gốc.
  - `sla-config.e2e.test.ts`: `GET` khách hàng mới → `{ feedback_threshold_minutes: 30, early_arrival_warn_minutes: 180, subtract_pause: false, running_hours_per_day: 13, is_default: true }`; `PUT` hai lần (giá trị khác nhau) → `rule_version` 1 rồi 2, dòng `rule_version` 1 vẫn còn nguyên giá trị cũ; `PUT` với `base_version: 1` lần nữa → 409 `STALE_VERSION`; `PUT` giá trị không đổi → không tạo phiên bản; khách hàng 9999 → 404; `COORD` → 403.
- [ ] **Bước 2: Chạy** → FAIL. **Bước 3: Viết** mã. **Bước 4: Chạy** lệnh kiểm tra xong → PASS. **Bước 5: Commit** – "M4: mức SLA, lịch làm việc, ngày lễ, cấu hình SLA có phiên bản".

---

### Task 7: M3 – Thiết bị, tra cứu theo mã, liên hệ và cấu hình module

Độ khó: **phức tạp** (phạm vi trạm, trường nhạy cảm, mã hóa). Căn cứ: FR-M3-01, 02, 04, 05, 06; 5.3.1; 6.3; 3.3 (trường nhạy cảm); D3, D46–D49; K8.

**Files:**
- Create: `packages/shared/src/{equipment.ts,schemas/equipment.ts}`
- Create: `apps/api/src/common/crypto.ts`, `apps/api/src/modules/m3-equipment/{m3.module.ts,schema.ts,equipment.controller.ts,equipment.service.ts,equipment-lookup.service.ts,equipment-dto.ts}`
- Modify: `apps/api/src/config/env.ts` (`DATA_KEYS`, `DATA_KEY_CURRENT`), `.env.example`, `apps/api/src/db/schema.ts`, `packages/shared/src/catalog.ts` (thêm `EQUIPMENT_LINE` vào `CATALOG_GROUPS`); migration mới (+ `--custom` khởi tạo `EQUIPMENT_LINE` và `EQUIPMENT_TYPE` theo D46)
- Test: `apps/api/test/{crypto.test.ts,m3/equipment.e2e.test.ts,m3/equipment-scope.e2e.test.ts,m3/lookup.e2e.test.ts,m3/sensitive.e2e.test.ts}`

**Interfaces:**
- Consumes: `ScopeService` (Task 3), `CatalogService`, `EQUIPMENT_SENSITIVE_FIELDS` (Task 4), `CustomersService`, `BranchesService`, `ContactsService` (Task 5), `SlaLevelsService` (Task 6).
- Produces (`@vpm/shared`): `EQUIPMENT_LOOKUP_RESULTS` = `TIM_THAY`, `KHONG_TIM_THAY`, `KHONG_CON_SU_DUNG`, `NHIEU_KET_QUA`; `EQUIPMENT_NO_TYPES` = `1` (Equipment S/N), `2` (Terminal No.); `IN_USE_STATUSES = ['IN_USE']` (Q3, D47).
- Khởi tạo `EQUIPMENT_LINE` gồm `VTM`, `CDM`, `CRS`, `ATM`, `EKYC` (nhãn "eKYC") và `EQUIPMENT_TYPE` gồm các mã model ở mục 7. Gán `parent_code` theo ánh xạ `S005` → `EKYC`, `CDMP5500` → `CDM`, `I60XL` → `VTM`, `H68VL` → `VTM`, `CRS` → `CRS`. Các mã khác để `parent_code = NULL` cho `ADMIN` bổ sung trên màn hình danh mục. Dòng máy suy từ `equipment_type`, không lưu riêng trên `equipment`.
- Produces (`apps/api`):
  - `encryptSecret(plain: string): Buffer`, `decryptSecret(buf: Buffer): string` theo K8 (bản mã bị sửa → ném lỗi).
  - `EquipmentLookupService.lookup(noType: 1 | 2, code: string, scope?: UserScope): Promise<{ result: EquipmentLookupResult; items: LookupItem[] }>` – không truyền `scope` là tra toàn hệ thống (bộ đọc thư GĐ2 dùng). `LookupItem` **chỉ** gồm `equipment_id, serial_no, terminal_no, customer {id,name}, branch {id,name,address}, equipment_type, model, station {id,name}, equipment_status, warranty_start, warranty_end, sla_level {id,name}` (5.3.1 quy tắc 3). `branch`, `sla_level` và `equipment_status` có thể là `null` (D47, D48).
- Quy tắc tra cứu (5.3.1): cắt khoảng trắng đầu cuối; rỗng → `KHONG_TIM_THAY`; `noType` khác 1, 2 → 400; so **chuỗi chính xác** với `serial_no` (loại 1) hoặc `terminal_no` (loại 2), không bỏ số 0 đầu, không ép số; 0 kết quả → `KHONG_TIM_THAY`; từ 2 kết quả (cùng hay khác khách hàng) → `NHIEU_KET_QUA` kèm toàn bộ danh sách; 1 kết quả có `equipment_status` thuộc `IN_USE_STATUSES` → `TIM_THAY`, còn lại (kể cả trống trạng thái) → `KHONG_CON_SU_DUNG`.
- Nhật ký module và liên hệ theo máy: `entity_id` luôn là **id máy**; `equipment_module` ghi `field = 'module'`, `old_value`/`new_value` là JSON của module bị gỡ/thêm (không dựa vào `equipment_module.id` vì nhập lại đổi id); `equipment_contact` ghi `field = 'contact_id'`, `old_value` = id gỡ, `new_value` = id thêm.
- Bảng `equipment` đúng cột đặc tả 6.3 (`serial_no` duy nhất; giá `numeric(14,2)`; `bios_password_enc` `bytea`; `equipment_status`, `branch_id`, `sla_level_id` cho phép `NULL`; `station_id` và `customer_id` bắt buộc). Mức SLA gán theo từng máy. Gợi ý hoặc gán hàng loạt theo model để sau GĐ1 (D49). `equipment_module` (thêm `id`; `parent_id` trỏ `equipment_module.id` cùng thiết bị; `ticket_id` chưa có khóa ngoại – bảng ticket ở GĐ3); `equipment_contact` khóa chính `(equipment_id, contact_id)`.
- Kiểm khi lưu: chữ qua `normalizeText` (`terminal_no` rỗng → `null`), **trừ** `bios_password` (giữ nguyên từng ký tự); `bios_password` không gửi → giữ nguyên, `null` hoặc `''` → xóa, chuỗi khác → `encryptSecret` rồi lưu; `serial_no` trùng → 409 `CONFLICT` (`details.field = 'serial_no'`); `equipment_type` và các mã `equipment_status`, `service_status`, `os` có giá trị được kiểm bằng `CatalogService.assertCode` (truyền giá trị hiện tại làm `current` khi sửa, nên máy cũ giữ được mã đã ngừng dùng) và lưu đúng mã chuẩn của danh mục; thiếu `station_id` khi tạo → 400; `station_id` mới (khi tạo hoặc đổi) không tồn tại hoặc ngoài phạm vi người gọi → 404 (một mã, kiểm trước các quy tắc khác); `customer_id` không tồn tại → 422 `CUSTOMER_NOT_FOUND`; `branch_id` có giá trị nhưng không thuộc `customer_id` → 422 `BRANCH_NOT_OF_CUSTOMER`; `sla_level_id` có giá trị nhưng mức không tồn tại hoặc đã ngừng → 422 `SLA_LEVEL_INVALID`.
- API (đọc `equipment.view`, ghi `equipment.manage`; luôn lọc theo phạm vi trạm người gọi, ngoài phạm vi → 404):
  - `GET /equipment` lọc `serial_no`, `terminal_no` (chứa, không phân biệt hoa thường), `equipment_type`, `equipment_line` (theo `parent_code` của mã model), `station_id`, `customer_id`, `branch_id`, `equipment_status`, `service_status`, `has_modules`, `sla_level_id`, `has_sla` (có/không có mức SLA), `contract_no` (FR-M3-02); sắp theo `serial_no`.
  - `GET /equipment/{id}` (kèm tên khách hàng, trạm, chi nhánh (nếu có), mức SLA (nếu có); danh sách liên hệ; số module; `has_bios_password`), `POST /equipment`, `PUT /equipment/{id}` (nhận `bios_password` dạng chữ, lưu bằng `encryptSecret`).
  - `GET /equipment/{id}/modules` (cây lồng `children`), `GET /equipment/{id}/log` (nhật ký `entity` `equipment`, `equipment_module`, `equipment_contact` có `entity_id` = id máy; che giá như mục Ràng buộc chung), `GET /equipment/{id}/tickets` (trả `{ total: 0, items: [] }` đến GĐ3), `GET /equipment/{id}/contacts`, `PUT /equipment/{id}/contacts` `{ contact_ids }` (quyền `contact.manage`; liên hệ khác khách hàng của máy → 422 `CONTACT_NOT_OF_CUSTOMER`).
  - `GET /equipment/lookup?no_type=&code=` (lọc theo phạm vi người gọi).
  - `GET /equipment/{id}/bios-password` (quyền `equipment.view_sensitive`) → `{ bios_password }`, ghi `audit_log` `field='BIOS_PASSWORD_VIEWED'`, không ghi giá trị.
  - Người không có `equipment.view_sensitive`: phản hồi **không có** 4 trường giá; không phản hồi nào chứa `bios_password_enc`.

- [ ] **Bước 1: Viết kiểm thử thất bại:**
  - `crypto.test.ts`: mã hóa rồi giải → bằng chữ gốc; hai lần mã hóa cùng chữ ra hai bản khác nhau; sửa 1 byte tag → ném lỗi; bản mã bằng khóa 1, sau khi đổi `DATA_KEY_CURRENT=2` vẫn giải được.
  - `lookup.e2e.test.ts`: máy `terminal_no = '00123'` đang dùng → `lookup(2,'00123')` `TIM_THAY`; `'123'` → `KHONG_TIM_THAY`; `' 00123 '` → `TIM_THAY`; `''` → `KHONG_TIM_THAY`; tra `'00123'` theo loại 1 → `KHONG_TIM_THAY`; máy `SUSPENDED_SERVICE` → `KHONG_CON_SU_DUNG` kèm trạng thái; trống trạng thái → `KHONG_CON_SU_DUNG`; cùng `terminal_no` ở 2 khách hàng → `NHIEU_KET_QUA` 2 mục; `equipment_type` `i60xl` khớp mã `I60XL` khi lưu; `LookupItem` không có trường giá.
  - `equipment-scope.e2e.test.ts`: `COORD` phạm vi `HN` (kế thừa `HN-1`) thấy máy ở `HN-1`, không thấy máy `HCM` trong `GET /equipment`; `GET /equipment/<id máy HCM>` → 404; tra cứu mã máy `HCM` → `KHONG_TIM_THAY`; `COORD` `POST /equipment` → 403; vai trò tự tạo có `equipment.manage` phạm vi `HN` đổi `station_id` máy sang `HCM` → 404, tạo máy ở `HCM` → 404; `PUT /equipment/{id}/contacts` của `COORD` cho máy `HN` → 200, nhật ký `entity_id` = id máy.
  - `sensitive.e2e.test.ts`: `ADMIN` thấy `sales_price`; `COORD` không có khóa `sales_price` trong JSON; sau khi `ADMIN` sửa `sales_price`, `GET /equipment/{id}/log` và `GET /audit` của `COORD` thấy `***`, của `ADMIN` thấy giá trị; không phản hồi nào có `bios_password_enc`; `GET /bios-password` bởi `COORD` → 403, bởi `ADMIN` → đúng mật khẩu và có dòng nhật ký `BIOS_PASSWORD_VIEWED`; mật khẩu `"'abc "` đọc lại đúng nguyên văn; `PUT` không gửi `bios_password` → mật khẩu giữ nguyên; gửi `null` → `has_bios_password: false`.
  - `equipment.e2e.test.ts`: tạo máy thiếu `serial_no` → 400; trùng → 409; chi nhánh của khách hàng khác → 422 `BRANCH_NOT_OF_CUSTOMER`; `equipment_status: 'XYZ'` → 422 `CATALOG_CODE_UNKNOWN`; `terminal_no: '  '` → lưu `null`; sửa máy sinh nhật ký đúng trường; cây module 2 cấp trả `children` đúng.
  - `equipment.e2e.test.ts`: với các máy `I60XL`, `H68VL`, `CDMP5500` và một model chưa gán dòng, `GET /equipment?equipment_line=VTM` chỉ trả hai máy `I60XL`, `H68VL`. `has_sla=true` trả máy có mức SLA, `has_sla=false` trả máy chưa có mức SLA.
  - `equipment.e2e.test.ts` và `lookup.e2e.test.ts`: tạo máy `IN_USE` không có `sla_level_id` và `branch_id` → tạo thành công, tra đúng S/N → `TIM_THAY`. Tạo máy thiếu `station_id` → 400.
- [ ] **Bước 2: Chạy** → FAIL. **Bước 3: Viết** mã. **Bước 4: Chạy** lệnh kiểm tra xong → PASS. **Bước 5: Commit** – "M3: thiết bị, tra cứu theo mã, liên hệ, cấu hình module".

---

### Task 8: Nhập và xuất Excel dùng chung; nhập thiết bị, cấu hình module, danh bạ theo máy

Độ khó: **vừa** (nhiều quy tắc dữ liệu, ghi thẳng dữ liệu thật). Căn cứ: FR-M1-09, FR-M3-01, 03, 07; 11.1 mục 5; 11.7 (tiêu đề tiếng Việt); D48, D52, D53. Q2 và Q5 đã chốt.

**Dữ kiện cho Task 8:** trên iService, chi nhánh là ô chữ nhập tay theo từng máy. Cây module của các máy đã xem chỉ có một cấp. Tệp Export của Modules Inquiry: dòng 1 là tiêu đề "Model", **dòng 2 là tiêu đề cột** (`No.`, `Equipment S/N`, `Installation Date`, `Service Station`, `Part Description`, `Part No.`, `Hardware Version`, `Software Version`, `Module Type`, `EQUIPMENT_BRAND`), mọi ô là chữ, `Part No.` có khoảng trắng ở đầu, **không có cột serial của module**, mỗi lần xuất tối đa 50 dòng. Mục Equipment Information **không xuất được** với tài khoản VPM. Khi nhập dữ liệu, quyết định có nhập nhóm máy eKYC hay không và đặt trạng thái gì nếu nhập.

**Files:**
- Create: `apps/api/src/common/excel/{excel-import.ts,excel-export.ts,upload.ts}`, `apps/api/src/modules/m3-equipment/{equipment-import.service.ts,equipment-export.service.ts,import-columns.ts}`
- Modify: `equipment.controller.ts`
- Test: `apps/api/test/excel/{excel-import.test.ts}`, `apps/api/test/m3/{import-equipment.e2e.test.ts,import-modules.e2e.test.ts,import-contacts.e2e.test.ts,export.e2e.test.ts}` (tệp `.xlsx` mẫu sinh trong kiểm thử bằng `write-excel-file`, không lưu tệp nhị phân vào kho)

**Interfaces:**
- Produces (`apps/api`):
  - `parseSheet(buf: Buffer, columns: ColumnSpec[]): Promise<ParsedRow[]>` – đọc sheet đầu bằng `read-excel-file` (bản Node); dòng 1 là tiêu đề, khớp `ColumnSpec.header` (tiếng Việt) **hoặc** `ColumnSpec.key` sau khi cắt khoảng trắng, không phân biệt hoa thường; thiếu cột bắt buộc → lỗi cả tệp `MISSING_COLUMN`; mọi ô trả về **chuỗi** (ngày → `YYYY-MM-DD`, số → chuỗi số); `ColumnSpec { key; header; required: boolean; textOnly?: boolean }` – ô mà thư viện đọc ra kiểu số ở cột `textOnly` → lỗi dòng `CELL_MUST_BE_TEXT`.
  - `interface ImportResult { total_rows; valid_rows; imported_rows; created; updated; branches_created: { customer_name: string; branch_name: string }[]; errors: { row: number; column: string | null; code: string; message: string }[] }` (`row` là số dòng Excel).
  - `writeSheet(columns: ColumnSpec[], rows: Record<string, string | null>[]): Promise<Buffer>` – bằng `write-excel-file`; dòng tiêu đề tiếng Việt (`header`); cột `textOnly` ghi kiểu chuỗi, định dạng Text (`@`). Controller trả tệp qua `StreamableFile` với `Content-Type` `.xlsx`.
- Tải lên: `multipart/form-data` trường `file` (`FileInterceptor` của `@nestjs/platform-express`, bộ nhớ trong, giới hạn 10 MB ở chính multer); chỉ `.xlsx` (đuôi tệp và 4 byte đầu `PK\x03\x04`), tối đa 10 MB, tối đa 20.000 dòng dữ liệu; sai loại tệp hoặc quá số dòng → 400 `VALIDATION_FAILED`, tệp quá 10 MB → 413 `PAYLOAD_TOO_LARGE`; trường `mode` = `VALID_ONLY` | `ALL_OR_NOTHING` (FR-M1-09), `dry_run` = `true|false` (chỉ kiểm, không ghi). Ghi trong **một giao dịch**; `ALL_OR_NOTHING` có lỗi → không ghi gì, `imported_rows = 0`.
- API (nhập `equipment.manage`, xuất `equipment.view`):
  - `GET /equipment/import/template?kind=equipment|modules|contacts` → tệp mẫu chỉ có dòng tiêu đề.
  - `POST /equipment/import` – cột = tên cột `equipment` đặc tả 6.3 trừ `id`, `bios_password_enc`, khóa ngoại; thay khóa ngoại bằng `customer_name`, `branch_name`, `station_name`, `sla_level_name`. `customer_name`, `station_name` bắt buộc. `equipment_status`, `branch_name`, `sla_level_name` được để trống. `equipment_type` là mã model, không nhập riêng dòng máy. Với ô tên có giá trị, khớp sau `normalizeText`, không phân biệt hoa thường. `branch_name` chỉ tìm trong chi nhánh của khách hàng đã khớp ở cùng dòng. Không thấy hoặc thấy nhiều → lỗi dòng `REF_NOT_FOUND`/`REF_AMBIGUOUS` với `column` là cột tên. **Chi nhánh chưa có (D52):** thêm hai cột tùy chọn `branch_address`, `branch_type` (chỉ dùng khi tạo chi nhánh mới, không ghi đè chi nhánh đã có) và trường form `create_missing_branches` = `true|false` (mặc định `false`). `false` → `branch_name` không thấy là lỗi dòng `REF_NOT_FOUND`. `true` → tạo chi nhánh của khách hàng ở dòng đó với `name` = `branch_name` sau `normalizeText`, `address` = `branch_address`, `type` theo `branch_type` nếu có; nhiều dòng cùng (khách hàng, tên chi nhánh) chỉ tạo **một** chi nhánh; tạo trong cùng giao dịch nhập, có dòng `audit_log` `entity = 'branch'`; `dry_run` không tạo nhưng vẫn trả `branches_created` (danh sách sẽ tạo); `ALL_OR_NOTHING` có lỗi → không tạo chi nhánh nào. Bật `create_missing_branches` cần thêm quyền `customer.manage`, thiếu → 403. Trạm của dòng hoặc của máy đang có ngoài phạm vi người gọi → lỗi dòng `OUT_OF_SCOPE`; thêm cột `bios_password`. `serial_no`, `terminal_no`, `contract_no` là `textOnly`. Mã danh mục nhận mã, mã số cũ (`CATALOG_LEGACY_CODES`) hoặc `label_en`. Khóa dòng là `serial_no`: đã có → cập nhật các ô **có giá trị** (ô trống giữ nguyên), chưa có → tạo mới. Hai dòng cùng `serial_no` trong tệp → cả hai lỗi `DUPLICATE_IN_FILE`. Quy tắc kiểm như Task 7.
  - `POST /equipment/import-modules` – cột `equipment_serial_no`, `serial_no`, `sparepart_code`, `description`, `brand`, `model_type`, `factory_serial_no`, `hardware_version`, `software_version`, `made_date`, `warranty_start`, `warranty_end` (không có `id`, `equipment_id`, `parent_id`, `ticket_id`); với mỗi máy có trong tệp, **thay toàn bộ** cây module của máy đó. **Nhập phẳng một cấp (D53):** không có cột cha, mọi module lưu `parent_id = NULL`. `serial_no` được trống. **Nhận tệp Export của iService:** nếu dòng 1 chỉ có một ô chữ và dòng 2 khớp tiêu đề cột thì dòng 2 là tiêu đề; nhận tiêu đề iService làm tên khác của cột: `Equipment S/N` → `equipment_serial_no`, `Part No.` → `sparepart_code`, `Part Description` → `description`, `Hardware Version`, `Software Version`, `Module Type` → `model_type`, `EQUIPMENT_BRAND` → `brand`; bỏ qua `No.`, `Installation Date`, `Service Station`. Ô chữ cắt khoảng trắng đầu cuối qua `normalizeText`. Không có `equipment_serial_no` trong danh mục → lỗi dòng `REF_NOT_FOUND`.
  - `POST /equipment/import-contacts` – cột `equipment_serial_no`, `name`, `gender`, `mobile_phone`, `title`, `duty`, `office_phone`, `home_phone`, `email`; tìm liên hệ cùng khách hàng của máy theo `name` + chữ số `mobile_phone`, không có thì tạo; **thêm** liên kết `equipment_contact` (không gỡ liên kết cũ).
  - `GET /equipment/export` (cùng bộ lọc `GET /equipment`, lọc theo phạm vi, tối đa 50.000 dòng) → cùng cột với mẫu nhập thiết bị, nên xuất ra nhập lại được; cột giá chỉ có khi người gọi có `equipment.view_sensitive`; không bao giờ xuất `bios_password`.

- [ ] **Bước 1: Viết kiểm thử thất bại:**
  - `excel-import.test.ts`: ô `terminal_no` kiểu chuỗi `'00123'` → `'00123'`; ô kiểu số 123 → lỗi `CELL_MUST_BE_TEXT` ở đúng dòng; tiêu đề ` Serial_No ` vẫn khớp; thiếu cột bắt buộc → `MISSING_COLUMN`; ô ngày → `'2026-12-12'`.
  - `import-equipment.e2e.test.ts`: tệp 3 dòng (1 lỗi `REF_NOT_FOUND`, `column: 'customer_name'`): `VALID_ONLY` → `imported_rows: 2`, `errors` có `row: 4`; `ALL_OR_NOTHING` → `imported_rows: 0`, CSDL không thêm máy nào; `dry_run: true` → kết quả kiểm như trên, CSDL không đổi; nhập lại tệp có ô `model` trống → máy giữ `model` cũ; `equipment_status` `'3'` → lưu `SUSPENDED_SERVICE`; hai khách hàng cùng có chi nhánh `Hội sở` → dòng khớp đúng chi nhánh của khách hàng mình, không `REF_AMBIGUOUS`; tiêu đề tiếng Việt và tiêu đề theo `key` đều nhận; tệp `.csv` đổi đuôi `.xlsx` → 400; 20.001 dòng → 400; `COORD` → 403; mỗi máy tạo có nhật ký.
  - `import-equipment.e2e.test.ts`: nhập máy mới có `equipment_status`, `branch_name`, `sla_level_name` trống → tạo được máy, cả ba trường tương ứng đều `NULL`.
  - `import-modules.e2e.test.ts`: nhập 3 module cho một máy → 3 dòng `parent_id = NULL`; nhập lại tệp khác cho cùng máy → module cũ bị thay; tệp dạng Export iService (dòng 1 "Model", tiêu đề tiếng Anh ở dòng 2, `Part No.` ` 0012345` có khoảng trắng đầu) → nhập đúng, `sparepart_code = '0012345'`; `Equipment S/N` không có trong danh mục → `REF_NOT_FOUND`.
  - `import-equipment.e2e.test.ts` (D52): hai dòng cùng khách hàng, cùng chi nhánh mới `CN Mới` → `create_missing_branches=false` → cả hai lỗi `REF_NOT_FOUND`; `true` → tạo **một** chi nhánh, hai máy cùng trỏ về; `dry_run` → `branches_created` có 1 mục, CSDL không có chi nhánh mới; người không có `customer.manage` bật tùy chọn → 403; chi nhánh đã có thì `branch_address` khác không ghi đè.
  - `import-contacts.e2e.test.ts`: liên hệ đã có (cùng tên + SĐT `0900 000 123` ghi `0900000123`) → không tạo mới, chỉ gắn máy; liên hệ mới → tạo và gắn.
  - `export.e2e.test.ts`: xuất rồi nhập lại chính tệp đó (`dry_run`) → 0 lỗi; `terminal_no` `'00123'` giữ số 0; `COORD` xuất không có cột giá và không thấy máy ngoài phạm vi.
- [ ] **Bước 2: Chạy** → FAIL. **Bước 3: Viết** mã (ghi lý do chọn `read-excel-file`/`write-excel-file` và kết quả `pnpm audit --prod` trong PR). **Bước 4: Chạy** lệnh kiểm tra xong → PASS. **Bước 5: Commit** – "Nhập/xuất Excel dùng chung; nhập thiết bị, module, danh bạ theo máy".

**Nghiệm thu với dữ liệu thật** (chủ dự án làm ngoài kho, không đưa tệp vào kho): chạy `POST /equipment/import` với `dry_run: true` trên tệp danh mục thiết bị hiện có → 0 lỗi; nhập thật; đối chiếu số máy theo khách hàng/trạm với nguồn (tiêu chí GĐ1 mục 13.4).

---

**Xong đợt 1.2 khi:** hai job CI xanh trên `dev` với đủ 8 task; nhập danh mục thiết bị thật qua `dry_run` không lỗi; phân quyền theo trạm (kế thừa trạm con) và nhóm KTV có kiểm thử; mọi thao tác ghi có dòng `audit_log`.

## Để lại cho đợt sau

- **Đợt 1.4 – giao diện web GĐ1** (chuyển từ đợt 1.3 ngày 14/12/2026; đợt 1.3 làm khung web và bản mẫu, xem [1-3-khung-web-ban-mau.md](1-3-khung-web-ban-mau.md)): 15 màn hình `AUTH-01`, `AUTH-02`, `AD-01` … `AD-06`, `CU-01`, `CU-02`, `EQ-01` … `EQ-03`, `SLA-01`, `SLA-02`; tệp ngôn ngữ vi/en (FR-M1-07), dịch mã lỗi API.
- **GĐ2–GĐ3:** `Idempotency-Key` cho API tạo mới (đặc tả 9.1, chủ yếu cho app mạng yếu); quyền ticket của `ENG`/`TEAM_LEAD`; phạm vi ticket `TEAM_LEAD`; xem nhật ký theo phạm vi nhóm/ticket cho `TEAM_LEAD`, `ENG` (9.2, `TK-03`); khởi tạo các danh mục ticket mục 7 (loại dịch vụ, mức lỗi, tình trạng dịch vụ, trạng thái giải pháp, nguyên nhân lỗi, loại lỗi cấp 1–2, gợi ý lý do tạm dừng D15, mức hài lòng, trạng thái chứng từ giấy); thêm khóa cấu hình hệ thống của các giai đoạn đó (cửa sổ `CANH_BAO_LAP` D20, khung giờ D32, thời hạn lưu D33, ngưỡng cảnh báo 11.4, kênh thông báo).
- **Sau đợt 1.2:** cảnh báo chất lượng danh mục Terminal No. (FR-M3-08, P2); tìm kiếm không phân biệt dấu tiếng Việt (cần extension `unaccent`); giới hạn tần suất đăng nhập dùng chung nhiều tiến trình API (bản đợt 1.2 giữ trong bộ nhớ một tiến trình).

---

## Giao việc

| Task | Độ khó | `--model` agy | Người soát | Lý do chọn effort | Phụ thuộc |
|---|---|---|---|---|---|
| 1 | phức tạp | `gemini-4-neon-high` | Codex Astra high; `reviewer` Opus lượt 1 | Kết quả ghi sẵn, CI hai job bắt lỗi; độ khó nằm ở ghép công cụ | – |
| 2 | phức tạp | `gemini-4-carbon-high` (các vòng sửa: `gemini-4-neon-high`) | Codex Astra high; `reviewer` Opus lượt 1; bảo mật Codex Sol (Cloudflare + vbsec) | Bảo mật; lỗi phiên/CSRF dễ lọt kiểm thử | 1 |
| 3 | phức tạp | `gemini-4-neon-high` | Codex Astra high; `reviewer` Opus lượt 1; bảo mật Codex Sol (Cloudflare + vbsec) | Phân quyền; sai phạm vi là lộ dữ liệu âm thầm | 2 |
| 4 | vừa | `gemini-4-neon-high` | Codex Sol medium | Quy tắc ghi sẵn, có kiểm thử; thêm kiểm thử đồng thời PostgreSQL (`lock_timeout`) sau Task 3 → nâng `high` (chủ dự án duyệt 14/12/2026) | 3; Q6 |
| 5 | vừa | `gemini-4-neon-medium` | Codex Sol medium | Như Task 4 (giữ `medium`) | 3 |
| 6 | vừa | `gemini-4-neon-high` | Codex Astra high | Phiên bản và thứ tự chọn lịch dễ sai âm thầm | 5 |
| 7 | phức tạp | `gemini-4-neon-high` | Codex Astra high; `reviewer` Opus lượt 1; bảo mật Codex Sol (Cloudflare + vbsec) | Phạm vi trạm, trường nhạy cảm, mã hóa | 4, 5, 6 |
| 8 | vừa | `gemini-4-neon-high` | Codex Astra high; `reviewer` Opus lượt 1 | Ghi thẳng dữ liệu thật; ô Excel mất số 0 đầu không báo lỗi | 7 |

- **Cập nhật 13/12/2026 (chủ dự án duyệt):** mặc định `gemini-4-neon-high` cho task phức tạp có CI, chỉ dùng Carbon khi chủ dự án đồng ý – ở Task 2, Carbon High tốn 69% hạn mức 5 giờ trong ~15 phút, còn Neon High làm trọn Task 1 tốn ~31%. Lỗi khó bù bằng người soát: Codex (`codex exec`, khác họ model với agy) soát cả 3 lượt, `reviewer` Opus thêm ở lượt 1 cho task phức tạp; soát bảo mật bằng Codex Sol chạy cả skill Cloudflare `security-audit` lẫn vbsec (Codex Astra từ chối soát bảo mật). Số liệu ở issue #47.
- Task 4 và 5 chạy song song được (cùng sửa `m1-platform/schema.ts`, `users.service.ts`, `packages/shared/src/index.ts` nên task gộp sau phải giải xung đột). Migration nối tiếp nhau trong `src/migrations/meta/_journal.json`; task gộp sau làm đúng trình tự: (1) chép riêng nội dung SQL các migration `--custom` của mình; (2) hợp nhất `dev` mới nhất; (3) `git checkout origin/dev -- apps/api/src/migrations` và xóa các tệp migration/snapshot của mình chưa có trên `dev`; (4) `drizzle-kit generate`, rồi `drizzle-kit generate --custom` và dán lại SQL đã chép; (5) chạy lại toàn bộ kiểm thử. Không sửa tay journal, không sửa migration đã gộp.
- Mọi PR của đợt có migration nên **chủ dự án gộp**; trưởng nhóm soát, kiểm CI rồi báo chủ dự án.

Mỗi issue chép nguyên task tương ứng, kèm lệnh kiểm tra xong `pnpm lint && pnpm typecheck && pnpm build && pnpm test` và prompt giao việc:

> Đọc `AGENTS.md`, rồi làm issue #<số> theo `docs/plans/gd1/1-2-nen-tang-api.md` Task <N> (đọc cả mục Quyết định kỹ thuật, Ràng buộc chung và Điểm cần soát). Tạo nhánh `gd1/<số>-<mô-tả>` từ `dev`, viết kiểm thử trước, chạy lệnh kiểm tra xong và dán kết quả. Mở PR vào `dev` theo mẫu, ghi `Closes #<số>`. Chỗ đặc tả/kế hoạch không rõ: dừng và hỏi trong issue. Báo cáo cuối: `ĐẠT` hoặc `CHƯA ĐẠT` + lý do, và `TIẾP THEO`.
