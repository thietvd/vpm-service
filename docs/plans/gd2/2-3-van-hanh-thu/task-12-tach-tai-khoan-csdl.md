# Task 12 – Tách tài khoản CSDL

**Đọc trước:** [phần chung](README.md); đặc tả 11.4, 11.5; `deploy/README.md`; `apps/api/src/db/client.ts`, `main.ts`, `worker.ts`, `cli/create-admin.ts`. Đối chiếu mã ở `dev` `09318fe`.

**Bản nháp, chờ chủ dự án duyệt. Chưa viết mã.** Nên xong trước khi cài máy chủ thật: lúc đó chưa có CSDL nào phải chuyển đổi.

## Vì sao làm

API, tiến trình nền và bước đổi cấu trúc CSDL đang dùng chung tài khoản `vpm`, là **chủ** của mọi bảng. Nhật ký thao tác (`audit_log`) chống sửa, xóa bằng trigger, nhưng chủ bảng tắt được trigger. Ai chiếm được API là xóa được dấu vết, xóa được cả bảng.

| | Hiện nay | Sau khi sửa |
|---|---|---|
| API và tiến trình nền | Tài khoản chủ `vpm` | Tài khoản mới `vpm_app`: đọc, ghi dữ liệu; không đổi được cấu trúc, không tắt được trigger |
| `audit_log` | Chặn sửa, xóa bằng trigger | Thêm lớp thứ hai: `vpm_app` chỉ được đọc và thêm dòng |
| Đổi cấu trúc CSDL | `api` tự làm lúc khởi động | Lệnh riêng, chạy trước `api`, dùng `vpm` |
| Mật khẩu của `vpm` | Có trong container `api`, `worker` | Không còn trong hai container đó |
| Sao lưu, phục hồi | `vpm` | Vẫn `vpm` |

**Không chống được:** người có quyền root trên máy chủ, hoặc đọc được tệp biến môi trường. Chiếm được API thì vẫn đọc, sửa, xóa được **dữ liệu nghiệp vụ**, và thêm được dòng nhật ký giả.

## Quyền và dữ liệu thay đổi

- **Quyền của người dùng trong ứng dụng:** không đổi.
- **Quyền ở CSDL:** thêm vai trò `vpm_app` như bảng ở mục B.
- **Dữ liệu, bảng, API:** không đổi, không có migration mới.
- **Vận hành:** thêm hai biến môi trường. Cài mới và nâng cấp có đổi cấu trúc CSDL thêm một lệnh.

## Cần chủ dự án duyệt

| # | Câu hỏi | Đề xuất |
|---|---|---|
| 1 | Có làm việc này không, và lúc nào | Có, trước khi cài máy chủ thật. Để sau thì phải chuyển đổi trên CSDL đang có dữ liệu |
| 2 | Sửa `.github/workflows/ci.yml`: job `docker` thêm hai biến giả và một lệnh đổi cấu trúc CSDL | Đồng ý. Không sửa thì job này đỏ, vì gói cài đòi hai biến mới |

## Quyết định kỹ thuật

| # | Quyết định | Vì sao |
|---|---|---|
| T1 | Giữ `vpm` làm chủ, thêm `vpm_app` | Hai script sao lưu, phục hồi đang dựa vào `vpm` là chủ; bản sao lưu cũ vẫn dùng được |
| T2 | Biến mới `APP_DATABASE_URL` cho `api`, `worker`. `DATABASE_URL` giữ nguyên nghĩa cũ (tài khoản chủ), chỉ lệnh đổi cấu trúc dùng | Quay lại bản cũ thì `compose.yaml` cũ vẫn đọc `DATABASE_URL` và chạy được, không phải sửa tệp biến |
| T3 | Đổi cấu trúc là dịch vụ `migrate` nằm trong `profiles`, gọi rõ bằng `docker compose run --rm migrate` | Hỏng thì khối lệnh dừng ngay ở đó. Không để `up` tự gọi: chưa kiểm `--wait` xử lý ra sao với dịch vụ chạy xong rồi thoát |
| T4 | `api` không tự migrate khi `MIGRATE_ON_START=false`; còn thiếu migration thì dừng với mã `MIGRATIONS_PENDING` | Quên chạy lệnh thì thấy ngay, không chạy trên cấu trúc cũ. Máy lập trình và kiểm thử giữ mặc định `true`, không đổi cách làm |
| T5 | Bảng của `pg-boss` nâng bằng lệnh có sẵn `pg-boss migrate` của gói; `worker` chạy với `migrate: false` | Xem mục C |
| T6 | Cấp quyền **sau mỗi lần** migrate, không viết vào tệp migration | Bảng mới luôn có quyền; phục hồi bản sao lưu cũ rồi migrate là đủ quyền lại; PGlite trong kiểm thử không có vai trò này |

