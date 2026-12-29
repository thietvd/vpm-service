# Cài VPM Service bằng Docker

Bốn dịch vụ trong `compose.yaml`: `postgres`, `api`, `worker` (tiến trình nền), `web` (Caddy: HTTPS, trang web, chuyển `/api/v1` tới `api`). Chỉ `web` mở cổng ra ngoài (80, 443).

Chưa có ở đây: chọn máy chủ, tên miền, kho tệp S3, sao lưu tự động và để bản sao lưu ở nơi khác, Uptime Kuma (GĐ2 đợt 2.3, Task 09).

## Cần có

- Docker Engine 25 trở lên, kèm Docker Compose v2.
- Tên miền đã trỏ về máy chủ, cổng 80 và 443 mở ra ngoài để Caddy tự xin chứng chỉ HTTPS.
- Kho tệp S3:
  - Địa chỉ `https:` (API từ chối `http:`).
  - Bucket **dành riêng cho bản cài này**. Mỗi đêm hệ thống xóa tệp thư gốc quá hạn mà không thư nào trong CSDL của nó dùng, nên bản chạy thử và bản thật dùng chung bucket thì sẽ xóa thư của nhau. Phục hồi CSDL vào một bản khác thì bản đó cũng phải dùng bucket khác.
  - Bucket **không bật lưu phiên bản**: hệ thống từ chối xóa thư quá hạn ở bucket có phiên bản, vì bản cũ vẫn còn trong kho.
  - Khóa truy cập có quyền **liệt kê**, đọc, ghi và **xóa** tệp. Quyền liệt kê để mỗi đêm tìm và xóa tệp thư gốc quá hạn mà không thư nào dùng; thiếu quyền này thì việc xóa thư quá hạn báo lỗi mỗi đêm.

## Biến môi trường

Để trong một tệp **ngoài kho mã**, ví dụ `/etc/vpm/vpm.env`, quyền `600`. Mỗi dòng một `TÊN=giá trị`. Giá trị có ký tự `$` thì bọc trong nháy đơn.

| Biến | Bắt buộc | Ghi chú |
|---|---|---|
| `SITE_ADDRESS` | Có | Tên miền, ví dụ `vpm.example.com`: Caddy tự bật HTTPS. `:80` là chạy HTTP, chỉ để thử |
| `APP_ORIGIN` | Có | Địa chỉ người dùng gõ trên trình duyệt, ví dụ `https://vpm.example.com`. Không có dấu `/` ở cuối. Sai thì không đăng nhập được |
| `POSTGRES_PASSWORD` | Có | Mật khẩu tài khoản quản trị CSDL (`postgres`). API không dùng tới |
| `DB_PASSWORD` | Có | Mật khẩu vai trò `vpm` mà API và tiến trình nền dùng. Khác `POSTGRES_PASSWORD`. Chỉ dùng chữ và số (`openssl rand -hex 24`) để ghép được vào `DATABASE_URL` |
| `DATABASE_URL` | Có | `postgres://vpm:<DB_PASSWORD>@postgres:5432/vpm` |
| `DATA_KEYS` | Có | Khóa mã hóa dữ liệu: `1:<khóa>`, khóa tạo bằng `openssl rand -base64 32`. **Mất khóa là mất dữ liệu đã mã hóa**, nên cất một bản ở nơi khác. Nhiều khóa thì cách nhau bằng dấu phẩy |
| `DATA_KEY_CURRENT` | Có | Số của khóa đang dùng để mã hóa, ví dụ `1` |
| `S3_ENDPOINT`, `S3_BUCKET`, `S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY` | Có | Kho lưu thư gốc |
| `S3_REGION`, `S3_FORCE_PATH_STYLE` | Không | Mặc định `us-east-1`, `true` |
| `EMAIL_SYSTEM_SENDERS` | Không | Các địa chỉ gửi của chính hệ thống, cách nhau bằng dấu phẩy |
| `LOGIN_RATE_LIMIT_PER_MIN` | Không | Mặc định `10` |
| `COOKIE_SECURE` | Không | Mặc định `true`. Chỉ đặt `false` khi thử bằng HTTP |
| `HTTP_PORT`, `HTTPS_PORT` | Không | Mặc định `80`, `443`. Chỉ để thử |

