# Task 02 – Tiến trình nền và pg-boss

**Đọc trước:** [phần chung](README.md) K1–K3; `apps/api/src/main.ts`, `db/client.ts`, `db/db.module.ts`; tài liệu pg-boss 12 (Context7 `/timgit/pg-boss`: `createQueue`, `work`, `stop`, PGlite, Drizzle).

## Phạm vi

| Tệp | Việc |
|---|---|
| `apps/api/src/worker.ts`, `worker.module.ts` (mới) | Khởi động tiến trình nền |
| `apps/api/src/jobs/job-queue.ts`, `boss.service.ts`, `jobs.module.ts` (mới) | Hàng đợi |
| `apps/api/src/db/client.ts`, `db/db.module.ts` | `max`, `pendingMigrations`, `bossOptions` |
| `apps/api/package.json`, `pnpm-workspace.yaml`, `pnpm-lock.yaml` | `pg-boss` và `@opentelemetry/api` theo mục Thư viện ở phần chung; `minimumReleaseAge`; script `start:worker` giống `start`, chạy `dist/worker.js` |
| `apps/api/README.md` | Cách chạy tiến trình nền |

Không làm: việc theo lịch, API gửi việc, gói Docker. `main.ts` không đổi. Task này chưa có việc nào để chạy; Task 08 đăng ký.

## Hợp đồng riêng

```ts
// db/client.ts
type DbConfig =
  | { kind: 'pg'; url: string; connectionTimeoutMillis?: number; max?: number }
  | { kind: 'pglite'; dataDir?: string };
interface DbHandle {
  db: Db; migrate(): Promise<void>; close(): Promise<void>;
  pendingMigrations(): Promise<number>;
  bossOptions(): ConstructorOptions;   // kiểu của pg-boss
}

// db/db.module.ts – AppModule dùng DbModule như cũ
class DbModule { static forWorker(): DynamicModule }   // cùng token ENV, DB_HANDLE, DB; max: 5

// jobs/boss.service.ts
class BossService implements JobQueue {
  start(): Promise<void>;   // boss.start(), rồi tạo hai hàng đợi
  stop(): Promise<void>;    // chờ việc đang chạy tối đa 30 giây
  enqueueEmail(tx: Db, emailId: number): Promise<void>;
  work(queue: QueueName, handler: (data: { email_id: number }) => Promise<void>): Promise<void>;
}

// worker.ts
export async function waitForMigrations(
  h: Pick<DbHandle, 'pendingMigrations'>,
  opts?: { timeoutMs?: number; intervalMs?: number },   // 60_000, 2_000
): Promise<void>;
```

- `pendingMigrations`: số mục trong `meta/_journal.json` trừ số dòng của `drizzle.__drizzle_migrations`, không nhỏ hơn 0. Chưa có schema hoặc bảng này (`3F000`, `42P01`) thì coi là 0 dòng; lỗi khác ném tiếp.
- `bossOptions`: PostgreSQL → `{ connectionString, max: 3, application_name: 'vpm-worker-jobs' }`; PGlite → `{ backend: 'pglite', db: fromPglite(client) }`.
- Tạo `email.process.dead` trước, rồi `email.process` với `retryLimit: 5, retryDelay: 30, retryBackoff: true, expireInSeconds: 300, deadLetter: 'email.process.dead'`. `createQueue` không đổi hàng đợi đã có, nên sau đó luôn gọi `updateQueue` với cùng tùy chọn.
- `work`: mỗi lần một việc (`batchSize: 1`). pg-boss đưa cho hàm xử lý một **mảng** việc, kể cả khi chỉ có một. Dữ liệu việc sai dạng thì ném lỗi chỉ có mã `JOB_DATA_INVALID`, không gọi `handler`.
- Sự kiện `error` của pg-boss: ghi log mã bằng `sqlStateOf`, không ghi thông báo gốc, không làm sập tiến trình.
- `WorkerModule` nhập `DbModule.forWorker()`, `CoreModule`, `M1Module`–`M4Module`, `JobsModule`. `JobsModule` cung cấp `BossService` và `JOB_QUEUE` trỏ tới nó.

**Khởi động:** `createApplicationContext(WorkerModule)` → `enableShutdownHooks` → `waitForMigrations` → `boss.start()` → đăng ký việc. Lỗi ở bất kỳ bước nào: ghi log qua `sanitizeForLog`, thoát mã 1.

**Tắt:** `boss.stop()` chạy xong rồi mới đóng kho CSDL. Xem `DbModule` đang đóng kho ở móc nào và đặt `boss.stop()` ở móc sớm hơn.

## Tiêu chí đạt

| ID | Ca | Khẳng định | Bỏ gì để đỏ |
|---|---|---|---|
| T02-01 | **Làm đầu tiên.** pg-boss khởi động trên PGlite đã migrate, gửi và nhận một việc | `handler` nhận đúng `{ email_id }` một lần | – |
| T02-02 | `enqueueEmail` trong giao dịch bị hủy, rồi trong giao dịch thành công | 0 việc; rồi đúng một việc | Gửi không truyền `db`. Đặt thời hạn 5 giây cho ca này: trên PGlite nó đỏ vì quá hạn, trên PostgreSQL đỏ vì có việc thừa |
| T02-03 | `handler` luôn ném lỗi (ca thử đặt `retryLimit: 0`) | Việc sang `email.process.dead`, giữ `email_id` | Bỏ `deadLetter` |
| T02-04 | `waitForMigrations`, đồng hồ giả | Dãy 2, 1, 0 → xong sau ba lần hỏi; luôn 1 → ném lỗi khi quá hạn | Bỏ vòng lặp |
| T02-05 | `pendingMigrations` | CSDL trống → bằng số mục trong journal; sau `migrate()` → 0 | Bỏ xử lý `42P01`/`3F000` |
| T02-06 | Tạo sẵn `email.process` với `retryLimit: 1`, rồi hai `BossService` lần lượt `start` | Không lỗi; `retryLimit` 5, `retryDelay` 30, `expireInSeconds` 300, có `deadLetter` | Bỏ `updateQueue` |
| T02-07 | Tắt khi `handler` đang chạy; `handler` chạy `SELECT 1` trên `DB` sau khi việc tắt đã bắt đầu | Câu lệnh thành công, `handler` xong rồi kho CSDL mới đóng | Đảo thứ tự tắt |
| T02-08 | `[Hồi quy]` API khởi động như cũ | Kiểm thử hiện có xanh, `AppModule` không tạo `BossService` | – |

T02-01, 02, 03, 06 phải xanh cả trên PGlite lẫn PostgreSQL.

## Bẫy

- PGlite chỉ có một kết nối: gọi pg-boss **không** truyền `db` khi đang mở giao dịch sẽ treo. Máy không có PostgreSQL thì dán dòng `FAIL` do quá hạn trên PGlite và ghi rõ như vậy.
- pg-boss tạo schema `pgboss` riêng, không đưa vào Drizzle, không thêm migration.
- Drizzle bọc lỗi của `pg`; dùng `getPgError` có sẵn để lấy mã.
- T02-01 hoặc T02-02 không chạy được thì **dừng và báo trưởng nhóm**, không tự viết hàng đợi thay thế.

## Bằng chứng trong PR

Dòng `FAIL` của T02-02 đến 07; `pnpm audit --prod`; log khởi động và tắt của `start:worker` trên PostgreSQL; bộ nhớ (RSS) của tiến trình nền và số kết nối CSDL khi rảnh, đo sau khi chạy 1 phút. Phần nào chưa chạy được thì ghi rõ.