**Thư viện:** không thêm. **Ảnh hưởng hệ thống:** không thêm tiến trình chạy thường trực, không thêm kết nối; lệnh `migrate` dùng lại ảnh `vpm-server`.

## Phạm vi

| Tệp | Việc |
|---|---|
| `apps/api/src/config/env.ts` | `migrateOnStart: boolean`, biến `MIGRATE_ON_START`, mặc định `true` |
| `apps/api/src/db/prepare-db.ts` (mới) | `prepareDb`, mục A |
| `apps/api/src/main.ts`, `cli/create-admin.ts` | Gọi `prepareDb` thay `migrate()` |
| `apps/api/src/db/client.ts`, `db.module.ts` | `bossOptions` nhận cờ, mục C |
| `apps/api/src/db/app-grants.ts`, `cli/migrate.ts` (mới) | Mục B, C |
| `deploy/postgres-init.sh`, `compose.yaml`, `db-restore.sh`, `smoke.sh`, `README.md` | Mục D, E |
| `.github/workflows/ci.yml` | Câu hỏi 2 |
| `docs/thiet-ke/kien-truc.md` | Một đoạn: hai tài khoản, ai dùng gì |

**Không làm:** tách tài khoản riêng cho `api` và `worker`; tài khoản chỉ đọc cho báo cáo; khóa theo dòng (RLS); đổi cách sao lưu; đổi mật khẩu định kỳ.

## Hợp đồng riêng

### A. Khởi động

```ts
// prepare-db.ts
export class MigrationsPendingError extends Error {} // message = 'MIGRATIONS_PENDING'
/** true: chạy migration. false: chỉ kiểm, còn thiếu thì ném MigrationsPendingError. */
export async function prepareDb(
  handle: Pick<DbHandle, 'migrate' | 'pendingMigrations'>,
  migrateOnStart: boolean,
): Promise<void>;
```

`main.ts` và `create-admin.ts` gọi hàm này đúng chỗ đang gọi `migrate()`. `init-email-template.ts` hiện không migrate: giữ nguyên. `worker.ts` giữ cách chờ `pendingMigrations`.

### B. Quyền của `vpm_app`

```ts
// app-grants.ts
export const APP_ROLE = 'vpm_app';
/** Bảng chỉ được thêm dòng. Thêm bảng loại này thì thêm vào đây. */
export const APPEND_ONLY_TABLES = ['audit_log'] as const;
/** Một giao dịch: thu hết quyền cũ rồi cấp lại. Chạy lại bao nhiêu lần cũng ra cùng kết quả. */
export async function applyAppGrants(db: Db): Promise<void>;
```

| Đối tượng | Quyền |
|---|---|
| Schema `public`, `pgboss`, `drizzle` | `USAGE`, không có `CREATE` |
| Mọi bảng ở `public`, trừ bảng chỉ thêm | `SELECT, INSERT, UPDATE, DELETE` |
| `audit_log` | `SELECT, INSERT` |
| Mọi bảng ở `pgboss` | `SELECT, INSERT, UPDATE, DELETE` |
| `drizzle.__drizzle_migrations` | `SELECT` |
| Mọi sequence ở `public`, `pgboss` | `USAGE, SELECT` |
| Hàm | Không cấp thêm, dùng quyền mặc định của PostgreSQL |

Không cấp `TRUNCATE`, `REFERENCES`, `TRIGGER`. Không cho `vpm_app` làm thành viên của `vpm`. Vai trò chưa có thì dừng với mã `APP_ROLE_MISSING`; không tự tạo, vì `vpm` không có quyền tạo vai trò.

### C. `cli/migrate.ts` và `pg-boss`

Thứ tự, hỏng ở đâu thì thoát khác 0 ở đó: `handle.migrate()` → `pg-boss migrate` → `applyAppGrants` → `pendingMigrations()` phải bằng 0 → in `Database ready`.