**Chạy thật thì luôn dùng HTTPS:** `SITE_ADDRESS` là tên miền, không đặt `COOKIE_SECURE`, `HTTP_PORT`, `HTTPS_PORT`. Chạy HTTP thì mật khẩu đi trên mạng không được mã hóa.

Hai mật khẩu CSDL chỉ có tác dụng ở lần tạo CSDL đầu tiên. Lần đó hỏng giữa chừng thì CSDL thiếu vai trò `vpm` và API không nối được: xem `docker compose logs postgres`, sửa lỗi, xóa volume rồi tạo lại. Chỉ xóa volume khi CSDL chưa có dữ liệu.

Thiếu biến bắt buộc thì lệnh dừng và nêu tên biến. Đừng dán kết quả của `docker compose config` vào đâu: lệnh đó in cả giá trị bí mật.

## Cài lần đầu

Mọi lệnh trong tài liệu này chạy ở gốc kho mã. Cách dùng các khối lệnh:

- Khối có dòng `TÊN=''` ở đầu thì điền giá trị vào giữa hai dấu nháy trước. Để trống thì khối tự dừng.
- Dán cả khối một lần. Các lệnh nối bằng `&&`: lệnh nào hỏng thì khối dừng ở đó, đọc lỗi rồi mới làm tiếp.

Mỗi phiên làm việc đặt ba biến này trước:

```bash
export COMPOSE_FILE=deploy/compose.yaml COMPOSE_ENV_FILES=/etc/vpm/vpm.env &&
  VPM_VERSION=$(git rev-parse --short HEAD) &&
  export VPM_VERSION
```

```bash
docker compose build &&
  docker compose up -d --wait
```

`api` tự chạy migration khi khởi động; `worker` và `web` chờ `api` khỏe rồi mới chạy. Phải `build` trước: `worker` dùng lại ảnh dựng cho `api` và không tìm ảnh trên mạng.

Tạo tài khoản quản trị. Lệnh in mật khẩu tạm một lần, đăng nhập xong phải đổi:

```bash
ADMIN_USER=''
ADMIN_NAME=''
docker compose exec api node apps/api/dist/cli/create-admin.js \
  --username "${ADMIN_USER:?}" --full-name "${ADMIN_NAME:?}"
```

`ADMIN_USER` là tên đăng nhập, `ADMIN_NAME` là họ tên.

Lệnh trong container gọi thẳng bằng `node`, không qua `pnpm`: container chỉ cho đọc nên Corepack không ghi được vào thư mục người dùng.

Xong thì làm mục "Kiểm sau khi chạy".

## Kiểm sau khi chạy

`up --wait` chưa đợi Caddy và `worker` khởi động xong, nên kiểm thêm:

```bash
DOMAIN=''
: "${DOMAIN:?}" &&
  docker compose ps &&
  curl --fail --retry 10 --retry-delay 3 --retry-all-errors "https://$DOMAIN/api/v1/health" &&
  docker compose logs --since 5m worker | grep 'VPM worker started'
```

`DOMAIN` là tên miền, không kèm `https://`. Đạt khi: bốn dịch vụ đều `running`; `curl` trả `{"status":"ok","db":"ok"}`; dòng `VPM worker started` hiện ra. Chưa thấy dòng đó thì chờ một phút rồi chạy lại lệnh cuối.

## Nâng cấp

