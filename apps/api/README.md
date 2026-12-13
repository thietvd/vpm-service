# VPM Service API (`@vpm/api`)

Máy chủ REST API xây bằng NestJS 12, Drizzle ORM, PostgreSQL (PGlite mặc định khi phát triển/kiểm thử) và Zod 4.

## Chạy cục bộ

Sao chép tệp mẫu môi trường ở **thư mục gốc của kho** (`.env` đặt tại gốc kho, script `start` tự nạp qua `--env-file-if-exists=../../.env`):

```bash
cp .env.example .env
```

Biên dịch và chạy API:

```bash
pnpm build
pnpm --filter @vpm/api start
```

Mặc định (khi không đặt `DATABASE_URL`), máy chủ chạy với PGlite trong bộ nhớ (hoặc thư mục `PGLITE_DIR` nếu cấu hình) và tự chạy migration trong `apps/api/src/migrations/`.

## Sinh migration CSDL

Migration lưu tại `apps/api/src/migrations/`. Không sửa các tệp migration đã gộp vào `dev`.

- Sinh migration tự động từ schema (`src/db/schema.ts`):

```bash
pnpm --filter @vpm/api db:generate --name=init_audit_log
```

- Sinh migration tùy chỉnh (trigger, dữ liệu khởi tạo…):

```bash
pnpm --filter @vpm/api db:generate --custom --name=<ten_migration>
```

## Tạo tài khoản ADMIN

Lệnh CLI tạo người dùng `ADMIN` ban đầu (bổ sung ở GĐ1 đợt 1.2 – Task 3):

```bash
pnpm --filter @vpm/api admin:create -- --username <username> --full-name "<họ tên>"
```

## Kiểm thử

- Mặc định (PGlite trong bộ nhớ, không cần cài PostgreSQL):

```bash
pnpm --filter @vpm/api test
```

- Chạy trên PostgreSQL thật (mỗi tệp kiểm thử tự tạo và xóa database riêng):

```bash
TEST_DATABASE_URL=postgres://postgres:postgres@localhost:5432/postgres pnpm --filter @vpm/api test
```