- Dùng lệnh `migrate` của gói, **không** dùng `boss.start()` với `migrate: true`. Bản 12.43.0 để lại một phần việc của lần nâng (tạo chỉ mục) cho tiến trình nền chạy sau. Phần đó cần quyền chủ bảng nên `vpm_app` không làm được; lệnh của gói làm hết tại chỗ.
- Gọi bằng `execFile(process.execPath, [<đường dẫn cli của gói>, 'migrate'])`, không qua shell. Địa chỉ CSDL truyền qua biến môi trường `PGBOSS_DATABASE_URL` của riêng tiến trình con, không nằm trên dòng lệnh. Không in nguyên đầu ra của lệnh con khi hỏng: chỉ in mã thoát và SQLSTATE nếu có.
- `createDb` nhận thêm `opts.bossMigrate?: boolean`, mặc định `true`. `db.module.ts` truyền `env.migrateOnStart`. `false` thì `bossOptions()` có thêm `migrate: false, createSchema: false`; `worker` khi đó chỉ kiểm phiên bản, thiếu hoặc cũ thì dừng. Phần `supervise`, `schedule` của `worker` giữ nguyên.

### D. Gói cài

- `postgres-init.sh`: thêm `create role vpm_app login nosuperuser nocreatedb nocreaterole noreplication password …` từ `APP_DB_PASSWORD`, cùng cách giấu mật khẩu như `vpm`.
- `compose.yaml`:
  - `postgres` thêm biến `APP_DB_PASSWORD`.
  - `api`, `worker`: `DATABASE_URL: ${APP_DATABASE_URL:?}`, `MIGRATE_ON_START: 'false'`.
  - `migrate` (mới): ảnh `vpm-server`, `pull_policy: never`, `profiles: [migrate]`, `restart: 'no'`, chờ `postgres` khỏe, lệnh `node apps/api/dist/cli/migrate.js`. Chỉ có biến `DATABASE_URL: ${DATABASE_URL:?}`: không nhận khóa dữ liệu hay khóa kho tệp, nên `migrate.ts` không gọi `loadEnv`.
- `README.md`: hai biến mới; "Cài lần đầu" thành `build` → `run --rm migrate` → `up -d --wait`; bước 3B thêm `run --rm migrate` trước khi chạy `api`; mọi chỗ khác đang trông vào `api` tự migrate (phục hồi bản cũ hơn mã, dựng lại trên máy mới) thêm lệnh này; dòng "Những điều không nên làm": không điền tài khoản `vpm` vào `APP_DATABASE_URL`.
- **Máy đã cài trước task này** (hiện chưa có máy thật nào): một khối trong README tạo `vpm_app` bằng `postgres`, thêm hai biến, rồi làm bước 3B. Mật khẩu đi qua `\getenv`, không nằm trên dòng lệnh.

### E. Phục hồi, quay lại bản cũ

| Tình huống | Điều phải đúng |
|---|---|
| Bản sao lưu có quyền của `vpm_app`, máy có vai trò này | Nạp được, quyền còn nguyên |
| Máy chưa có `vpm_app` | `db-restore.sh` kiểm ngay ở đầu, trước khi đụng CSDL nào; thiếu thì dừng và chỉ tới khối tạo vai trò. Không để `pg_restore` hỏng giữa chừng |
| Bản sao lưu cũ, chưa có quyền | Phải chạy `run --rm migrate` trước `api`. `api` khởi động mà không đọc được `drizzle.__drizzle_migrations` thì dừng, không coi là "thiếu 0 migration" |
| Đang phục hồi | `vpm_app` cũng bị chặn: script đặt giới hạn kết nối 0 và ngắt **mọi** kết nối, không lọc theo tên. Thêm ca kiểm |
| Quay lại bản trước task này | Bản cũ dùng `DATABASE_URL` là tài khoản chủ, chạy như trước. Quyền đã cấp cho `vpm_app` nằm yên, không ảnh hưởng |

## Tiêu chí đạt

Ca `P` chạy trên PostgreSQL thật (job `api-postgres`); ca `D` ở `smoke.sh` (job `docker`).