1. **Xác định bản đang chạy** từ ảnh của container `api`, rồi lấy mã mới về. Không lấy theo mã đang mở trên máy, vì mã đó có thể đã đổi mà container thì chưa:

   ```bash
   OLD=''
   OLD_VERSION=''
   if git fetch &&
     IMAGE=$(docker inspect -f '{{.Config.Image}}' "$(docker compose ps -q api)") &&
     COMMIT=$(git rev-parse --verify --quiet "${IMAGE##*:}^{commit}") &&
     [ "${COMMIT#"${IMAGE##*:}"}" != "$COMMIT" ]; then
     OLD=$COMMIT
     OLD_VERSION=${IMAGE##*:}
     echo "OLD='$OLD' OLD_VERSION='$OLD_VERSION'"
   else
     echo 'Không xác định được bản đang chạy: DỪNG, không nâng cấp.'
   fi
   ```

   Chép lại dòng `OLD=… OLD_VERSION=…` vừa in, lúc quay lại bản trước cần dùng. Làm các bước sau trong cùng phiên; mở phiên khác thì dán lại dòng đó trước.

2. **Kiểm bản mới có đổi cấu trúc CSDL không.** `OLD` có sẵn từ bước 1, `NEW` là mã commit bản mới:

   ```bash
   NEW=''
   if [ -n "$OLD" ] && [ -n "$NEW" ] &&
     MIGRATIONS=$(git diff --name-only "$OLD" "$NEW" -- ':(top)apps/api/src/migrations') &&
     OLD_LOCK=$(git show "$OLD":pnpm-lock.yaml) &&
     NEW_LOCK=$(git show "$NEW":pnpm-lock.yaml) &&
     OLD_BOSS=$(grep '^  pg-boss@[^(]*:$' <<<"$OLD_LOCK" | sort -u) &&
     NEW_BOSS=$(grep '^  pg-boss@[^(]*:$' <<<"$NEW_LOCK" | sort -u) &&
     [ -n "$OLD_BOSS" ] && [ "$(wc -l <<<"$OLD_BOSS")" -eq 1 ] &&
     [ -n "$NEW_BOSS" ] && [ "$(wc -l <<<"$NEW_BOSS")" -eq 1 ]; then
     if [ -z "$MIGRATIONS" ] && [ "$OLD_BOSS" = "$NEW_BOSS" ]; then
       echo 'Cấu trúc CSDL không đổi: làm bước 3A.'
     else
       echo 'Cấu trúc CSDL đã đổi: làm bước 3B.'
     fi
   else
     echo 'Không kiểm được: DỪNG, không nâng cấp.'
   fi
   ```

   Khối này so thư mục migration và phiên bản `pg-boss`, vì gói này tự đổi bảng hàng đợi. Có hơn một phiên bản `pg-boss` cũng coi là không kiểm được. Chỉ làm đúng bước mà khối này in ra.

3. **Chạy bản mới**, với đúng `NEW` vừa kiểm.

   **3A. Cấu trúc CSDL không đổi:**

   ```bash
   git checkout "${NEW:?}" &&
     VPM_VERSION=$(git rev-parse --short HEAD) &&
     export VPM_VERSION &&
     docker compose build &&
     docker compose up -d --wait
   ```

   **3B. Cấu trúc CSDL đã đổi.** Dựng ảnh trước cho thời gian ngừng ngắn, rồi dừng dịch vụ và sao lưu. `BACKUP_DIR` là thư mục chứa bản sao lưu, xem mục "Sao lưu CSDL":

   ```bash
   BACKUP_DIR=''
   : "${BACKUP_DIR:?}" "${NEW:?}" &&
     git checkout "$NEW" &&
     VPM_VERSION=$(git rev-parse --short HEAD) &&
     export VPM_VERSION &&
     docker compose build &&
     docker compose stop web worker api &&
     bash deploy/db-backup.sh "$BACKUP_DIR"
   ```

   Chép lại đường dẫn tệp ở dòng cuối: quay lại bản trước cần đúng tệp này. Tên tệp mang phiên bản cũ là đúng, vì lấy từ container đang có. **Không có đường dẫn đó thì không đi tiếp**: CSDL chưa đổi gì, chạy lại bản cũ theo mục "Cấu trúc CSDL không đổi" ở "Quay lại bản trước".

   Có tệp rồi thì chạy riêng `api` để nó đổi cấu trúc CSDL:

   ```bash
   docker compose up -d --no-build --wait api
   ```

   Lệnh trên xong không lỗi thì chạy nốt `worker` và `web`. Từ lúc này quay lại bản trước sẽ mất dữ liệu ghi thêm:

   ```bash
   docker compose up -d --no-build --wait
   ```

