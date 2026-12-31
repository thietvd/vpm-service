# Task 12 – Tách tài khoản CSDL

**Đọc trước:** [phần chung](README.md); đặc tả 11.4, 11.5; `deploy/README.md`; `apps/api/src/db/client.ts`, `main.ts`, `worker.ts`, `cli/create-admin.ts`. Đối chiếu mã ở `dev` `09318fe`.

**Chủ dự án đã duyệt 30/12/2026. Chưa viết mã.** Phải xong trước khi cài máy chủ thật: lúc đó chưa có CSDL nào phải chuyển đổi.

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

## Chủ dự án đã duyệt (30/12/2026, đồng ý cả hai đề xuất)

| # | Câu hỏi | Đề xuất |
|---|---|---|
| 1 | Có làm việc này không, và lúc nào | Có, trước khi cài máy chủ thật. Để sau thì phải chuyển đổi trên CSDL đang có dữ liệu |
| 2 | Sửa `.github/workflows/ci.yml`: job `docker` thêm hai biến giả và một lệnh đổi cấu trúc CSDL; job `api-postgres` chạy thêm một lượt bằng tài khoản mới | Đồng ý. Không sửa thì job `docker` đỏ, vì gói cài đòi hai biến mới; thiếu lượt chạy thêm thì không biết ứng dụng còn thiếu quyền nào |

## Quyết định kỹ thuật

| # | Quyết định | Vì sao |
|---|---|---|
| T1 | Giữ `vpm` làm chủ, thêm `vpm_app` | Hai script sao lưu, phục hồi đang dựa vào `vpm` là chủ; bản sao lưu cũ vẫn dùng được |
| T2 | Biến mới `APP_DATABASE_URL` cho `api`, `worker`. `DATABASE_URL` giữ nguyên nghĩa cũ (tài khoản chủ), chỉ lệnh đổi cấu trúc dùng | Quay lại bản cũ thì `compose.yaml` cũ vẫn đọc `DATABASE_URL` và chạy được, không phải sửa tệp biến |
| T3 | Đổi cấu trúc là dịch vụ `migrate` nằm trong `profiles`, gọi rõ bằng `docker compose run --rm migrate` | Hỏng thì khối lệnh dừng ngay ở đó. Không để `up` tự gọi: chưa kiểm `--wait` xử lý ra sao với dịch vụ chạy xong rồi thoát |
| T4 | `api` không tự migrate khi `MIGRATE_ON_START=false`; còn thiếu migration thì dừng với mã `MIGRATIONS_PENDING` | Quên chạy lệnh thì thấy ngay, không chạy trên cấu trúc cũ. Máy lập trình và kiểm thử giữ mặc định `true`, không đổi cách làm |
| T5 | Bảng của `pg-boss` nâng bằng lệnh có sẵn `pg-boss migrate`, kiểm bằng `pg-boss doctor` của gói; `worker` chạy với `migrate: false` | Xem mục C |
| T6 | Cấp quyền **sau mỗi lần** migrate, không viết vào tệp migration | Bảng mới luôn có quyền; phục hồi bản sao lưu cũ rồi migrate là đủ quyền lại; PGlite trong kiểm thử không có vai trò này |
| T7 | Quyền đọc `drizzle.__drizzle_migrations` là **dấu đã xong**: lệnh `migrate` thu quyền này đầu tiên, trả lại cuối cùng | Hỏng ở bất kỳ bước nào thì `api`, `worker` không đọc được bảng này nên dừng, không cần viết thêm phép kiểm nào lúc khởi động |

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
| `apps/api/test/**` | Chế độ chạy bằng `vpm_app`, mục F. Chỉ đổi kết nối của câu dựng dữ liệu, không đổi khẳng định |
| `.github/workflows/ci.yml` | Câu hỏi 2, mục F |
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

`main.ts` và `create-admin.ts` gọi hàm này đúng chỗ đang gọi `migrate()`. `init-email-template.ts` hiện không migrate: giữ nguyên. `worker.ts` giữ cách chờ `pendingMigrations`: lỗi khi đọc (kể cả `42501`) đã được ném ra và làm tiến trình dừng.

`countPendingMigrations` giữ nguyên: chỉ `3F000`, `42P01` được coi là chưa có migration nào; `42501` phải ném ra. `formatSafeCliError` ở `create-admin.ts` thêm nhánh: gặp `MigrationsPendingError` thì in `MIGRATIONS_PENDING`.

