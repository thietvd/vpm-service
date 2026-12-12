# GĐ1 đợt 1.2 – Máy chủ API và nền tảng M1–M4: kế hoạch thực hiện

> **Cách thực hiện:** mỗi task là một issue GitHub (nhãn `gđ1` + độ khó), giao worker agy qua Orca theo bảng ở mục [Giao việc](#giao-việc) cuối file. Worker đọc `AGENTS.md`, làm theo đúng task trong issue (đọc cả mục Quyết định kỹ thuật, Ràng buộc chung, Điểm cần soát), viết kiểm thử trước. Tiến độ theo dõi trên issue, không đánh dấu trong file này.

**Mục tiêu:** dựng `apps/api` (NestJS + PostgreSQL) với đủ API và CSDL của M1 Nền tảng, M2 Khách hàng, M3 Thiết bị, M4 SLA và lịch; mọi API phân quyền ở máy chủ theo vai trò × trạm × nhóm KTV và mọi thao tác ghi có nhật ký. Giao diện web của các màn hình GĐ1 làm ở đợt 1.3.

**Kiến trúc:** một ứng dụng NestJS, mỗi module đặc tả một thư mục `src/modules/mN-…` (kiến trúc mục 3), Drizzle ORM truy cập CSDL, migration là tệp SQL trong `apps/api/src/migrations/`. Kiểm thử chạy cả ứng dụng thật với CSDL PGlite (PostgreSQL chạy trong tiến trình, không cần cài) và một job CI chạy lại trên PostgreSQL 17 thật. Schema kiểm đầu vào (zod) đặt ở `packages/shared` để web dùng lại.

**Công nghệ:** NestJS 12 (`@nestjs/platform-express`), Drizzle ORM + drizzle-kit, `pg`, `@electric-sql/pglite`, zod 4, `@node-rs/argon2`, `cookie-parser`, `exceljs` (Task 8); kiểm thử Vitest + `supertest` + `unplugin-swc`.

**Căn cứ:** [đặc tả](../dac-ta-he-thong-vpm.md) mục 3 (vai trò, phạm vi, ma trận quyền), 5.1–5.4 (FR-M1 … FR-M4), 6.2–6.4, 6.9, 7, 9.1–9.2, 11.1–11.2, 11.6, 13.4; quyết định D3, D7, D9, D10, D12, D25, D31, D36–D38, D40, D43; [kiến trúc](../thiet-ke/kien-truc.md) mục 3–4, 6.

## Quyết định kỹ thuật của đợt

Chốt các điểm mở 1, 5, 6, 7, 8 của [kiến trúc mục 6](../thiet-ke/kien-truc.md#6-điểm-còn-mở).

| # | Quyết định |
|---|---|
| K1 | **CSDL:** Drizzle ORM; schema từng module ở `src/modules/mN-…/schema.ts`; migration sinh bằng `drizzle-kit generate` vào `apps/api/src/migrations/` (trigger và dữ liệu khởi tạo dùng `drizzle-kit generate --custom`). Không sửa migration đã gộp. |
| K2 | **Kiểm thử CSDL:** mặc định PGlite trong bộ nhớ, mỗi tệp kiểm thử một CSDL mới đã chạy đủ migration. Có biến `TEST_DATABASE_URL` thì dùng PostgreSQL thật (mỗi tệp kiểm thử tạo một database riêng rồi xóa). |
| K3 | **Phiên đăng nhập:** token ngẫu nhiên 32 byte trong cookie `vpm_session` (`HttpOnly`, `SameSite=Strict`, `Secure` khi `COOKIE_SECURE=true`, `Path=/api`); CSDL chỉ lưu SHA-256 của token. Hết hạn khi rảnh quá `auth.session_idle_minutes` hoặc quá `auth.session_absolute_hours` từ lúc đăng nhập. |
| K4 | **Chống CSRF:** mọi yêu cầu `POST/PUT/PATCH/DELETE` có phiên phải gửi header `X-CSRF-Token` bằng `csrf_token` của phiên (trả ở `POST /auth/login` và `GET /me`); mọi yêu cầu ghi (kể cả đăng nhập) có header `Origin` thì `Origin` phải bằng `APP_ORIGIN`. |
| K5 | **Mật khẩu:** argon2id (`@node-rs/argon2`, `memoryCost` 19456, `timeCost` 2, `parallelism` 1); độ dài 12–128 ký tự, không trùng tên đăng nhập (OWASP ASVS L2 mục 2.1). |
| K6 | **Kiểm đầu vào:** zod 4; schema yêu cầu/phản hồi ở `packages/shared/src/schemas/`; API dùng một `ZodValidationPipe` chung. |
| K7 | **Đóng gói:** mỗi gói `packages/*` có script `build` (`tsc -p tsconfig.build.json` → `dist/`) và `exports` `{ "types": "./src/index.ts", "default": "./dist/index.js" }`; `apps/api` build bằng `tsc` (cần `experimentalDecorators`, `emitDecoratorMetadata`), chạy `node dist/main.js`. Vitest của `apps/api` trỏ alias `@vpm/*` vào `src/` nên chạy kiểm thử không cần build trước. |
| K8 | **Mã hóa trường bí mật** (`bios_password_enc`, sau này `.eml`): AES-256-GCM của `node:crypto`; khóa ở biến `DATA_KEYS` (`<số khóa>:<base64 32 byte>`, nhiều khóa cách nhau dấu phẩy) và `DATA_KEY_CURRENT`; bản mã = `[số khóa 1 byte][iv 12 byte][tag 16 byte][dữ liệu]`, nên xoay khóa mà vẫn giải được bản cũ. |
| K9 | **Bảng và cột kỹ thuật ngoài đặc tả mục 6:** `user_session` (phiên), `system_setting` (cấu hình hệ thống FR-M1-10), `role_permission` (đặc tả 6.2 cho phép); cột `user.all_stations` (đặc tả 6.2 cho phép), `user.failed_login_count`, `user.locked_until` (khóa tạm FR-M1-01); `role.name_vi`, `role.name_en` thay cho `role.name` (tên song ngữ FR-M1-07). |

## Ràng buộc chung

- Giữ ràng buộc của đợt 1.1: TypeScript `strict`, `noUncheckedIndexedAccess`, ESM `NodeNext`, import tương đối ghi đuôi `.js`, Node `>=24`.
- Thư viện chạy chỉ gồm: `@nestjs/common`, `@nestjs/core`, `@nestjs/platform-express`, `reflect-metadata`, `rxjs`, `drizzle-orm`, `pg`, `@electric-sql/pglite`, `zod`, `cookie-parser`, `@node-rs/argon2`, `exceljs`. Thư viện phát triển thêm: `drizzle-kit`, `@nestjs/testing`, `supertest`, `unplugin-swc`, `@swc/core`, `@types/pg`, `@types/express`, `@types/cookie-parser`, `@types/supertest`. Cần thư viện khác thì hỏi trong issue.
- **Quy ước API** (đặc tả 9.1): tiền tố `/api/v1`; JSON UTF-8; phân trang `page` (mặc định 1) và `page_size` (mặc định 50, tối đa 200), trả `{ "total": n, "items": [...] }`; thời gian trả dạng ISO 8601 kèm `+07:00`, đến giây (ví dụ `2026-12-12T08:30:00+07:00`); ngày dạng `YYYY-MM-DD`; tên trường JSON giữ đúng tên cột đặc tả (snake_case).
- **Lỗi** dạng `{ "code", "message", "details"? }`; `message` tiếng Anh cho lập trình viên, web dịch theo `code` (đợt 1.3). Mã lỗi định nghĩa một chỗ trong `packages/shared/src/api.ts`:

| HTTP | `code` |
|---|---|
| 400 | `VALIDATION_FAILED` (`details.issues` từ zod) |
| 401 | `UNAUTHENTICATED`, `INVALID_CREDENTIALS`, `ACCOUNT_LOCKED` (`details.locked_until`), `ACCOUNT_DISABLED` |
| 403 | `FORBIDDEN`, `CSRF_INVALID`, `PASSWORD_CHANGE_REQUIRED` |
| 404 | `NOT_FOUND` (kể cả bản ghi ngoài phạm vi trạm của người gọi) |
| 409 | `CONFLICT` (`details.field`), `STALE_VERSION` |
| 422 | mã quy tắc riêng do từng task định nghĩa, ví dụ `STATION_CYCLE`, `LAST_ADMIN` |
| 500 | `INTERNAL_ERROR` (không trả stack) |

- **CSDL:** tên bảng/cột theo đặc tả mục 6 (bảng `user` phải được trích dẫn trong SQL – Drizzle tự làm); khóa chính `id integer generated always as identity`; thời gian `timestamptz`; mọi bảng (trừ `audit_log`, `user_session`) có `created_at`, `created_by`, `updated_at`, `updated_by` (`*_by` là `user.id`, `null` khi hệ thống ghi).
- **Nhật ký:** mọi thao tác ghi gọi `AuditService.write` (Task 1) **trong cùng giao dịch** với thay đổi; trường bí mật (`password_hash`, `bios_password_enc`) ghi `***`.
- **Phân quyền:** mọi endpoint trừ `GET /health` và `POST /auth/login` cần phiên (Task 2); endpoint nghiệp vụ gắn `@RequirePermission(...)` (Task 3). Bản ghi ngoài phạm vi trạm trả `404 NOT_FOUND`, danh sách tự lọc theo phạm vi.
- **Log:** không ghi thân yêu cầu, mật khẩu, token, SĐT, email; chuỗi tự do đi qua `maskPii` (Task 1).
- Kiểm thử chỉ dùng dữ liệu tự dựng (`example.com`, SĐT `0900000…`, trạm `HN`/`HCM`/`DN`); không đọc `reference/`.
- **Lệnh kiểm tra xong:** `pnpm lint && pnpm typecheck && pnpm build && pnpm test`. PR có migration hoặc sửa `.github/**` do **chủ dự án gộp**.

## Câu hỏi chờ chủ dự án chốt

Chặn Task 7–8; trưởng nhóm điền câu trả lời vào task trước khi giao.

| # | Câu hỏi | Ảnh hưởng |
|---|---|---|
| Q1 | `equipment_type` lưu dòng máy (VTM/CDM/CRS) hay model (H68VL, I60XL…)? Đặc tả mục 7 trộn cả hai; chủ dự án kiểm trên iService. | Task 7 (danh mục `EQUIPMENT_TYPE`, khởi tạo), Task 8 (cột nhập) |
| Q2 | Nhập thiết bị gặp tên chi nhánh chưa có: tự tạo, báo lỗi dòng, hay thêm chức năng nhập chi nhánh riêng? Chủ dự án kiểm cách iService làm. | Task 8 |
| Q3 | Trạng thái thiết bị nào là "đang sử dụng" khi tra cứu theo mã (mục 5.3.1): chỉ `IN_USE`, hay cả `DEMO`, `PILOT`, `TEST`? | Task 7 |
| Q4 | Dữ liệu cũ có thiết bị **trống trạng thái** (mục 5.3.1) trong khi `equipment_status` bắt buộc (mục 6.3): cho phép `NULL` (đề xuất) hay bắt buộc nhập? | Task 7, 8 |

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
- Create: `apps/api/{package.json,tsconfig.json,tsconfig.build.json,vitest.config.ts,drizzle.config.ts}`, `.env.example` (chỉ tên biến, không giá trị thật)
- Create: `apps/api/src/{main.ts,app.module.ts}`, `src/config/env.ts`, `src/db/{client.ts,db.module.ts,schema.ts}`, `src/common/{errors.ts,error.filter.ts,zod.pipe.ts,serialize.interceptor.ts,mask-pii.ts,request-context.ts}`, `src/modules/m1-platform/{schema.ts,audit.service.ts,audit-diff.ts}`, `src/modules/health/health.controller.ts`, `src/migrations/`
- Create: `apps/api/test/helpers/{test-db.ts,test-app.ts}`
- Create: `packages/shared/src/{api.ts,time.ts}`, `packages/*/tsconfig.build.json`
- Modify: `packages/shared/package.json`, `packages/email-parser/package.json` (`exports`, `build` theo K7), `package.json` gốc (script `build` = `pnpm -r build`), `.github/workflows/ci.yml`
- Test: `packages/shared/test/{api.test.ts,time.test.ts}`, `apps/api/test/{health.e2e.test.ts,errors.test.ts,serialize.test.ts,mask-pii.test.ts,env.test.ts,audit.test.ts}`

**Interfaces:**
- Produces (`@vpm/shared`): `API_ERROR_CODES` (mảng `as const` các mã ở bảng Lỗi trừ mã 422), kiểu `ApiErrorBody`; `pageQuerySchema` (zod, ép kiểu chuỗi query) và `type Page<T> = { total: number; items: T[] }`; `toVnIso(d: Date): string`.
- Produces (`apps/api`):
  - `loadEnv(env: NodeJS.ProcessEnv): Env` – biến `NODE_ENV` (`development|test|production`), `PORT` (3000), `DATABASE_URL` (bắt buộc khi `production`), `PGLITE_DIR` (chỉ khi không có `DATABASE_URL`, môi trường phát triển), `APP_ORIGIN`, `COOKIE_SECURE` (mặc định `true` khi `production`); thiếu biến thì ném lỗi nêu **tên** biến, không in giá trị.
  - `createDb(cfg: { kind: 'pg'; url: string } | { kind: 'pglite'; dataDir?: string }): Promise<{ db: Db; close(): Promise<void> }>`; `type Db` = `PgDatabase` chung cho cả hai driver; `migrate(db)` chạy thư mục `src/migrations`.
  - `class ApiError extends Error { constructor(status: number, code: string, message: string, details?: Record<string, unknown>) }`; bộ lọc lỗi toàn cục chuyển `ApiError`, lỗi zod, `NotFoundException` của Nest thành `ApiErrorBody`.
  - `interface AuditActor { userId: number | null; source: 'WEB' | 'APP' | 'SYSTEM' | 'EMAIL' }`; `actorFrom(req): AuditActor` (header `X-VPM-Client: app` → `APP`, còn lại `WEB`).
  - `auditDiff(entity: string, entityId: string | number, before: Record<string, unknown> | null, after: Record<string, unknown> | null, opts?: { secretFields?: string[] }): AuditRow[]` – hàm thuần; tạo mới (`before = null`) sinh một dòng cho mỗi trường khác `null` của `after`; sửa sinh một dòng cho mỗi trường đổi giá trị; luôn bỏ qua `id`, `created_at`, `created_by`, `updated_at`, `updated_by`; giá trị: `Date` → `toVnIso`, đối tượng/mảng → `JSON.stringify`, còn lại `String(v)`, `null` giữ `null`.
  - `AuditService.write(tx: Db, actor: AuditActor, rows: AuditRow[]): Promise<void>`.
  - `maskPii(s: string): string` – thay email bằng `[email]`, chuỗi 9–11 chữ số (cho phép `+84`, dấu cách, chấm) bằng `[phone]`.
  - `createTestApp(): Promise<{ app: INestApplication; db: Db; close(): Promise<void> }>` (CSDL theo K2, đã migrate).
- Bảng `audit_log` đúng cột đặc tả 6.2 (`id` kiểu `bigint`; `field`, `old_value`, `new_value` cho phép `null`; `source` kiểm `IN ('WEB','APP','SYSTEM','EMAIL')`; chỉ mục `(entity, entity_id, at)`), kèm trigger `BEFORE UPDATE OR DELETE` và `BEFORE TRUNCATE` ném lỗi `audit_log is append-only`.

- [ ] **Bước 1: Viết kiểm thử thất bại:**
  - `time.test.ts`: `toVnIso(new Date('2026-12-12T01:30:00.789Z')) === '2026-12-12T08:30:00+07:00'`; `toVnIso(new Date('2026-12-31T17:00:00Z')) === '2027-01-01T00:00:00+07:00'`.
  - `api.test.ts`: `pageQuerySchema.parse({})` → `{ page: 1, page_size: 50 }`; `parse({ page: '2', page_size: '200' })` → `{ page: 2, page_size: 200 }`; `page_size: '201'`, `page: '0'` → ném lỗi.
  - `env.test.ts`: thiếu `DATABASE_URL` khi `NODE_ENV=production` → lỗi có chữ `DATABASE_URL`.
  - `mask-pii.test.ts`: `maskPii('gọi 0900 000 123 hoặc a.b@example.com')` → `'gọi [phone] hoặc [email]'`; `'+84900000123'` → `'[phone]'`; `'INC000123456'` giữ nguyên (mã INC không phải SĐT vì có chữ đứng trước liền).
  - `serialize.test.ts`: interceptor đổi `{ at: Date, list: [{ d: Date }], n: null }` thành chuỗi `+07:00` ở mọi cấp, giữ `null`.
  - `errors.test.ts`: `ApiError(422,'STATION_CYCLE',…)` → HTTP 422 thân `{ code: 'STATION_CYCLE', message, details }`; lỗi lạ → 500 `{ code: 'INTERNAL_ERROR' }` không có `stack`.
  - `health.e2e.test.ts`: `GET /api/v1/health` → 200 `{ status: 'ok', db: 'ok' }`; `GET /api/v1/khong-co` → 404 `{ code: 'NOT_FOUND' }`.
  - `audit.test.ts`: `auditDiff('customer', 7, null, { name: 'A', alias: null })` → đúng 1 dòng `{ field: 'name', old_value: null, new_value: 'A' }`; `auditDiff('user', 1, { password_hash: 'x' }, { password_hash: 'y' }, { secretFields: ['password_hash'] })` → `old_value: '***', new_value: '***'`; ghi 2 dòng trong giao dịch rồi ném lỗi → bảng còn 0 dòng; `UPDATE audit_log …` và `DELETE FROM audit_log` → lỗi có chữ `append-only`.
- [ ] **Bước 2: Chạy** `pnpm install && pnpm test` → FAIL.
- [ ] **Bước 3: Viết** mã theo Interfaces và K1, K2, K6, K7. `main.ts`: `setGlobalPrefix('api/v1')`, `cookie-parser`, tắt `x-powered-by`, giới hạn thân JSON 1 MB, bộ lọc lỗi và interceptor toàn cục. Migration đầu tiên tạo `audit_log` + trigger (`--custom` cho trigger).
- [ ] **Bước 4: Viết** CI: job `check` thêm bước `pnpm build` trước `pnpm test`; job mới `api-postgres` có `services: postgres:17` (`POSTGRES_PASSWORD: postgres`), `TEST_DATABASE_URL=postgres://postgres:postgres@localhost:5432/postgres`, chạy `pnpm install --frozen-lockfile`, `pnpm build`, `pnpm --filter @vpm/api test`.
- [ ] **Bước 5: Chạy** lệnh kiểm tra xong → PASS; trong `apps/api` chạy `node --input-type=module -e "import('@vpm/email-parser').then(m => console.log(typeof m.processBatch))"` → `function` (gói dùng được ở dạng đã build).
- [ ] **Bước 6: Commit** – "Dựng apps/api: NestJS, Drizzle, PGlite, nhật ký thao tác".

**Xong khi:** hai job CI xanh. Nếu NestJS 12 chưa chạy được với TypeScript 6.0 hoặc PGlite thì dừng và hỏi, không đổi công nghệ.

---

### Task 2: Đăng nhập, phiên, CSRF, mật khẩu và hồ sơ cá nhân

Độ khó: **phức tạp** (bảo mật). Căn cứ: FR-M1-01, 03, 08, 10, 13; D43; 11.1; K3–K5.

**Files:**
- Create: `apps/api/src/modules/m1-platform/{auth.controller.ts,auth.service.ts,session.service.ts,auth.guard.ts,csrf.guard.ts,password.ts,settings.service.ts,me.controller.ts,preferences.service.ts}`
- Create: `packages/shared/src/{settings.ts,schemas/auth.ts,schemas/me.ts}`
- Modify: `m1-platform/schema.ts` (bảng `user`, `user_session`, `system_setting`, `user_preference`), migration mới
- Test: `apps/api/test/m1/{password.test.ts,auth.e2e.test.ts,me.e2e.test.ts,settings.test.ts}`

**Interfaces:**
- Consumes: `AuditService`, `createTestApp`, `ApiError` (Task 1).
- Produces (`@vpm/shared`): `SYSTEM_SETTINGS` – bản ghi khóa → `{ schema, default }`: `timezone` (`'+07:00'`, chỉ nhận đúng giá trị này), `bam_don_threshold_seconds` (60; 1–3600), `offline_max_delay_hours` (24; 1–168), `eml_retention_months` (24; 1–120), `auth.max_failed_logins` (5; 3–20), `auth.lockout_minutes` (15; 1–1440), `auth.session_idle_minutes` (30; 5–1440), `auth.session_absolute_hours` (12; 1–720); kiểu `SettingKey`.
- Produces (`apps/api`):
  - `SettingsService.get<K extends SettingKey>(key: K): Promise<SettingValue<K>>` (chưa lưu thì trả mặc định), `SettingsService.setMany(actor, values)`.
  - `hashPassword(plain): Promise<string>`, `verifyPassword(hash, plain): Promise<boolean>`, `checkPasswordPolicy(pw: string, username: string): 'TOO_SHORT' | 'TOO_LONG' | 'SAME_AS_USERNAME' | null` (đếm theo ký tự Unicode, so tên không phân biệt hoa thường).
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
    - đăng nhập đúng → 200, cookie `vpm_session` có `HttpOnly`, `SameSite=Strict`, `Path=/api`; thân có `user.csrf_token`; `last_login_at` được ghi; `audit_log` có dòng `entity='auth'`, `field='LOGIN_OK'`.
    - tên không tồn tại → 401 `INVALID_CREDENTIALS`; sai mật khẩu → 401 `INVALID_CREDENTIALS`, `failed_login_count = 1`.
    - sai 5 lần liền → lần thứ 5 trả 401 `ACCOUNT_LOCKED` có `details.locked_until`; lần 6 đúng mật khẩu vẫn `ACCOUNT_LOCKED`; tua đồng hồ (`vi.setSystemTime`) qua 15 phút → đăng nhập được, bộ đếm về 0.
    - người dùng `locked = true`, mật khẩu đúng → 401 `ACCOUNT_DISABLED`.
    - `PUT /me` thiếu `X-CSRF-Token` → 403 `CSRF_INVALID`; token sai → 403; đúng → 200. `POST /auth/login` với `Origin: https://evil.example.com` → 403 `CSRF_INVALID`.
    - rảnh 31 phút → 401 `UNAUTHENTICATED`; dùng liên tục quá 12 giờ → 401.
    - đổi mật khẩu đúng → 204, phiên khác của cùng người bị thu hồi (401), phiên hiện tại vẫn dùng được; mật khẩu hiện tại sai → 422 `CURRENT_PASSWORD_INVALID`; mật khẩu mới trùng cũ → 422 `PASSWORD_REUSED`.
    - `must_change_password = true` → `GET /me` 200, `PUT /me` 403 `PASSWORD_CHANGE_REQUIRED`; đổi mật khẩu xong → cờ về `false`.
    - đăng xuất → 204, gọi lại `GET /me` → 401.
  - `me.e2e.test.ts`: `PUT /me/preferences` rồi `GET` trả đúng giá trị; `screen_code: 'eq01'` → 400; `PUT /me` đổi `locale: 'en'` sinh dòng `audit_log` `field='locale'`.
  - `settings.test.ts`: `get('auth.max_failed_logins')` chưa lưu → 5; `setMany` giá trị 2 → lỗi kiểm; lưu 7 → đọc lại 7 và có nhật ký.
- [ ] **Bước 2: Chạy** `pnpm --filter @vpm/api test` → FAIL.
- [ ] **Bước 3: Viết** mã theo Interfaces. Tên đăng nhập không tồn tại vẫn chạy `verifyPassword` với một hash giả để thời gian trả lời như nhau; không ghi tên đăng nhập lạ vào `audit_log`. Đăng nhập sai không tăng bộ đếm khi tài khoản đang bị khóa tạm. Lần sai làm đạt ngưỡng: đặt `locked_until`, bộ đếm về 0, ghi `audit_log` `field='LOCKED'`. `last_seen_at` chỉ ghi lại khi cũ hơn 60 giây.
- [ ] **Bước 4: Chạy** lệnh kiểm tra xong → PASS.
- [ ] **Bước 5: Commit** – "M1: đăng nhập, phiên, CSRF, mật khẩu, hồ sơ cá nhân".

---

### Task 3: Vai trò, quyền, cây trạm, phạm vi và quản lý người dùng

Độ khó: **phức tạp** (phân quyền). Căn cứ: 3.1–3.3, FR-M1-02, 04, 12, 13; D31, D36, D37, D43.

**Files:**
- Create: `packages/shared/src/{permissions.ts,schemas/users.ts,schemas/stations.ts,schemas/roles.ts}`
- Create: `apps/api/src/modules/m1-platform/{permission.guard.ts,require-permission.ts,scope.service.ts,roles.controller.ts,roles.service.ts,stations.controller.ts,stations.service.ts,users.controller.ts,users.service.ts}`, `apps/api/src/cli/create-admin.ts`
- Modify: `m1-platform/schema.ts` (bảng `role`, `role_permission`, `user_role`, `station`, `user_station`), migration mới + migration `--custom` khởi tạo vai trò; `me.controller.ts` (điền `roles`, `permissions`, `stations`)
- Test: `apps/api/test/m1/{scope.test.ts,roles.e2e.test.ts,stations.e2e.test.ts,users.e2e.test.ts}`

**Interfaces:**
- Produces (`@vpm/shared`): `PERMISSIONS` (mảng `as const`) = `user.manage`, `role.manage`, `station.manage`, `team.manage`, `catalog.manage`, `settings.manage`, `audit.view`, `customer.view`, `customer.manage`, `contact.manage`, `equipment.view`, `equipment.manage`, `equipment.view_sensitive`, `sla.manage`; kiểu `Permission`; `ROLE_CODES` = `ADMIN`, `COORD`, `TEAM_LEAD`, `ENG`, `CUSTOMER_SIGNER`.
- Khởi tạo vai trò theo ma trận 3.3 (ADMIN có mọi quyền, không lưu trong `role_permission`):

| Vai trò | `role_permission` khởi tạo |
|---|---|
| `ADMIN` | (ngầm định toàn bộ `PERMISSIONS`) |
| `COORD` | `customer.view`, `contact.manage`, `equipment.view`, `team.manage` |
| `TEAM_LEAD`, `ENG`, `CUSTOMER_SIGNER` | (chưa có quyền M1–M4; quyền ticket thêm ở GĐ3, `TEAM_LEAD` gồm đủ quyền ticket của `ENG`) |

- Produces (`apps/api`):
  - `@RequirePermission(...codes: Permission[])` – đạt khi người gọi có **ít nhất một** mã; không đạt → 403 `FORBIDDEN`.
  - `ScopeService.forUser(userId): Promise<UserScope>`; `interface UserScope { allStations: boolean; stationIds: number[]; ledTeamIds: number[] }` – `stationIds` gồm trạm được gán và **mọi trạm con các cấp** (CTE đệ quy, D37), sắp tăng dần; `ledTeamIds` Task 4 điền (Task 3 trả `[]`). `inScope(scope, stationId): boolean`.
  - `UsersService.permissionsOf(userId): Promise<Permission[]>`.
- API:
  - `GET /roles`, `POST /roles` `{ code, name_vi, name_en, permissions }`, `PUT /roles/{id}` `{ name_vi, name_en, permissions }` – quyền `role.manage`; `code` khớp `^[A-Z][A-Z0-9_]{1,31}$`, không đổi sau khi tạo; sửa vai trò `ADMIN` → 422 `ROLE_PROTECTED`.
  - `GET /stations` (mọi người dùng nội bộ; trả các trạm trong phạm vi người gọi), `POST /stations`, `PUT /stations/{id}` `{ parent_id, name, type, province, city, active }` – quyền `station.manage`; `type` `OPT|BRANCH`; cha không tồn tại → 404; tạo vòng (kể cả tự làm cha) → 422 `STATION_CYCLE`.
  - `GET /users` (`page`, `page_size`, `q` tìm trong `username`/`full_name`, `role`, `station_id`, `locked`), `GET /users/{id}`, `POST /users` `{ username, full_name, email?, phone?, locale, role_codes, station_ids, all_stations, customer_id? }` → 201 `{ user, temp_password }`, `PUT /users/{id}` (như trên, trừ `username`; thêm `locked`), `POST /users/{id}/reset-password` → 200 `{ temp_password }` – quyền `user.manage`. Không trả `password_hash`.
  - Quy tắc: có vai trò `CUSTOMER_SIGNER` mà thiếu `customer_id` → 422 `SIGNER_CUSTOMER_REQUIRED`; `CUSTOMER_SIGNER` có `station_ids` hoặc `all_stations` → 422 `SIGNER_NO_STATIONS`; gỡ vai trò `ADMIN` hoặc khóa người dùng `ADMIN` cuối cùng còn hoạt động → 422 `LAST_ADMIN`. Tạo mới và cấp lại mật khẩu đặt `must_change_password = true`; cấp lại mật khẩu còn xóa khóa tạm và thu hồi mọi phiên; `locked = true` thu hồi mọi phiên.
  - CLI `pnpm --filter @vpm/api admin:create -- --username <u> --full-name <tên>`: tạo người dùng `ADMIN` + `all_stations`, in mật khẩu tạm một lần, nhật ký `source = 'SYSTEM'`; tên đã có → báo lỗi, không đổi gì.

- [ ] **Bước 1: Viết kiểm thử thất bại:**
  - `scope.test.ts` với cây `HN → HN-1 → HN-1a`, `HCM`: gán `HN` → `stationIds` = [HN, HN-1, HN-1a]; gán `HN-1` → [HN-1, HN-1a]; gán `HN-1a` và `HCM` → [HN-1a, HCM]; `all_stations` → `allStations: true`; trạm con ngừng hoạt động vẫn nằm trong phạm vi.
  - `stations.e2e.test.ts`: đặt cha của `HN` là `HN-1a` → 422 `STATION_CYCLE`; tự làm cha → 422; người có phạm vi `HN-1` gọi `GET /stations` chỉ thấy `HN-1`, `HN-1a`; `COORD` gọi `POST /stations` → 403.
  - `roles.e2e.test.ts`: `PUT` vai trò `COORD` thêm `sla.manage` → người `COORD` gọi được API cần `sla.manage` (dùng một route kiểm thử đăng ký riêng trong test app); quyền lạ `x.y` → 400; sửa `ADMIN` → 422 `ROLE_PROTECTED`; mỗi lần sửa có dòng `audit_log` `entity='role'`.
  - `users.e2e.test.ts`: tạo người dùng → có `temp_password`, đăng nhập bằng mật khẩu đó → `must_change_password: true`; `GET /me` trả `roles`, `permissions`, `stations` đúng; `CUSTOMER_SIGNER` thiếu `customer_id` → 422; có `station_ids` → 422 `SIGNER_NO_STATIONS`; gỡ `ADMIN` của ADMIN cuối → 422 `LAST_ADMIN`; cấp lại mật khẩu → phiên cũ của người đó 401, `audit_log` ghi `password_hash` là `***`; khóa người dùng → phiên của họ 401; `COORD` gọi `GET /users` → 403; thân trả về không có `password_hash`.
- [ ] **Bước 2: Chạy** → FAIL. **Bước 3: Viết** mã theo Interfaces; quyền tính ở mỗi yêu cầu từ CSDL (không lưu trong phiên) để sửa vai trò có hiệu lực ngay.
- [ ] **Bước 4: Chạy** lệnh kiểm tra xong → PASS. **Bước 5: Commit** – "M1: vai trò, quyền, cây trạm, phạm vi, người dùng".

---

### Task 4: Nhóm KTV, danh mục, cấu hình hệ thống và xem nhật ký

Độ khó: **vừa**. Căn cứ: FR-M1-05, 06, 10, 11; 3.2; 6.9; 7; D12, D38.

**Files:**
- Create: `packages/shared/src/{catalog.ts,schemas/teams.ts,schemas/catalog.ts}`
- Create: `apps/api/src/modules/m1-platform/{teams.controller.ts,teams.service.ts,catalog.controller.ts,catalog.service.ts,settings.controller.ts,audit.controller.ts}`
- Modify: `m1-platform/schema.ts` (bảng `team`, `catalog`; khóa ngoại `user.team_id`), migration mới + migration `--custom` khởi tạo danh mục; `scope.service.ts` (điền `ledTeamIds`); `users.service.ts` (quy tắc trưởng nhóm khi sửa người dùng)
- Test: `apps/api/test/m1/{teams.e2e.test.ts,catalog.e2e.test.ts,settings.e2e.test.ts,audit.e2e.test.ts}`

**Interfaces:**
- Consumes: `ScopeService`, `@RequirePermission` (Task 3), `SettingsService` (Task 2), `AuditService` (Task 1).
- Produces (`@vpm/shared`): `CATALOG_GROUPS` – bản ghi nhóm → `{ extensible: boolean }`: `EQUIPMENT_STATUS`, `SERVICE_STATUS`, `BRANCH_TYPE`, `GENDER` (`extensible: false` – bộ giá trị cố định theo mục 7), `OS`, `EQUIPMENT_TYPE` (`extensible: true`); `CATALOG_LEGACY_CODES` – mã số cũ → mã mới cho nhập dữ liệu (mục 7, bảng ánh xạ hai chiều).
- Khởi tạo danh mục (`code` – `label_en` – `label_vi`, mã số cũ theo thứ tự):
  - `EQUIPMENT_STATUS`: `IN_USE` In Use – Đang sử dụng; `TO_BE_INSTALLED` To be installed – Chờ lắp đặt; `SUSPENDED_SERVICE` Suspended Service – Tạm ngừng dịch vụ; `SCRAPPED` Scrapped – Đã thanh lý; `RETURNED_BACK` Returned Back – Đã trả lại; `DEMO`; `PILOT`; `TEST` (nhãn Việt giữ nguyên).
  - `SERVICE_STATUS`: `IN_SERVICE` In Service – Đang phục vụ; `OUT_OF_SERVICE` Out of Service – Ngừng phục vụ.
  - `BRANCH_TYPE`: `ONSITE` Onsite – Tại chi nhánh; `OFFSITE` Offsite – Ngoài chi nhánh; `TEST` TEST – Thử nghiệm.
  - `GENDER`: `MALE` Male – Nam; `FEMALE` Female – Nữ.
  - `OS`: `WIN_XP` Windows XP, `WIN_2000` Windows 2000, `WIN_NT` Windows NT, `WIN_XPE` Windows XPE, `WIN_7` Windows 7, `WIN_10` Windows 10 (không có mã số cũ).
  - `EQUIPMENT_TYPE`: để trống, Task 7 khởi tạo sau khi chốt Q1.
- API:
  - `GET /teams?station_id=` (danh sách trong phạm vi người gọi), `POST /teams` `{ station_id, name, lead_user_id, active }`, `PUT /teams/{id}` `{ name, lead_user_id, active, member_ids }` – quyền `team.manage`; trạm của nhóm ngoài phạm vi người gọi → 404.
  - `GET /catalog/{group}?include_inactive=` (mọi người dùng đã đăng nhập), `PUT /catalog/{group}` `{ items: [{ code, parent_code?, label_vi, label_en, sort, active }] }` – quyền `catalog.manage`; thêm hoặc sửa từng mã, mã không có trong danh sách giữ nguyên, **không xóa mã**; `code` khớp `^[A-Za-z0-9_.-]{1,40}$`, duy nhất trong nhóm không phân biệt hoa thường; nhóm lạ → 404.
  - `GET /settings`, `PUT /settings` `{ <khóa>: <giá trị> }` – quyền `settings.manage`; trả mỗi khóa `{ value, default }`.
  - `GET /audit?entity=&entity_id=&user_id=&from=&to=&page=&page_size=` – quyền `audit.view`; sắp `at` giảm dần rồi `id` giảm dần.
- Quy tắc nhóm (D12, D38): `lead_user_id` phải có vai trò `TEAM_LEAD` → 422 `TEAM_LEAD_NOT_ELIGIBLE`; `team.station_id` phải nằm trong phạm vi trạm của trưởng nhóm → 422 `TEAM_LEAD_OUT_OF_SCOPE`; thành viên đang ở một nhóm khác còn hoạt động → 409 `CONFLICT` (`details.user_id`); thành viên là `CUSTOMER_SIGNER` → 422 `TEAM_MEMBER_NOT_INTERNAL`; bỏ thành viên khỏi danh sách thì `user.team_id = null`. Khi sửa người dùng (Task 3): gỡ vai trò `TEAM_LEAD` của người đang làm trưởng nhóm → 422 `TEAM_LEAD_NOT_ELIGIBLE`; đổi trạm làm trạm của một nhóm họ phụ trách ra ngoài phạm vi → 422 `TEAM_LEAD_OUT_OF_SCOPE` (`details.team_ids`).
- Danh mục: nhóm `extensible: false` thêm mã mới → 422 `CATALOG_NOT_EXTENSIBLE`, đặt `active = false` → 422 `CATALOG_NOT_EXTENSIBLE`; sửa nhãn và `sort` luôn được.

- [ ] **Bước 1: Viết kiểm thử thất bại:**
  - `teams.e2e.test.ts`: trưởng nhóm có trạm `HN` lập nhóm ở `HN-1a` → 201 (kế thừa D37); lập ở `HCM` → 422 `TEAM_LEAD_OUT_OF_SCOPE`; trưởng nhóm không có vai trò `TEAM_LEAD` → 422; một người phụ trách 2 nhóm → `ScopeService.forUser` trả `ledTeamIds` đủ 2 nhóm; `COORD` phạm vi `HCM` sửa nhóm ở `HN` → 404; thành viên đã ở nhóm khác → 409; gỡ trạm `HN` của trưởng nhóm qua `PUT /users/{id}` → 422 `TEAM_LEAD_OUT_OF_SCOPE`.
  - `catalog.e2e.test.ts`: `GET /catalog/EQUIPMENT_STATUS` trả 8 mã đúng thứ tự mục 7; thêm `WIN_11` vào `OS` → 200; thêm mã vào `GENDER` → 422 `CATALOG_NOT_EXTENSIBLE`; thêm `win_xp` vào `OS` → 409 (trùng không phân biệt hoa thường); sửa `label_vi` của `IN_USE` → 200 kèm nhật ký; `ENG` gọi `PUT` → 403.
  - `settings.e2e.test.ts`: `GET /settings` có đủ 8 khóa với `default`; `PUT { "auth.lockout_minutes": 0 }` → 400; `PUT { "auth.max_failed_logins": 3 }` rồi đăng nhập sai 3 lần → khóa.
  - `audit.e2e.test.ts`: sau khi sửa một trạm, `GET /audit?entity=station&entity_id=<id>` có dòng với `old_value`/`new_value` đúng; `COORD` gọi → 403; `page_size=201` → 400.
- [ ] **Bước 2: Chạy** → FAIL. **Bước 3: Viết** mã. **Bước 4: Chạy** lệnh kiểm tra xong → PASS. **Bước 5: Commit** – "M1: nhóm KTV, danh mục, cấu hình, xem nhật ký".

---

### Task 5: M2 – Khách hàng, chi nhánh, người liên hệ và cấu hình khách hàng

Độ khó: **vừa**. Căn cứ: FR-M2-01 … 05, 07, 08; 3.2 (`CUSTOMER_SIGNER`); 6.2, 6.4 (`customer_config`); D7, D9, D10, D25, D40.

**Files:**
- Create: `packages/shared/src/{text.ts,schemas/customers.ts}`
- Create: `apps/api/src/modules/m2-customers/{m2.module.ts,schema.ts,customers.controller.ts,customers.service.ts,branches.service.ts,contacts.service.ts,customer-config.service.ts}`
- Modify: `apps/api/src/db/schema.ts`; `m1-platform/users.service.ts` (`user.customer_id` khóa ngoại, `branch_ids`); migration mới
- Test: `packages/shared/test/text.test.ts`, `apps/api/test/m2/{customers.e2e.test.ts,contacts.e2e.test.ts,customer-config.e2e.test.ts,signer-branches.e2e.test.ts}`

**Interfaces:**
- Produces (`@vpm/shared`): `normalizeText(v: string | null | undefined): string | null` – cắt khoảng trắng đầu cuối, bỏ mọi dấu `'` đứng đầu rồi cắt lại, chuỗi rỗng → `null` (FR-M2-05); `digitsOnly(s: string): string`; `BANK_NOTIFY_EVENTS` = `NEW`, `ASSIGN`, `PAUSE`, `ARRIVED`, `SOLVING`, `SOLVED`, `APPROVAL` (7 sự kiện D9/D40: tạo mới, điều phối, tạm dừng, đến nơi, bắt đầu sửa, đã giải quyết, chờ duyệt); `SIGNATURE_STAGES` = `BEFORE_SUBMIT`, `AT_APPROVAL`, `BOTH`; `CUSTOMER_LEVELS` = `VIP`, `MEDIUM`, `NORMAL`.
- Produces (`apps/api`): `CustomersService.exists(id): Promise<boolean>`, `BranchesService.belongsTo(branchId, customerId): Promise<boolean>`, `ContactsService.belongTo(contactIds: number[], customerId): Promise<boolean>` (Task 6, 7, 8 dùng).
- Bảng theo đặc tả 6.2: `customer` (không có trường tài khoản ngân hàng, D25; `level` cho phép `null`), `branch` (`type` là mã `BRANCH_TYPE`; `latitude`/`longitude` `numeric(9,6)`, trong khoảng ±90/±180), `contact` (`gender` là mã `GENDER`), `user_branch`; `customer_config` (`customer_id` khóa chính; `signature_stage` cho phép `null` = chưa cấu hình; `bank_notify_config`, `d10_review_rules` kiểu `jsonb`).
- API (quyền đọc `customer.view`, ghi khách hàng/chi nhánh/cấu hình `customer.manage`, ghi liên hệ `contact.manage`):
  - `GET /customers?q=&active=` (tìm `name`/`alias` chứa `q`, không phân biệt hoa thường; ký tự `%` `_` trong `q` được thoát), `GET /customers/{id}`, `POST /customers`, `PUT /customers/{id}`.
  - `GET/POST /customers/{id}/branches`, `PUT /customers/{id}/branches/{branchId}`.
  - `GET /customers/{id}/contacts?q=` (`q` khớp `name` hoặc – khi `q` có từ 3 chữ số – khớp chữ số của một trong ba SĐT), `POST /customers/{id}/contacts`, `PUT /customers/{id}/contacts/{contactId}`.
  - `GET /customers/{id}/config` – chưa lưu thì trả mặc định `{ signature_stage: null, bank_notify_config: { to: [], cc: [], events: <7 sự kiện = false> }, d10_review_rules: DEFAULT_REVIEW_RULES, is_default: true }` (`DEFAULT_REVIEW_RULES` nhập từ `@vpm/email-parser`); `PUT /customers/{id}/config` lưu cả bản (`to`, `cc` tối đa 20 địa chỉ email hợp lệ mỗi danh sách; `d10_review_rules` tối đa 50 quy tắc `{ match: 'prefix' | 'contains', pattern }`, `pattern` 1–200 ký tự sau khi cắt).
  - Người dùng (`PUT /users/{id}` của Task 3) nhận thêm `branch_ids` – chỉ cho `CUSTOMER_SIGNER`; chi nhánh không thuộc `user.customer_id` → 422 `BRANCH_NOT_OF_CUSTOMER`; `customer_id` không tồn tại → 422 `CUSTOMER_NOT_FOUND`.
- Mọi trường chữ đi qua `normalizeText` trước khi kiểm bắt buộc và lưu; bắt buộc: khách hàng `name`, `register_address`; chi nhánh `name`, `type`; liên hệ `name`, `gender`, `mobile_phone`.

- [ ] **Bước 1: Viết kiểm thử thất bại:**
  - `text.test.ts`: `normalizeText("  'Ngân hàng A ")` → `'Ngân hàng A'`; `"''B"` → `'B'`; `'   '` → `null`; `undefined` → `null`; `digitsOnly('0900.000 123')` → `'0900000123'`.
  - `customers.e2e.test.ts`: tạo khách hàng tên `"'TPBank Test "` → lưu `'TPBank Test'`; thiếu `register_address` → 400; gửi trường `bank_account` → 400 (zod `strict`); tìm `q=tpb` thấy; `q=%` không trả tất cả; chi nhánh tọa độ `latitude: 91` → 400; `type: 'XYZ'` → 400; `COORD` đọc được, `COORD` tạo khách hàng → 403.
  - `contacts.e2e.test.ts`: tìm `q=000123` khớp liên hệ có SĐT `0900 000 123`; thiếu `mobile_phone` → 400; `COORD` tạo liên hệ → 201 kèm nhật ký.
  - `customer-config.e2e.test.ts`: `GET` khách hàng mới → `is_default: true`, có 2 quy tắc D10 mặc định; `PUT` sự kiện lạ `CLOSE` → 400; `match: 'regex'` → 400; lưu rồi `GET` → đúng giá trị, `is_default: false`.
  - `signer-branches.e2e.test.ts`: gán `CUSTOMER_SIGNER` chi nhánh của khách hàng khác → 422 `BRANCH_NOT_OF_CUSTOMER`; chi nhánh đúng khách hàng → 200 và `user_branch` có dòng.
- [ ] **Bước 2: Chạy** → FAIL. **Bước 3: Viết** mã. **Bước 4: Chạy** lệnh kiểm tra xong → PASS. **Bước 5: Commit** – "M2: khách hàng, chi nhánh, liên hệ, cấu hình khách hàng".

---

### Task 6: M4 – Mức SLA, giờ cam kết, lịch làm việc, ngày lễ và cấu hình SLA

Độ khó: **vừa** (có phiên bản và thứ tự chọn lịch – dễ sai âm thầm). Căn cứ: FR-M4-01 … 05; 6.4; 11.6; D17, D22, D41.

**Files:**
- Create: `packages/shared/src/schemas/sla.ts`
- Create: `apps/api/src/modules/m4-sla-config/{m4.module.ts,schema.ts,sla-levels.controller.ts,sla-levels.service.ts,calendars.controller.ts,calendars.service.ts,sla-config.controller.ts,sla-config.service.ts}`
- Modify: `apps/api/src/db/schema.ts`; migration mới + migration `--custom` khởi tạo
- Test: `apps/api/test/m4/{sla-levels.e2e.test.ts,calendars.e2e.test.ts,calendar-resolve.test.ts,sla-config.e2e.test.ts}`

**Interfaces:**
- Consumes: `CustomersService.exists` (Task 5), `ScopeService` không dùng (cấu hình SLA chỉ `ADMIN`).
- Bảng theo đặc tả 6.4. **Phiên bản (FR-M4-04):** dòng `sla_commitment` và `work_calendar` không bao giờ bị sửa; mỗi lần đổi chèn dòng mới `version + 1`. `sla_commitment` duy nhất `(sla_level_id, with_part, version)`; giờ `numeric(6,2)` lớn hơn 0 và không quá 1000. `work_calendar` duy nhất `(customer_id, station_id, version)` với `NULLS NOT DISTINCT`; giờ dạng `HH:MM`, `end > start`; thứ Bảy, Chủ nhật cho phép `null` cả cặp (= nghỉ), không được `null` một nửa; `timezone` chỉ nhận `'+07:00'`. `holiday` thuộc một phiên bản lịch, duy nhất `(calendar_id, date)`; tạo phiên bản lịch mới thì chép ngày lễ sang (đổi ngày lễ cũng là tạo phiên bản mới). `sla_config` một dòng mỗi khách hàng, mặc định `feedback_threshold_minutes` 30, `early_arrival_warn_minutes` 180, `subtract_pause` `false`, `running_hours_per_day` 13, `rule_version` tăng 1 mỗi lần lưu (bắt đầu 1).
- Khởi tạo: `sla_level` `Service Level A` … `D` (chưa có giờ cam kết – ánh xạ hợp đồng còn chờ, mục 16.2 dòng 2); lịch mặc định hệ thống (`customer_id` và `station_id` đều `null`): thứ Hai–Sáu 08:30–18:00, thứ Bảy 08:30–12:00, Chủ nhật nghỉ, `+07:00`, `version` 1, `effective_from` `2000-01-01T00:00:00+07:00`, không ngày lễ.
- Produces (`apps/api`): `CalendarService.resolve(customerId: number | null, stationId: number | null, at: Date): Promise<ResolvedCalendar>` – thử lần lượt (1) khách hàng + trạm → (2) khách hàng → (3) trạm → (4) mặc định; ở mỗi bậc lấy phiên bản có `effective_from ≤ at` lớn nhất; bậc chưa có phiên bản hiệu lực tại `at` thì bỏ qua sang bậc sau. `interface ResolvedCalendar { calendarId: number; version: number; scope: 'CUSTOMER_STATION' | 'CUSTOMER' | 'STATION' | 'DEFAULT'; weekday: [string, string]; saturday: [string, string] | null; sunday: [string, string] | null; holidays: string[] }`. `SlaLevelsService.currentCommitment(levelId, withPart)`.
- API (quyền `sla.manage`; riêng `GET /sla/levels` nhận `sla.manage` hoặc `equipment.view`):
  - `GET /sla/levels` → mỗi mức kèm `commitments: { without_part, with_part }` (phiên bản mới nhất hoặc `null`); `POST /sla/levels` `{ name }`; `PUT /sla/levels/{id}` `{ name?, active?, commitments?: [{ with_part, response_hours, handling_hours, tat_hours, early_arrival_warn_minutes, base_version }] }` – `base_version` khác phiên bản mới nhất (hoặc khác `null` khi chưa có) → 409 `STALE_VERSION`; giá trị không đổi thì không tạo phiên bản.
  - `GET /sla/calendars` (phiên bản mới nhất của mỗi phạm vi), `GET /sla/calendars/{id}` (một phiên bản + ngày lễ), `POST /sla/calendars` `{ customer_id, station_id, weekday_start, …, effective_from?, holidays: [{ date, name }] }` – phạm vi đã có lịch → 409 `CONFLICT`; `PUT /sla/calendars/{id}` (thân như `POST`, không đổi phạm vi) – `id` không phải phiên bản mới nhất của phạm vi → 409 `STALE_VERSION`; `effective_from` (mặc định lúc gọi) sớm hơn của phiên bản trước → 422 `EFFECTIVE_FROM_BEFORE_PREVIOUS`; `GET /sla/holidays?calendar_id=`.
  - `GET /customers/{id}/sla-config` (chưa lưu → mặc định kèm `is_default: true`), `PUT /customers/{id}/sla-config`; khách hàng không tồn tại → 404.

- [ ] **Bước 1: Viết kiểm thử thất bại:**
  - `sla-levels.e2e.test.ts`: `GET` trả 4 mức A–D, `commitments` đều `null`; khai báo `4/4/8` (không thay linh kiện) và `4/14/18` (có thay) cho mức A → mỗi loại `version` 1; sửa giờ phản hồi thành 8 với `base_version: 1` → `version` 2 và dòng `version` 1 vẫn còn nguyên; gửi lại `base_version: 1` → 409 `STALE_VERSION`; gửi đúng giá trị cũ → không tạo phiên bản; `tat_hours: 0` → 400.
  - `calendars.e2e.test.ts`: lịch mặc định có sẵn; tạo lịch khách hàng A; tạo lần hai cùng phạm vi → 409; sửa thêm ngày lễ `2027-01-01` → phiên bản 2 có ngày lễ, phiên bản 1 không; sửa từ phiên bản 1 → 409 `STALE_VERSION`; `saturday_start` có mà `saturday_end` `null` → 400; `weekday_end` 08:00 < `weekday_start` → 400.
  - `calendar-resolve.test.ts`: có lịch (khách hàng A + trạm HN), (A), (trạm HN), mặc định → `resolve(A, HN)` = `CUSTOMER_STATION`; `resolve(A, HCM)` = `CUSTOMER`; `resolve(B, HN)` = `STATION`; `resolve(B, HCM)` = `DEFAULT`; lịch (A) có `effective_from` ngày mai → `resolve(A, HCM, bây giờ)` = `DEFAULT`; hai phiên bản của (A) → lấy phiên bản hiệu lực tại `at`, không lấy phiên bản sau `at`.
  - `sla-config.e2e.test.ts`: `GET` khách hàng mới → `{ feedback_threshold_minutes: 30, early_arrival_warn_minutes: 180, subtract_pause: false, running_hours_per_day: 13, is_default: true }`; `PUT` hai lần → `rule_version` 1 rồi 2; khách hàng 9999 → 404; `COORD` → 403.
- [ ] **Bước 2: Chạy** → FAIL. **Bước 3: Viết** mã. **Bước 4: Chạy** lệnh kiểm tra xong → PASS. **Bước 5: Commit** – "M4: mức SLA, lịch làm việc, ngày lễ, cấu hình SLA có phiên bản".

---

### Task 7: M3 – Thiết bị, tra cứu theo mã, liên hệ và cấu hình module

Độ khó: **phức tạp** (phạm vi trạm, trường nhạy cảm, mã hóa). Căn cứ: FR-M3-01, 02, 04, 05, 06; 5.3.1; 6.3; 3.3 (trường nhạy cảm); D3; K8. **Chờ Q1, Q3, Q4.**

**Files:**
- Create: `packages/shared/src/{equipment.ts,schemas/equipment.ts}`
- Create: `apps/api/src/common/crypto.ts`, `apps/api/src/modules/m3-equipment/{m3.module.ts,schema.ts,equipment.controller.ts,equipment.service.ts,equipment-lookup.service.ts,equipment-dto.ts}`
- Modify: `apps/api/src/config/env.ts` (`DATA_KEYS`, `DATA_KEY_CURRENT`), `.env.example`, `apps/api/src/db/schema.ts`; migration mới (+ `--custom` khởi tạo `EQUIPMENT_TYPE` theo Q1)
- Test: `apps/api/test/{crypto.test.ts,m3/equipment.e2e.test.ts,m3/equipment-scope.e2e.test.ts,m3/lookup.e2e.test.ts,m3/sensitive.e2e.test.ts}`

**Interfaces:**
- Consumes: `ScopeService` (Task 3), danh mục (Task 4), `CustomersService`, `BranchesService`, `ContactsService` (Task 5), mức SLA (Task 6).
- Produces (`@vpm/shared`): `EQUIPMENT_LOOKUP_RESULTS` = `TIM_THAY`, `KHONG_TIM_THAY`, `KHONG_CON_SU_DUNG`, `NHIEU_KET_QUA`; `EQUIPMENT_NO_TYPES` = `1` (Equipment S/N), `2` (Terminal No.); `IN_USE_STATUSES` (theo Q3); `EQUIPMENT_SENSITIVE_FIELDS` = `list_price`, `sales_price`, `settlement_price`, `cost_price`.
- Produces (`apps/api`):
  - `encryptSecret(plain: string): Buffer`, `decryptSecret(buf: Buffer): string` theo K8 (bản mã bị sửa → ném lỗi).
  - `EquipmentLookupService.lookup(noType: 1 | 2, code: string, scope?: UserScope): Promise<{ result: EquipmentLookupResult; items: LookupItem[] }>` – không truyền `scope` là tra toàn hệ thống (bộ đọc thư GĐ2 dùng). `LookupItem` **chỉ** gồm `equipment_id, serial_no, terminal_no, customer {id,name}, branch {id,name,address}, equipment_type, model, station {id,name}, equipment_status, warranty_start, warranty_end, sla_level {id,name}` (5.3.1 quy tắc 3).
- Quy tắc tra cứu (5.3.1): cắt khoảng trắng đầu cuối; rỗng → `KHONG_TIM_THAY`; `noType` khác 1, 2 → 400; so **chuỗi chính xác** với `serial_no` (loại 1) hoặc `terminal_no` (loại 2), không bỏ số 0 đầu, không ép số; 0 kết quả → `KHONG_TIM_THAY`; từ 2 kết quả (cùng hay khác khách hàng) → `NHIEU_KET_QUA` kèm toàn bộ danh sách; 1 kết quả có `equipment_status` thuộc `IN_USE_STATUSES` → `TIM_THAY`, còn lại (kể cả trống trạng thái) → `KHONG_CON_SU_DUNG`.
- Bảng `equipment` đúng cột đặc tả 6.3 (`serial_no` duy nhất; giá `numeric(14,2)`; `bios_password_enc` `bytea`; `equipment_status` theo Q4); `equipment_module` (thêm `id`; `parent_id` trỏ `equipment_module.id` cùng thiết bị; `ticket_id` chưa có khóa ngoại – bảng ticket ở GĐ3); `equipment_contact` khóa chính `(equipment_id, contact_id)`.
- Kiểm khi lưu: chữ qua `normalizeText` (`terminal_no` rỗng → `null`); `serial_no` trùng → 409 `CONFLICT` (`details.field = 'serial_no'`); `equipment_type` phải là mã `EQUIPMENT_TYPE` đang hoạt động, so không phân biệt hoa thường và lưu đúng mã chuẩn của danh mục; `equipment_status`, `service_status`, `os` là mã danh mục tương ứng → sai thì 422 `CATALOG_CODE_UNKNOWN` (`details.field`); `branch_id` không thuộc `customer_id` → 422 `BRANCH_NOT_OF_CUSTOMER`; `station_id`, `sla_level_id` không tồn tại hoặc mức SLA ngừng → 422.
- API (đọc `equipment.view`, ghi `equipment.manage`; luôn lọc theo phạm vi trạm người gọi, ngoài phạm vi → 404):
  - `GET /equipment` lọc `serial_no`, `terminal_no` (chứa, không phân biệt hoa thường), `equipment_type`, `station_id`, `customer_id`, `branch_id`, `equipment_status`, `service_status`, `has_modules`, `contract_no`; sắp theo `serial_no`.
  - `GET /equipment/{id}` (kèm tên khách hàng, chi nhánh, trạm, mức SLA; danh sách liên hệ; số module; `has_bios_password`), `POST /equipment`, `PUT /equipment/{id}` (nhận `bios_password` dạng chữ, lưu bằng `encryptSecret`).
  - `GET /equipment/{id}/modules` (cây lồng `children`), `GET /equipment/{id}/log` (nhật ký `entity` `equipment`, `equipment_module`, `equipment_contact` của máy), `GET /equipment/{id}/tickets` (trả `{ total: 0, items: [] }` đến GĐ3), `GET /equipment/{id}/contacts`, `PUT /equipment/{id}/contacts` `{ contact_ids }` (quyền `contact.manage`; liên hệ khác khách hàng của máy → 422 `CONTACT_NOT_OF_CUSTOMER`).
  - `GET /equipment/lookup?no_type=&code=` (lọc theo phạm vi người gọi).
  - `GET /equipment/{id}/bios-password` (quyền `equipment.view_sensitive`) → `{ bios_password }`, ghi `audit_log` `field='BIOS_PASSWORD_VIEWED'`, không ghi giá trị.
  - Người không có `equipment.view_sensitive`: phản hồi **không có** 4 trường giá; không phản hồi nào chứa `bios_password_enc`.

- [ ] **Bước 1: Viết kiểm thử thất bại:**
  - `crypto.test.ts`: mã hóa rồi giải → bằng chữ gốc; hai lần mã hóa cùng chữ ra hai bản khác nhau; sửa 1 byte tag → ném lỗi; bản mã bằng khóa 1, sau khi đổi `DATA_KEY_CURRENT=2` vẫn giải được.
  - `lookup.e2e.test.ts`: máy `terminal_no = '00123'` đang dùng → `lookup(2,'00123')` `TIM_THAY`; `'123'` → `KHONG_TIM_THAY`; `' 00123 '` → `TIM_THAY`; `''` → `KHONG_TIM_THAY`; tra `'00123'` theo loại 1 → `KHONG_TIM_THAY`; máy `SUSPENDED_SERVICE` → `KHONG_CON_SU_DUNG` kèm trạng thái; trống trạng thái → `KHONG_CON_SU_DUNG`; cùng `terminal_no` ở 2 khách hàng → `NHIEU_KET_QUA` 2 mục; `equipment_type` `i60xl` khớp mã `I60XL` khi lưu; `LookupItem` không có trường giá.
  - `equipment-scope.e2e.test.ts`: `COORD` phạm vi `HN` (kế thừa `HN-1`) thấy máy ở `HN-1`, không thấy máy `HCM` trong `GET /equipment`; `GET /equipment/<id máy HCM>` → 404; tra cứu mã máy `HCM` → `KHONG_TIM_THAY`; `COORD` `POST /equipment` → 403.
  - `sensitive.e2e.test.ts`: `ADMIN` thấy `sales_price`; `COORD` không có khóa `sales_price` trong JSON; không phản hồi nào có `bios_password_enc`; `GET /bios-password` bởi `COORD` → 403, bởi `ADMIN` → đúng mật khẩu và có dòng nhật ký `BIOS_PASSWORD_VIEWED`.
  - `equipment.e2e.test.ts`: tạo máy thiếu `serial_no` → 400; trùng → 409; chi nhánh của khách hàng khác → 422 `BRANCH_NOT_OF_CUSTOMER`; `equipment_status: 'XYZ'` → 422 `CATALOG_CODE_UNKNOWN`; `terminal_no: '  '` → lưu `null`; sửa máy sinh nhật ký đúng trường; cây module 2 cấp trả `children` đúng.
- [ ] **Bước 2: Chạy** → FAIL. **Bước 3: Viết** mã. **Bước 4: Chạy** lệnh kiểm tra xong → PASS. **Bước 5: Commit** – "M3: thiết bị, tra cứu theo mã, liên hệ, cấu hình module".

---

### Task 8: Nhập và xuất Excel dùng chung; nhập thiết bị, cấu hình module, danh bạ theo máy

Độ khó: **vừa** (nhiều quy tắc dữ liệu, ghi thẳng dữ liệu thật). Căn cứ: FR-M1-09, FR-M3-01, 03, 07; 11.1 mục 5. **Chờ Q1, Q2, Q4.**

**Files:**
- Create: `apps/api/src/common/excel/{excel-import.ts,excel-export.ts,upload.ts}`, `apps/api/src/modules/m3-equipment/{equipment-import.service.ts,equipment-export.service.ts,import-columns.ts}`
- Modify: `equipment.controller.ts`
- Test: `apps/api/test/excel/{excel-import.test.ts}`, `apps/api/test/m3/{import-equipment.e2e.test.ts,import-modules.e2e.test.ts,import-contacts.e2e.test.ts,export.e2e.test.ts}` (tệp `.xlsx` mẫu sinh trong kiểm thử bằng `exceljs`, không lưu tệp nhị phân vào kho)

**Interfaces:**
- Produces (`apps/api`):
  - `parseSheet(buf: Buffer, columns: ColumnSpec[]): ParsedRow[]` – đọc sheet đầu; dòng 1 là tiêu đề, khớp `ColumnSpec.header` sau khi cắt khoảng trắng, không phân biệt hoa thường; thiếu cột bắt buộc → lỗi cả tệp `MISSING_COLUMN`; mọi ô đọc thành **chuỗi** (ngày → `YYYY-MM-DD`); `ColumnSpec { key; header; required: boolean; textOnly?: boolean }` – ô kiểu số ở cột `textOnly` → lỗi dòng `CELL_MUST_BE_TEXT`.
  - `interface ImportResult { total_rows; valid_rows; imported_rows; created; updated; errors: { row: number; column: string | null; code: string; message: string }[] }` (`row` là số dòng Excel).
  - `writeSheet(columns: ColumnSpec[], rows: Record<string, string | null>[]): Promise<Buffer>` – cột `textOnly` định dạng Text (`@`).
- Tải lên: `multipart/form-data` trường `file`; chỉ `.xlsx` (đuôi tệp và 4 byte đầu `PK\x03\x04`), tối đa 10 MB, tối đa 20.000 dòng dữ liệu, sai → 400; trường `mode` = `VALID_ONLY` | `ALL_OR_NOTHING` (FR-M1-09), `dry_run` = `true|false` (chỉ kiểm, không ghi). Ghi trong **một giao dịch**; `ALL_OR_NOTHING` có lỗi → không ghi gì, `imported_rows = 0`.
- API (nhập `equipment.manage`, xuất `equipment.view`):
  - `GET /equipment/import/template?kind=equipment|modules|contacts` → tệp mẫu chỉ có dòng tiêu đề.
  - `POST /equipment/import` – cột = tên cột `equipment` đặc tả 6.3 trừ `id`, `bios_password_enc`, khóa ngoại; thay khóa ngoại bằng `customer_name`, `branch_name`, `station_name`, `sla_level_name` (khớp tên sau `normalizeText`, không phân biệt hoa thường; không thấy hoặc thấy nhiều → lỗi dòng `REF_NOT_FOUND`/`REF_AMBIGUOUS`; chi nhánh thiếu xử lý theo Q2); thêm cột `bios_password`. `serial_no`, `terminal_no`, `contract_no` là `textOnly`. Mã danh mục nhận mã, mã số cũ (`CATALOG_LEGACY_CODES`) hoặc `label_en`. Khóa dòng là `serial_no`: đã có → cập nhật các ô **có giá trị** (ô trống giữ nguyên), chưa có → tạo mới. Hai dòng cùng `serial_no` trong tệp → cả hai lỗi `DUPLICATE_IN_FILE`. Quy tắc kiểm như Task 7.
  - `POST /equipment/import-modules` – cột `equipment_serial_no`, `serial_no`, `parent_serial_no` và các cột còn lại của `equipment_module`; với mỗi máy có trong tệp, **thay toàn bộ** cây module của máy đó; `parent_serial_no` tìm trong các dòng cùng máy; không thấy cha hoặc tạo vòng → lỗi dòng `MODULE_PARENT_INVALID`.
  - `POST /equipment/import-contacts` – cột `equipment_serial_no`, `name`, `gender`, `mobile_phone`, `title`, `duty`, `office_phone`, `home_phone`, `email`; tìm liên hệ cùng khách hàng của máy theo `name` + chữ số `mobile_phone`, không có thì tạo; **thêm** liên kết `equipment_contact` (không gỡ liên kết cũ).
  - `GET /equipment/export` (cùng bộ lọc `GET /equipment`, lọc theo phạm vi, tối đa 50.000 dòng) → cùng cột với mẫu nhập thiết bị, nên xuất ra nhập lại được; cột giá chỉ có khi người gọi có `equipment.view_sensitive`; không bao giờ xuất `bios_password`.

- [ ] **Bước 1: Viết kiểm thử thất bại:**
  - `excel-import.test.ts`: ô `terminal_no` kiểu chuỗi `'00123'` → `'00123'`; ô kiểu số 123 → lỗi `CELL_MUST_BE_TEXT` ở đúng dòng; tiêu đề ` Serial_No ` vẫn khớp; thiếu cột bắt buộc → `MISSING_COLUMN`; ô ngày → `'2026-12-12'`.
  - `import-equipment.e2e.test.ts`: tệp 3 dòng (1 lỗi `CUSTOMER_NOT_FOUND`): `VALID_ONLY` → `imported_rows: 2`, `errors` có `row: 4`; `ALL_OR_NOTHING` → `imported_rows: 0`, CSDL không thêm máy nào; `dry_run: true` → kết quả kiểm như trên, CSDL không đổi; nhập lại tệp có ô `model` trống → máy giữ `model` cũ; `equipment_status` `'3'` → lưu `SUSPENDED_SERVICE`; tệp `.csv` đổi đuôi `.xlsx` → 400; 20.001 dòng → 400; `COORD` → 403; mỗi máy tạo có nhật ký.
  - `import-modules.e2e.test.ts`: cây 2 cấp nhập đúng `parent_id`; nhập lại tệp khác cho cùng máy → cây cũ bị thay; `parent_serial_no` không có → `MODULE_PARENT_INVALID`.
  - `import-contacts.e2e.test.ts`: liên hệ đã có (cùng tên + SĐT `0900 000 123` ghi `0900000123`) → không tạo mới, chỉ gắn máy; liên hệ mới → tạo và gắn.
  - `export.e2e.test.ts`: xuất rồi nhập lại chính tệp đó (`dry_run`) → 0 lỗi; `terminal_no` `'00123'` giữ số 0; `COORD` xuất không có cột giá và không thấy máy ngoài phạm vi.
- [ ] **Bước 2: Chạy** → FAIL. **Bước 3: Viết** mã (dùng `exceljs`; ghi lý do thư viện trong PR). **Bước 4: Chạy** lệnh kiểm tra xong → PASS. **Bước 5: Commit** – "Nhập/xuất Excel dùng chung; nhập thiết bị, module, danh bạ theo máy".

**Nghiệm thu với dữ liệu thật** (chủ dự án làm ngoài kho, không đưa tệp vào kho): chạy `POST /equipment/import` với `dry_run: true` trên tệp danh mục thiết bị hiện có → 0 lỗi; nhập thật; đối chiếu số máy theo khách hàng/trạm với nguồn (tiêu chí GĐ1 mục 13.4).

---

**Xong đợt 1.2 khi:** hai job CI xanh trên `dev` với đủ 8 task; nhập danh mục thiết bị thật qua `dry_run` không lỗi; phân quyền theo trạm (kế thừa trạm con) và nhóm KTV có kiểm thử; mọi thao tác ghi có dòng `audit_log`.

## Để lại cho đợt sau

- **Đợt 1.3 – giao diện web GĐ1:** 15 màn hình `AUTH-01`, `AUTH-02`, `AD-01` … `AD-06`, `CU-01`, `CU-02`, `EQ-01` … `EQ-03`, `SLA-01`, `SLA-02`; tệp ngôn ngữ vi/en (FR-M1-07), dịch mã lỗi API.
- **GĐ3:** `Idempotency-Key` cho API tạo mới (đặc tả 9.1, chủ yếu cho app mạng yếu); quyền ticket của `ENG`/`TEAM_LEAD`; phạm vi ticket `TEAM_LEAD`; xem nhật ký theo ticket cho các vai trò khác (`TK-03`).
- **Sau đợt 1.2:** cảnh báo chất lượng danh mục Terminal No. (FR-M3-08, P2); tìm kiếm không phân biệt dấu tiếng Việt (cần extension `unaccent`); giới hạn tần suất đăng nhập theo IP.

---

## Giao việc

| Task | Độ khó | `--model` agy | Người soát | Lý do chọn effort | Phụ thuộc |
|---|---|---|---|---|---|
| 1 | phức tạp | `gemini-4-carbon-medium` | `reviewer` Opus | Kết quả ghi sẵn, CI hai job bắt lỗi; độ khó nằm ở ghép công cụ | – |
| 2 | phức tạp | `gemini-4-carbon-high` | `reviewer` Opus | Bảo mật; lỗi phiên/CSRF dễ lọt kiểm thử | 1 |
| 3 | phức tạp | `gemini-4-carbon-high` | `reviewer` Opus | Phân quyền; sai phạm vi là lộ dữ liệu âm thầm | 2 |
| 4 | vừa | `gemini-4-neon-medium` | `reviewer` Sonnet | Quy tắc ghi sẵn, có kiểm thử | 3 |
| 5 | vừa | `gemini-4-neon-medium` | `reviewer` Sonnet | Như Task 4 | 3 |
| 6 | vừa | `gemini-4-neon-high` | `reviewer` Opus | Phiên bản và thứ tự chọn lịch dễ sai âm thầm | 5 |
| 7 | phức tạp | `gemini-4-carbon-high` | `reviewer` Opus | Phạm vi trạm, trường nhạy cảm, mã hóa | 4, 5, 6; Q1, Q3, Q4 |
| 8 | vừa | `gemini-4-neon-high` | `reviewer` Opus | Ghi thẳng dữ liệu thật; ô Excel mất số 0 đầu không báo lỗi | 7; Q2 |

- Task 4 và 5 chạy song song được. Mọi task sinh migration nối tiếp nhau trong `src/migrations/meta/_journal.json`: task gộp sau phải hợp nhất `dev` mới nhất, **xóa migration của mình rồi sinh lại** bằng `drizzle-kit generate` (không sửa tay journal, không sửa migration đã gộp).
- Mọi PR của đợt có migration nên **chủ dự án gộp**; trưởng nhóm soát, kiểm CI rồi báo chủ dự án.

Mỗi issue chép nguyên task tương ứng, kèm lệnh kiểm tra xong `pnpm lint && pnpm typecheck && pnpm build && pnpm test` và prompt giao việc:

> Đọc `AGENTS.md`, rồi làm issue #<số> theo `docs/plans/gd1-nen-tang-api.md` Task <N> (đọc cả mục Quyết định kỹ thuật, Ràng buộc chung và Điểm cần soát). Tạo nhánh `gd1/<số>-<mô-tả>` từ `dev`, viết kiểm thử trước, chạy lệnh kiểm tra xong và dán kết quả. Mở PR vào `dev` theo mẫu, ghi `Closes #<số>`. Chỗ đặc tả/kế hoạch không rõ: dừng và hỏi trong issue. Báo cáo cuối: `ĐẠT` hoặc `CHƯA ĐẠT` + lý do, và `TIẾP THEO`.