4. Làm mục "Kiểm sau khi chạy". Không đạt, hoặc bước 3 dừng giữa chừng mà không sửa được, thì quay lại bản trước.

## Quay lại bản trước

### Cấu trúc CSDL không đổi

Dùng khi bước 2 lúc nâng cấp đã in "không đổi", hoặc bước 3B dừng trước khi chạy `api` bản mới. Không mất dữ liệu. Ảnh cũ vẫn còn trên máy nên không phải dựng lại:

```bash
OLD=''
OLD_VERSION=''
: "${OLD:?}" "${OLD_VERSION:?}" &&
  git checkout "$OLD" &&
  export VPM_VERSION="$OLD_VERSION" &&
  docker compose up -d --no-build --wait
```

`OLD` là mã commit bản cũ, `OLD_VERSION` là `VPM_VERSION` của bản cũ: lấy ở dòng đã chép lại ở bước 1 lúc nâng cấp.

Xong thì làm mục "Kiểm sau khi chạy".

### Cấu trúc CSDL đã đổi

Hệ thống không có migration lùi, nên phải đưa CSDL về bản sao lưu ở bước 3B rồi mới chạy bản cũ. **Mọi dữ liệu ghi sau lúc sao lưu sẽ mất.** Chưa mở `web` thì không mất gì. **Đã mở `web` cho người dùng thì phải hỏi chủ dự án trước.**

1. **Phục hồi khi mã đang mở vẫn là bản mới**, chưa `git checkout` bản cũ. `DUMP` là đường dẫn tệp đã chép lại:

   ```bash
   DUMP=''
   : "${DUMP:?}" &&
     docker compose stop web worker api &&
     bash deploy/db-restore.sh "$DUMP"
   ```

   Xem mã thoát ở mục "Mã thoát". Mã 3 chấp nhận được khi chưa mở `web`, vì chưa ai đổi được tài khoản.

2. **Chạy bản cũ**, `web` vẫn dừng:

   ```bash
   OLD=''
   OLD_VERSION=''
   : "${OLD:?}" "${OLD_VERSION:?}" &&
     git checkout "$OLD" &&
     export VPM_VERSION="$OLD_VERSION" &&
     docker compose up -d --no-build --wait api
   ```

3. Script báo không còn quản trị nào thì tạo quản trị phục hồi như bước 2 của mục "Phục hồi vì sự cố". Rồi chạy nốt, và làm mục "Kiểm sau khi chạy":

   ```bash
   docker compose up -d --no-build --wait
   ```

**Bản mới có đổi quyền của một vai trò thì mọi người thuộc vai trò đó sẽ bị khóa** sau khi phục hồi, dù không ai sửa tài khoản của họ. Quản trị mở khóa từng người ở màn "Người dùng và vai trò". Vai trò `ADMIN` không bị ảnh hưởng vì quyền của vai trò này không nằm trong bảng quyền.

## Sao lưu CSDL

```bash
BACKUP_DIR=''
bash deploy/db-backup.sh "${BACKUP_DIR:?}"
```

`BACKUP_DIR` là thư mục riêng ngoài kho mã, ví dụ `/var/backups/vpm`. Chưa có thì script tạo với quyền `700`; có sẵn mà quyền khác `700` thì script từ chối. Không phải dừng dịch vụ. Xong thì dòng cuối là đường dẫn tệp `vpm-<ngày giờ>-<phiên bản đang chạy>.dump`, đã được đọc lại trọn vẹn.

- **Chưa an toàn khi hỏng đĩa:** bản sao lưu vẫn nằm cùng máy.
- Bản sao lưu có dữ liệu cá nhân. Không gửi đi, không đổi quyền cho người khác đọc, xóa khi không cần.
- Bản sao lưu chỉ có CSDL. Thư gốc nằm ở kho S3.
- Phục hồi cần đúng `DATA_KEYS` của lúc sao lưu. Thiếu khóa đó thì không đọc được dữ liệu đã mã hóa.