### B. Quyền của `vpm_app`

```ts
// app-grants.ts
export const APP_ROLE = 'vpm_app';
/** Bảng chỉ được thêm dòng. Thêm bảng loại này thì thêm vào đây. */
export const APPEND_ONLY_TABLES = ['audit_log'] as const;
export class AppRoleError extends Error {} // message = 'APP_ROLE_MISSING' | 'APP_ROLE_UNSAFE'
/** Vai trò phải có, không phải superuser, không createdb, createrole, replication, bypassrls, không là thành viên của vai trò nào. */
export async function assertAppRole(db: Db, appRole?: string): Promise<void>;
/** Thu quyền đọc `drizzle.__drizzle_migrations`. Bảng chưa có thì không làm gì. */
export async function markNotReady(db: Db, appRole?: string): Promise<void>;
/** Một giao dịch: `assertAppRole`, thu hết quyền cũ, cấp lại. Chạy lại bao nhiêu lần cũng ra cùng kết quả. */
export async function applyAppGrants(db: Db, appRole?: string): Promise<void>;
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
| Database | Không cấp thẳng quyền nào |

`appRole` bỏ trống là `APP_ROLE`; chỉ kiểm thử mới truyền tên khác, lệnh `migrate` và `createTestDb` không truyền. Tên phải khớp `^[a-z_][a-z0-9_]{0,62}$`, sai thì ném `TypeError`; ghép vào câu lệnh bằng `sql.identifier`.

Không cấp `TRUNCATE`, `REFERENCES`, `TRIGGER`. Không cho `vpm_app` làm thành viên của `vpm`. Vai trò chưa có thì dừng với mã `APP_ROLE_MISSING`, có quyền thừa thì `APP_ROLE_UNSAFE`; không tự tạo hay tự sửa, vì `vpm` không có quyền đó.

- "Thu hết quyền cũ" gồm quyền cấp thẳng cho `vpm_app` trên: database hiện tại, ba schema, mọi bảng, sequence, hàm trong ba schema (có cả `drizzle.__drizzle_migrations_id_seq`). Không đụng quyền của `PUBLIC`.
- Database: **không cấp thẳng** quyền nào, chỉ thu. `vpm_app` kết nối bằng quyền `CONNECT` mặc định của `PUBLIC`. Lý do: `pg_restore` ở đây không có `--create` nên quyền cấp thẳng trên database mất sau phục hồi; và `db-restore.sh` chặn CSDL cũ bằng cách thu `CONNECT` của `PUBLIC`, cấp thẳng thì `vpm_app` vẫn vào được.
- Cả ba schema phải có sẵn; thiếu thì để lỗi của PostgreSQL ném ra, cả giao dịch hủy. `applyAppGrants` chỉ được gọi sau hai bước migrate.

### C. `cli/migrate.ts` và `pg-boss`

```ts
// cli/migrate.ts
/** Dùng chung cho lệnh và cho kiểm thử. Ném `MigrateError` khi hỏng. */
export async function migrateDatabase(opts: {
  url: string;
  migrationsDir?: string;
  appRole?: string;
}): Promise<void>;
export class MigrateError extends Error {
  // message = '<BƯỚC> <MÃ>', ví dụ 'MIGRATE 42501', 'BOSS_MIGRATE EXIT_1', 'BOSS_DOCTOR DRIFT', 'ROLE APP_ROLE_MISSING'
  constructor(step: 'ROLE' | 'MIGRATE' | 'BOSS_MIGRATE' | 'BOSS_DOCTOR' | 'GRANTS' | 'VERIFY', code: string);
}
```

Thứ tự, hỏng ở đâu thì dừng và thoát 1 ở đó:

| # | Bước | Việc |
|---|---|---|
| 1 | `ROLE` | `assertAppRole`, rồi `markNotReady` |
| 2 | `MIGRATE` | `handle.migrate()` |
| 3 | `BOSS_MIGRATE` | Lệnh con `pg-boss migrate` |
| 4 | `BOSS_DOCTOR` | Lệnh con `pg-boss doctor`, thoát khác 0 là `DRIFT` |
| 5 | `GRANTS` | `applyAppGrants`, trả lại quyền đã thu ở bước 1 |
| 6 | `VERIFY` | `pendingMigrations()` phải bằng 0, rồi in `Database ready` |

**Vì sao cần bước 4:** `pg-boss migrate` ghi phiên bản mới trước rồi mới tạo chỉ mục ngoài giao dịch. Hỏng ở đoạn tạo chỉ mục thì lần chạy lại thấy phiên bản đã mới nên báo xong, dù còn thiếu chỉ mục. `doctor` bắt được trường hợp này ở mọi lần chạy. Gặp `DRIFT` thì chưa mở dịch vụ: README hướng dẫn phục hồi bản sao lưu vừa tạo ở bước 3B rồi làm lại; CSDL mới cài, chưa có dữ liệu, thì báo người phụ trách.

- Dùng lệnh `migrate` của gói, **không** dùng `boss.start()` với `migrate: true`. Bản 12.43.0 để lại một phần việc của lần nâng (tạo chỉ mục) cho tiến trình nền chạy sau. Phần đó cần quyền chủ bảng nên `vpm_app` không làm được; lệnh của gói làm hết tại chỗ.
- Gọi bằng `execFile(process.execPath, [createRequire(import.meta.url).resolve('pg-boss/dist/cli.js'), 'migrate'])`, không qua shell (gói không khai `exports` nên đường dẫn này dùng được). Địa chỉ CSDL truyền qua biến môi trường `PGBOSS_DATABASE_URL` của riêng tiến trình con, không nằm trên dòng lệnh. Môi trường của tiến trình con chỉ có `PGBOSS_DATABASE_URL` và `PATH`.
- **Không in** đầu ra của lệnh con, `message`, `stack` hay địa chỉ CSDL, kể cả lỗi của chính tiến trình cha. Chỉ in `MigrateError.message`. Không dò mã trong đầu ra chữ. `<MÃ>`:
  - `AppRoleError`: chính `message` của nó.
  - Lỗi khác của tiến trình cha: `sqlStateOf(err)`, ra `UNKNOWN` thì thử `sqlStateOf(err.cause)`, vì Drizzle bọc lỗi của PostgreSQL trong `cause`. Làm ở `cli/migrate.ts`, không đổi `sqlStateOf`.
  - Lệnh con: `EXIT_<mã thoát>`; riêng bước `BOSS_DOCTOR` là `DRIFT`.
  - Bước `VERIFY` còn migration chưa chạy: `PENDING`.
- `createDb` nhận thêm `opts.bossMigrate?: boolean`, mặc định `true`. `db.module.ts` truyền `env.migrateOnStart`. `false` thì `bossOptions()` có thêm `migrate: false`; `worker` khi đó chỉ kiểm phiên bản, thiếu hoặc cũ thì dừng. Không cần `createSchema: false`: với `migrate: false` gói không đi vào đường tạo schema. Phần `supervise`, `schedule` của `worker` giữ nguyên.

### D. Gói cài

- `postgres-init.sh`: thêm `create role vpm_app login nosuperuser nocreatedb nocreaterole noreplication password …` từ `APP_DB_PASSWORD`, cùng cách giấu mật khẩu như `vpm`.
- `compose.yaml`:
  - `postgres` thêm biến `APP_DB_PASSWORD`.
  - `api`, `worker`: sửa **ngay trong** `x-server` thành `DATABASE_URL: ${APP_DATABASE_URL:?}`, thêm `MIGRATE_ON_START: 'false'`. Không khai `environment` riêng ở từng dịch vụ, vì phép gộp của YAML sẽ làm mất các biến chung.
  - `migrate` (mới): kế thừa `x-common`, **không** kế thừa `x-server`; `image: vpm-server:${VPM_VERSION:-local}`, `tmpfs: [/tmp]`, `pull_policy: never`, `profiles: [migrate]`, `restart: 'no'`, chờ `postgres` khỏe, lệnh `node apps/api/dist/cli/migrate.js`. Chỉ có biến `DATABASE_URL: ${DATABASE_URL:?}`: không nhận khóa dữ liệu hay khóa kho tệp, nên `migrate.ts` không gọi `loadEnv`.
- `README.md`:
  - Bảng biến môi trường: hai biến mới. "Những điều không nên làm": không điền tài khoản `vpm` vào `APP_DATABASE_URL`.
  - "Cài lần đầu": `build` → `run --rm migrate` → `up -d --wait`.
  - "Nâng cấp" bước 2: lệnh `git diff` so thêm `:(top)apps/api/src/db/app-grants.ts` và `:(top)apps/api/src/cli/migrate.ts`. Bản mới chỉ đổi danh sách quyền cũng phải đi bước 3B.
  - "Nâng cấp" bước 2: đọc `deploy/compose.yaml` của bản đang chạy và bản mới, không đọc được thì dừng. Bản mới có dịch vụ `migrate` mà bản đang chạy chưa có thì chỉ dẫn tới mục "Máy đã cài trước khi có `vpm_app`", không dẫn tới 3A hay 3B, dù cấu trúc CSDL không đổi.
  - "Nâng cấp" bước 3B: `run --rm migrate` trước khi chạy `api`.
  - "Quay lại bản trước" (cấu trúc đã đổi), "Phục hồi vì sự cố" bước 3, "Dựng lại trên máy mới" bước 4: chèn hai đoạn dưới đây. Khối chỉ tin nội dung trong commit. Đoạn đầu đặt ngay sau `git checkout`, trước mọi lệnh `docker`: so mã băm của `deploy/compose.yaml` trên đĩa với mã băm trong commit, khác thì dừng, vì Compose chạy theo tệp trên đĩa. Mỗi mã lấy vào một biến riêng để lệnh `git` lỗi là dừng ngay; không so bằng ống lệnh, vì ống lệnh bỏ mất lỗi của vế đầu. `--no-filters` để so đúng từng byte, kể cả ký tự xuống dòng. Không dùng `git diff`: lệnh đó bỏ qua tệp có cờ `assume-unchanged`, `skip-worktree`. Khối dừng ở đây thì README chỉ dẫn hỏi người phụ trách, không có lệnh trả tệp về. Đường dẫn có `./` để hai vế cùng tính từ thư mục đang đứng. Đoạn sau đặt ngay trước `up … api`: nội dung để xét lấy bằng `git show HEAD:./deploy/compose.yaml`, lỗi thì dừng. Cùng căn cứ với bước 2 của "Nâng cấp" (dòng đúng `  migrate:`), không dựa vào đầu ra của lệnh `docker` nào. Bản trước task này không có dịch vụ `migrate` thì khối tự bỏ qua, `api` bản đó tự migrate như cũ. Chỉ bỏ qua khi tệp có đủ bốn dòng `  postgres:`, `  api:`, `  worker:`, `  web:`; thiếu một dòng thì dừng.

    ```bash
    RUN_ID=$(git rev-parse HEAD:./deploy/compose.yaml) &&
    DISK_ID=$(git hash-object --no-filters deploy/compose.yaml) &&
    [ "$DISK_ID" = "$RUN_ID" ] &&
    ```

    ```bash
    { RUN_COMPOSE=$'\n'$(git show HEAD:./deploy/compose.yaml)$'\n' &&
      case $RUN_COMPOSE in
        *$'\n  migrate:\n'*) docker compose run --rm migrate ;;
        *$'\n  postgres:\n'*) [[ $RUN_COMPOSE = *$'\n  api:\n'* && $RUN_COMPOSE = *$'\n  worker:\n'* && $RUN_COMPOSE = *$'\n  web:\n'* ]] ;;
        *) false ;;
      esac; } &&
    ```

  - Mọi câu nói `api` tự chạy migration, ở `README.md` và ở `db-restore.sh`, sửa thành lệnh `migrate`. Tìm bằng `rg -n 'migration' deploy/`, cộng các câu không có chữ đó: README dòng 30, 45, 185, 239.
  - README dòng 239: nhánh "Cấu trúc CSDL không đổi" chỉ dùng khi bước 3B dừng **trước khi chạy `migrate`**. Đã chạy `migrate`, kể cả hỏng giữa chừng, thì đi nhánh phục hồi.
- **Máy đã cài trước task này** (hiện chưa có máy thật nào): một khối trong README, theo đúng thứ tự:
  1. Thêm `APP_DB_PASSWORD`, `APP_DATABASE_URL` vào tệp biến môi trường. Mật khẩu mới, khác hai mật khẩu cũ.
  2. Làm khối đầu của bước 3B (dừng dịch vụ, sao lưu).
  3. `docker compose up -d --no-build --wait postgres`: dựng lại container để có biến mới. Container cũ không có biến này, `\getenv` sẽ ra rỗng.
  4. Tạo vai trò bằng `docker compose exec -T postgres psql -U postgres …` với nội dung giống `postgres-init.sh`: `\getenv`, `set log_min_error_statement = panic`, rồi mới `create role`. Mật khẩu không nằm trên dòng lệnh, và chạy lại khi vai trò đã có cũng không ghi mật khẩu vào nhật ký.
  5. Làm nốt bước 3B.

### E. Phục hồi, quay lại bản cũ

| Tình huống | Điều phải đúng |
|---|---|
| Bản sao lưu có quyền của `vpm_app`, máy có vai trò này | Nạp được, quyền còn nguyên |
| Máy chưa có `vpm_app` | `db-restore.sh` kiểm trong pha `KIEM`, ngay sau dòng `open=1`, trước pha `NAP`; thiếu thì `fail` với câu nêu `vpm_app` và mục README tạo vai trò. Không đặt sớm hơn: script phải tự bật `postgres` và gỡ chặn của lần chạy dở trước đã. Không để `pg_restore` hỏng giữa chừng |
| Bản sao lưu cũ, chưa có quyền | Phải chạy `run --rm migrate` trước `api`. `api` khởi động mà không đọc được `drizzle.__drizzle_migrations` thì dừng, không coi là "thiếu 0 migration" |
| Đang phục hồi | `vpm_app` cũng bị chặn: script đặt giới hạn kết nối 0 và ngắt **mọi** kết nối, không lọc theo tên (ca T12-18) |
| Quay lại bản trước task này | Bản cũ dùng `DATABASE_URL` là tài khoản chủ, chạy như trước. Quyền đã cấp cho `vpm_app` nằm yên, không ảnh hưởng |

### F. Chạy bộ kiểm thử bằng `vpm_app`

- Biến `TEST_APP_ROLE_URL`: địa chỉ của `vpm_app` trên cùng máy chủ CSDL, tên CSDL trong địa chỉ được helper thay. Bỏ trống thì mọi thứ như hiện nay.
- Có biến: `createTestDb` tạo CSDL như cũ, gọi `migrateDatabase` bằng tài khoản quản trị, rồi trả `db`, `handle` nối bằng `vpm_app` với `bossMigrate: false`. `TestDb` và `TestApp` thêm `owner?: DbHandle` là kết nối của tài khoản quản trị; `createTestDb` luôn trả, không có biến thì chính là `handle`. Để tùy chọn vì `openSnapshotDb` không có. `close()` đóng cả hai rồi mới xóa CSDL.
- Ca nào đỏ vì `42501` thì xét từng ca: câu lệnh của **ứng dụng** thì dừng và báo trưởng nhóm, không tự thêm quyền; câu lệnh **dựng dữ liệu** của kiểm thử (tắt trigger, đổi cấu trúc, dọn bảng) thì chuyển sang `owner`. Liệt kê đủ trong PR. Không sửa khẳng định nào.
- Bảng giả của hạ tầng kiểm thử (`test_job` ở `helpers/email-module.ts`): `owner` tạo bảng rồi cấp `SELECT, INSERT, UPDATE, DELETE` trên **riêng bảng đó** cho `vpm_app`. Không áp dụng cho bảng thật.
- Ca kiểm chính trigger hay quyền của chủ bảng (`audit.test.ts`, ba câu sửa, xóa, làm rỗng `audit_log` đợi lỗi `append-only`) chạy trên `owner`. Phía `vpm_app` đã có ca riêng ở bảng dưới.
- Vai trò PostgreSQL dùng chung cho cả cụm, còn Vitest chạy các tệp song song. Vì vậy các ca có chữ P ở bảng dưới cần vai trò ứng dụng (`T12-03` đến `T12-08`, `T12-10`, `T12-16`, `T12-17`) **không được sửa, khóa hay xóa `vpm_app`**. Mỗi tệp kiểm thử tự tạo vai trò `vpm_app_test_<12 ký tự hex ngẫu nhiên>` kèm mật khẩu ngẫu nhiên, truyền qua `appRole`, và nối bằng vai trò đó. Dọn ở `afterAll` theo thứ tự: đóng kết nối, xóa CSDL của tệp, rồi xóa vai trò (còn CSDL thì PostgreSQL chặn xóa vai trò, mã `2BP01`).
- Tệp kiểm thử tự mở kết nối bằng `TEST_DATABASE_URL`, không qua `createTestDb`, giữ nguyên và được liệt kê trong PR.
- CI: bước "Số đo" của job `docker` đổi `psql -U vpm` thành `-U postgres`, vì `vpm` không xem được phiên của `vpm_app`. Job `api-postgres` thêm một bước tạo vai trò `vpm_app` với mật khẩu giả, và một bước chạy lại kèm `TEST_APP_ROLE_URL`.

## Tiêu chí đạt

Ca `P` chạy trên PostgreSQL thật (job `api-postgres`); ca `D` ở `smoke.sh` (job `docker`).

| Mã | Ca | Bỏ gì để đỏ |
|---|---|---|
| T12-01 | `prepareDb(true)` gọi `migrate` đúng một lần. `false` và thiếu 0: không gọi. `false` và thiếu 1: ném `MIGRATIONS_PENDING`, không gọi `migrate` | Nhánh `false`; phép so số còn thiếu |
| T12-02 | `MIGRATE_ON_START` bỏ trống là `true`; `false` là `false`; giá trị lạ thì lỗi nêu tên biến, không nêu giá trị | Từng nhánh |
| T12-03 P | Sau `applyAppGrants`, trên **mọi** bảng, sequence, schema, hàm và database: (a) quyền cấp thẳng cho `vpm_app` (`aclexplode`) bằng đúng bảng ở mục B; (b) quyền hiệu lực (`has_*_privilege`) không vượt bảng đó cộng phần mặc định của `PUBLIC`, viết cứng trong ca | (a) Từng dòng cấp quyền. (b) Cấp thêm một quyền cho `PUBLIC` |
| T12-04 P | Nối bằng `vpm_app`: `update`, `delete`, `truncate`, tắt trigger trên `audit_log`; tạo, sửa, xóa bảng; `set role vpm` đều bị từ chối, mã `42501`; `insert` vào `audit_log` được | Thêm quyền tương ứng |
| T12-05 P | Cấp dư cho `vpm_app` rồi chạy lại: về đúng danh sách của T12-03. Chạy hai lần liền ra cùng kết quả | Phần thu quyền cũ |
| T12-06 P | Tạo thêm một bảng rồi chạy lại: `vpm_app` đọc, ghi được | Bỏ phần cấp cho bảng mới |
| T12-07 P | Trên CSDL mà `vpm_app` đang có đủ quyền và còn một migration chưa chạy, gọi `migrateDatabase` lần lượt khi: thiếu vai trò (`APP_ROLE_MISSING`; đổi tên vai trò của ca bằng `alter role … rename to`, xong đổi lại để so quyền); có từng cờ `superuser`, `createdb`, `createrole`, `replication`, `bypassrls`; là thành viên của chủ CSDL; là thành viên của một vai trò khác (`APP_ROLE_UNSAFE`). Ca nào cũng: không đổi quyền, không chạy migration | Từng vế của phép kiểm vai trò; đưa `markNotReady` lên trước `assertAppRole` |
| T12-08 P | `worker` thật nối bằng `vpm_app`, `bossMigrate: false`: gửi, nhận, lịch, dọn của `pg-boss` chạy hết, không có lỗi `42501` | Quyền ở `pgboss` |
| T12-09 P | Nối bằng **tài khoản chủ** để tách cờ khỏi quyền, `bossMigrate: false`: (a) chưa có `pgboss`: dừng, không tạo schema; (b) `pgboss` ở phiên bản 48: dừng, phiên bản vẫn là 48 | `migrate: false` (cả hai nhánh đều đỏ) |
| T12-10 P | Nâng `pg-boss` từ phiên bản 48 lên 49 (bậc này có một chỉ mục tạo ngoài giao dịch): không còn việc chờ ở `pgboss.bam`, `doctor` thoát 0. Xóa chỉ mục đó khi phiên bản đã là 49 rồi chạy lại: dừng `BOSS_DOCTOR DRIFT`, không cấp quyền | Dùng `Contractor.migrate` của `boss.start()` thay lệnh của gói; bỏ bước 4 |
| T12-11 D | Mọi kết nối của `api`, `worker` là `vpm_app`, không có quyền quản trị, không là chủ bảng nào (sửa T06-12) | Trỏ lại `vpm` |
| T12-12 D | Biến môi trường của `api`, `worker` không có mật khẩu của `vpm` hay `postgres`; của `migrate` không có khóa dữ liệu, khóa kho tệp | Trả lại biến |
| T12-13 D | CSDL trống mà chưa chạy `migrate`: `api` không khỏe, nhật ký có `MIGRATIONS_PENDING`. Chạy `migrate` rồi `up` thì cả bốn dịch vụ khỏe | `MIGRATE_ON_START` |
| T12-14 D | Sao lưu rồi phục hồi: `vpm_app` có đúng quyền như trước, đăng nhập và ghi nhật ký được. Bản sao lưu bỏ hết quyền: chạy `migrate` xong thì cũng đúng như vậy | Bước `migrate` |
| T12-15 D | Máy không có `vpm_app`: `db-restore.sh` thoát 1, câu lỗi nêu `vpm_app` và có `Chưa làm gì.`, đầu ra không có dòng `CSDL tạm:`, CSDL đang dùng nguyên vẹn | Phép kiểm vai trò: script vào pha nạp nên có dòng `CSDL tạm:` |
| T12-16 P | Trên CSDL **đã chạy `migrateDatabase` xong một lần** (`vpm_app` đang đọc được bảng migration), chạy lại và cho hỏng lần lượt ở từng bước 2 đến 5: thoát 1, đúng tên bước và mã; sau đó `prepareDb(false)` nối bằng `vpm_app` ném `42501` dù `drizzle.__drizzle_migrations` đã đủ dòng. Chạy lại cho xong thì khởi động được | `markNotReady`; đổi `42501` thành "0 migration" |
| T12-17 P | Ở mọi đường hỏng của T12-16 và khi sai mật khẩu: đầu ra không chứa mật khẩu, địa chỉ CSDL, câu SQL hay đầu ra của lệnh con | In `err.message`; in `stderr` của lệnh con |
| T12-18 D | Trong lúc phục hồi (giới hạn kết nối 0): `vpm_app` không nối được vào `vpm`, kết nối đang mở bị ngắt. Xong thì nối lại được | Bỏ câu ngắt kết nối; bỏ câu đặt giới hạn |
| T12-19 D | Khối README cho máy cũ: container `postgres` cũ không có biến mới, chạy đủ năm bước thì `vpm_app` đăng nhập được. Chạy lại bước 4: báo đã có, nhật ký `postgres` không chứa mật khẩu | Bước 3; dòng `log_min_error_statement` |

Ngoài các ca trên: **toàn bộ** bộ kiểm thử API trên PostgreSQL chạy thêm một lần theo mục F, để tìm câu lệnh cần thêm quyền. Đo thời gian CI tăng thêm; quá 3 phút thì chỉ chạy các tệp có ghi dữ liệu và ghi rõ trong PR.

## Đã thử và chưa thử

- **Đã thử trên PGlite** (30/12/2026): vai trò không sở hữu bảng đọc, khóa dòng, chạy được `pg-boss` (khởi động, tạo hàng đợi, gửi, nhận, lịch, dọn); tạo, sửa, xóa bảng và `truncate` bị từ chối.
- **Đã đọc mã `pg-boss` 12.43.0:** với `migrate: false`, gói chỉ kiểm phiên bản và không chạy phần việc nền của lần nâng; lệnh `migrate` làm phần đó tại chỗ, nhưng hỏng giữa chừng rồi chạy lại thì báo xong dù thiếu chỉ mục (vì vậy có bước `doctor`). Phiên bản schema hiện tại là 49, bậc 49 có một chỉ mục loại này.
- **Chưa thử:** PostgreSQL thật; `pg-boss migrate` trong ảnh Docker chỉ đọc; phục hồi bản sao lưu có quyền của `vpm_app`. Người làm thử ba điều này **đầu tiên**; điều nào sai thì dừng và báo.

## Hoàn tác

Trỏ `APP_DATABASE_URL` về tài khoản `vpm` và chạy lại `api`, `worker` là như trước, không mất dữ liệu. Chỉ dùng tạm: khi đó lớp bảo vệ mới không còn.