| Mã | Ca | Bỏ gì để đỏ |
|---|---|---|
| T12-01 | `prepareDb(true)` gọi `migrate` đúng một lần. `false` và thiếu 0: không gọi. `false` và thiếu 1: ném `MIGRATIONS_PENDING`, không gọi `migrate` | Nhánh `false`; phép so số còn thiếu |
| T12-02 | `MIGRATE_ON_START` bỏ trống là `true`; `false` là `false`; giá trị lạ thì lỗi nêu tên biến, không nêu giá trị | Từng nhánh |
| T12-03 P | Sau `applyAppGrants`, liệt kê quyền của `vpm_app` trên **mọi** bảng, sequence, schema từ danh mục hệ thống và so đủ với bảng ở mục B | Từng dòng cấp quyền |
| T12-04 P | Nối bằng `vpm_app`: `update`, `delete`, `truncate`, tắt trigger trên `audit_log`; tạo, sửa, xóa bảng; `set role vpm` đều bị từ chối, mã `42501`; `insert` vào `audit_log` được | Thêm quyền tương ứng |
| T12-05 P | Cấp dư cho `vpm_app` rồi chạy lại: về đúng danh sách của T12-03. Chạy hai lần liền ra cùng kết quả | Phần thu quyền cũ |
| T12-06 P | Tạo thêm một bảng rồi chạy lại: `vpm_app` đọc, ghi được | Bỏ phần cấp cho bảng mới |
| T12-07 P | Chưa có vai trò: dừng `APP_ROLE_MISSING`, không đổi quyền nào | Phép kiểm vai trò |
| T12-08 P | `worker` thật nối bằng `vpm_app`, `bossMigrate: false`: gửi, nhận, lịch, dọn của `pg-boss` chạy hết, không có lỗi `42501` | Quyền ở `pgboss` |
| T12-09 P | Chưa chạy `pg-boss migrate`: `worker` dừng, không tạo schema `pgboss` | `migrate: false` |
| T12-10 P | Nâng `pg-boss` từ schema cũ hơn một bậc bằng lệnh mới: không còn việc nào chờ ở `pgboss.bam`, đủ chỉ mục (`detectDrift`) | Dùng `boss.start()` thay lệnh của gói |
| T12-11 D | Mọi kết nối của `api`, `worker` là `vpm_app`, không có quyền quản trị, không là chủ bảng nào (sửa T06-12) | Trỏ lại `vpm` |
| T12-12 D | Biến môi trường của `api`, `worker` không có mật khẩu của `vpm` hay `postgres`; của `migrate` không có khóa dữ liệu, khóa kho tệp | Trả lại biến |
| T12-13 D | CSDL trống mà chưa chạy `migrate`: `api` không khỏe, nhật ký có `MIGRATIONS_PENDING`. Chạy `migrate` rồi `up` thì cả bốn dịch vụ khỏe | `MIGRATE_ON_START` |
| T12-14 D | Sao lưu rồi phục hồi: `vpm_app` có đúng quyền như trước, đăng nhập và ghi nhật ký được. Bản sao lưu bỏ hết quyền: chạy `migrate` xong thì cũng đúng như vậy | Bước `migrate` |
| T12-15 D | Máy không có `vpm_app`: `db-restore.sh` dừng, CSDL đang dùng nguyên vẹn, không còn CSDL tạm | Phép kiểm ở đầu |

Ngoài các ca trên: **toàn bộ** bộ kiểm thử API trên PostgreSQL chạy thêm một lần với kết nối của ứng dụng là `vpm_app`, để tìm câu lệnh cần thêm quyền. Đo thời gian CI tăng thêm; quá 3 phút thì chỉ chạy các tệp có ghi dữ liệu và ghi rõ trong PR.

## Đã thử và chưa thử

- **Đã thử trên PGlite** (30/12/2026): vai trò không sở hữu bảng đọc, khóa dòng, chạy được `pg-boss` (khởi động, tạo hàng đợi, gửi, nhận, lịch, dọn); tạo, sửa, xóa bảng và `truncate` bị từ chối.
- **Đã đọc mã `pg-boss` 12.43.0:** với `migrate: false`, gói chỉ kiểm phiên bản và không chạy phần việc nền của lần nâng; lệnh `migrate` làm phần đó tại chỗ.
- **Chưa thử:** PostgreSQL thật; `pg-boss migrate` trong ảnh Docker chỉ đọc; phục hồi bản sao lưu có quyền của `vpm_app`. Người làm thử ba điều này **đầu tiên**; điều nào sai thì dừng và báo.

## Hoàn tác

Trỏ `APP_DATABASE_URL` về tài khoản `vpm` và chạy lại `api`, `worker` là như trước, không mất dữ liệu. Chỉ dùng tạm: khi đó lớp bảo vệ mới không còn.