## Phục hồi vì sự cố

CSDL quay về đúng lúc sao lưu, **mọi dữ liệu ghi sau lúc đó sẽ mất**. Script nạp vào một CSDL tạm, xong trọn vẹn mới thay cho CSDL đang dùng, nên đĩa cần đủ chỗ cho cả hai. Mọi phiên đăng nhập bị thu hồi.

Người đã bị khóa hay bớt quyền sau lúc sao lưu sẽ có lại quyền theo bản cũ. Vì vậy script **khóa mọi tài khoản khác với CSDL cũ** và in `id` cùng phần bị khác: khóa, khóa tạm, mật khẩu, vai trò, phạm vi.

1. **Dừng dịch vụ, sao lưu hiện trạng rồi phục hồi.** CSDL hiện tại hỏng tới mức không sao lưu được thì bỏ dòng `db-backup.sh`:

   ```bash
   BACKUP_DIR=''
   DUMP=''
   : "${BACKUP_DIR:?}" "${DUMP:?}" &&
     docker compose stop web worker api &&
     bash deploy/db-backup.sh "$BACKUP_DIR" &&
     bash deploy/db-restore.sh "$DUMP"
   ```

   Xem mã thoát ở mục "Mã thoát". Chép lại danh sách tài khoản script in ra.

2. **Chạy `api`, chưa mở `web`:**

   ```bash
   docker compose up -d --no-build --wait api
   ```

   Script báo không còn quản trị nào đăng nhập được thì tạo quản trị phục hồi với **tên mới**. Lệnh in mật khẩu tạm một lần:

   ```bash
   RESCUE=''
   docker compose exec api node apps/api/dist/cli/create-admin.js \
     --username "${RESCUE:?}" --full-name 'Quan tri phuc hoi'
   ```

3. **Chỉ khi mã thoát là 3:** script không so được nên chưa khóa ai. Tự kiểm mọi tài khoản rồi mới đi tiếp. Không kiểm được thì tạo quản trị phục hồi như trên rồi khóa hết những người còn lại. `RESCUE` là tên quản trị phục hồi, sai tên thì lệnh không khóa ai và in `INSERT 0 0`:

   ```bash
   RESCUE=''
   docker compose exec -T postgres psql -U vpm -d vpm -v ON_ERROR_STOP=1 -v rescue="${RESCUE:?}" <<'SQL'
   with newly_locked as (
     update "user"
     set locked = true, version = version + 1, updated_at = now(), updated_by = null
     where username <> lower(:'rescue')
       and not locked
       and exists (select from "user" where username = lower(:'rescue') and not locked)
     returning id
   )
   insert into audit_log (entity, entity_id, field, old_value, new_value, user_id, at, source)
   select 'user', id::text, 'locked', 'false', 'true', null, now(), 'SYSTEM'
   from newly_locked;
   SQL
   ```

4. **Mở `web`:**

   ```bash
   docker compose up -d --no-build --wait web
   ```

   Quản trị đăng nhập, xem từng tài khoản trong danh sách, chỉnh lại vai trò và phạm vi, cấp lại mật khẩu rồi **mới mở khóa**. Tài khoản ghi "không có trong bản sao lưu" thì phải tạo lại. Xong thì khóa tài khoản phục hồi nếu không dùng nữa.

5. **Chạy `worker`**, rồi làm mục "Kiểm sau khi chạy":

   ```bash
   docker compose up -d --no-build --wait
   ```

**Thư nhận sau lúc sao lưu** không còn trong CSDL, mà hộp thư có thể đã đánh dấu là đã đọc nên hệ thống không tự đọc lại. Hiện chưa có cách đọc lại từ một thời điểm; phần này thuộc việc nối hộp thư (Task 07). Kho S3 không cần làm gì: hệ thống tự dọn mỗi đêm.

