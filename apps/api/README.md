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

## Chạy tiến trình nền (worker)

Tiến trình nền dùng `pg-boss` (schema `pgboss` riêng) và **không tự chạy migration**: cần chạy máy chủ API (hoặc migrate CSDL) trước. Khi khởi động, tiến trình nền chờ tối đa 60 giây cho tới khi không còn migration nào thiếu rồi mới khởi động `pg-boss`; nếu quá hạn sẽ thoát mã 1.

**Điều kiện chạy hai tiến trình cùng lúc:** máy chủ API và tiến trình nền **phải dùng chung cùng một `DATABASE_URL` (PostgreSQL)**. Chế độ mặc định PGlite trong bộ nhớ (khi bỏ trống `DATABASE_URL` và `PGLITE_DIR`) mở hai CSDL độc lập cho mỗi tiến trình nên tiến trình nền không thấy migration của API và sẽ hết hạn.

```bash
pnpm build
# Đặt cùng DATABASE_URL trong .env (hoặc biến môi trường) cho cả hai tiến trình:
pnpm --filter @vpm/api start
pnpm --filter @vpm/api start:worker
```

Nếu chỉ muốn chạy thử một tiến trình trên PGlite từ đĩa (`PGLITE_DIR`), cần migrate trước (ví dụ khởi động API với `PGLITE_DIR=/duong-dan` rồi dừng hẳn API) rồi mới khởi động `start:worker` với cùng `PGLITE_DIR` (PGlite chỉ cho một tiến trình truy cập cùng lúc).

Khi chạy với PostgreSQL (`DATABASE_URL`), tiến trình nền dùng tối đa 5 kết nối cho kho Drizzle và tối đa 3 kết nối cho `pg-boss` (`application_name = 'vpm-worker-jobs'`, bỏ qua `application_name` nếu có trong `DATABASE_URL`). Khi nhận `SIGINT`/`SIGTERM`, tiến trình nền chờ việc đang chạy tối đa 30 giây (`boss.stop()`) rồi mới đóng kho CSDL. Nếu sau 40 giây kể từ lúc bắt đầu tắt mà tiến trình vẫn chưa thoát (ví dụ truy vấn CSDL bị treo), chốt chặn ghi log `WORKER_SHUTDOWN_HARD_LIMIT` và thoát mã 1.

Tiến trình nền nhận hai hàng đợi: `email.process` (xử lý thư) và `email.process.dead` (thư đã thử hết số lần). Hiện chưa có vòng quét hộp thư nên chưa có gì tự đưa thư vào; phần này làm ở GĐ2 đợt 2.3. Máy chủ API chỉ gửi việc vào `email.process` khi quản trị viên chạy lại thư theo khoảng ngày, không chạy việc; chưa gửi được thì API trả 503 `JOB_QUEUE_UNAVAILABLE`.

### Lưu thư gốc `.eml`

Tệp luôn được mã hóa trước khi lưu. Đã đặt S3 hoặc `EML_DIR` thì bắt buộc có `DATA_KEYS`, để thư đã lưu còn đọc lại được sau khi khởi động lại.

| Biến | Ghi chú |
|---|---|
| `S3_ENDPOINT`, `S3_BUCKET`, `S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY` | Bắt buộc ở production, `S3_ENDPOINT` phải là `https:`. Không dùng bucket S3 Express |
| `S3_REGION`, `S3_FORCE_PATH_STYLE` | Mặc định `us-east-1`, `true` |
| `EML_DIR` | Thư mục lưu khi phát triển mà không cấu hình S3; bỏ trống thì dùng thư mục tạm của máy. Production bỏ qua |
| `EMAIL_SYSTEM_SENDERS` | Các địa chỉ gửi của chính hệ thống, cách nhau bằng dấu phẩy, để không đọc lại thư mình gửi |

### Tạo mẫu đọc thư TPBank

```bash
pnpm --filter @vpm/api email-template:init -- --customer-id <id khách hàng>
```

Mẫu tạo ra ở chế độ `OFF`. Mẫu đã có thì lệnh không đổi gì.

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