CSDL trước khi phục hồi được giữ với tên `vpm_truoc_<ngày giờ>`, chỉ tài khoản `postgres` nối được. CSDL này cũng có dữ liệu cá nhân và chiếm chỗ trên đĩa: khi chắc chắn không cần nữa thì xóa bằng lệnh mà script in ra.

## Mã thoát của hai script

Xem mã thoát bằng `echo $?` ngay sau khối lệnh.

| Script | Mã | Nghĩa | Làm gì |
|---|---|---|---|
| `db-backup.sh` | 0 | Xong, dòng cuối là đường dẫn tệp | – |
| `db-backup.sh` | 1 | Không có tệp mới, các bản cũ vẫn nguyên | Đọc câu lỗi, sửa rồi chạy lại |
| `db-restore.sh` | 0 | Đã phục hồi, đã khóa các tài khoản khác với CSDL cũ (CSDL cũ trống thì không khóa ai) | Làm bước kế tiếp |
| `db-restore.sh` | 1 | Chưa phục hồi, CSDL đang dùng vẫn nguyên | Đọc câu lỗi, sửa rồi chạy lại |
| `db-restore.sh` | 3 | Đã phục hồi nhưng **không so được tài khoản, chưa khóa ai** | Không mở `web` trước khi làm bước 3 của "Phục hồi vì sự cố" |
| `db-restore.sh` | 4 | Mất kết nối lúc đổi tên, **không rõ đã đổi hay chưa** | Không mở dịch vụ nào. Xem danh sách CSDL như dưới đây |
| Cả hai | Khác | Bị ngắt giữa chừng (ví dụ Ctrl-C) | `db-restore.sh`: xem danh sách CSDL như dưới đây. `db-backup.sh`: chạy lại |

```bash
docker compose exec postgres psql -U postgres -lqt
```

Có `vpm_truoc_<ngày giờ của lần vừa chạy>` là đã phục hồi xong: đi tiếp, và coi như mã 3 nếu không còn thấy danh sách tài khoản script đã in. Không có tên đó là chưa đổi gì: chạy lại script được, CSDL tạm `vpm_phuc_hoi` còn sót sẽ tự bị xóa.

Chi tiết lỗi nằm ở tệp `loi-sao-luu.*` hoặc `loi-phuc-hoi.*` cạnh bản sao lưu. Tệp này **có thể chứa dữ liệu thật**: không gửi đi, xem xong thì xóa.

## Dựng lại trên máy mới

1. Chuẩn bị máy như mục "Cần có", lấy mã đúng phiên bản ghi trong tên tệp sao lưu, tạo tệp biến môi trường với **đúng `DATA_KEYS` cũ** và đúng bucket cũ. Bản cũ còn chạy ở máy khác thì không dùng chung bucket.
2. Chép tệp sao lưu vào một thư mục riêng quyền `700`, đặt ba biến của phiên làm việc, rồi phục hồi **trước khi chạy `api` lần đầu**. Script tự chạy `postgres`:

   ```bash
   DUMP=''
   : "${DUMP:?}" &&
     docker compose build &&
     bash deploy/db-restore.sh "$DUMP"
   ```

3. CSDL trên máy mới còn trống nên script **không so và không khóa ai**. Người bị khóa hay bớt quyền sau lúc sao lưu sẽ có lại quyền: làm từ bước 2 của mục "Phục hồi vì sự cố", xử lý như mã thoát 3.

## Những điều không nên làm

- `docker compose down -v`: xóa luôn CSDL và chứng chỉ HTTPS. Dừng hệ thống thì dùng `docker compose down`.
- Thêm `init: true` cho `worker`: tiến trình nền phải là tiến trình số 1 thì lúc dừng mới thoát mã 0.
- Mở `script-src` trong `Caddyfile` để chữa lỗi CSP. Tìm nguồn cần thêm và ghi rõ nguồn đó.

## Kiểm gói triển khai

`smoke.sh` và `smoke-ui.mjs` chạy ở job `docker` của CI, với biến giả và project riêng `vpm-smoke`. Không chạy trên máy chủ thật: script tạo tài khoản quản trị, dừng và dựng lại mọi dịch vụ.
