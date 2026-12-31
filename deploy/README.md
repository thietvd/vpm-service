# Cài VPM Service bằng Docker

Bốn dịch vụ trong `compose.yaml`: `postgres`, `api`, `worker` (tiến trình nền), `web` (Caddy: HTTPS, trang web, chuyển `/api/v1` tới `api`). Chỉ `web` mở cổng ra ngoài (80, 443). Dịch vụ thứ năm, `migrate`, là một lệnh chạy xong thì thoát: đổi cấu trúc CSDL và cấp quyền. `up` không chạy lệnh này, phải gọi rõ.

`api` và `worker` nối CSDL bằng vai trò `vpm_app`: đọc, ghi dữ liệu, nhưng không đổi được cấu trúc và không sửa, xóa được nhật ký thao tác. Trong năm dịch vụ, chỉ `migrate` nhận mật khẩu của tài khoản chủ `vpm`; `postgres` nhận cả ba mật khẩu để tạo các tài khoản.

Chưa có ở đây: chọn máy chủ, tên miền, kho tệp S3, sao lưu tự động và để bản sao lưu ở nơi khác, Uptime Kuma (GĐ2 đợt 2.3, Task 09).

## Cần có

- Docker Engine 25 trở lên, kèm Docker Compose v2.
- Tên miền đã trỏ về máy chủ, cổng 80 và 443 mở ra ngoài để Caddy tự xin chứng chỉ HTTPS.
- Kho tệp S3:
  - Địa chỉ `https:` (API từ chối `http:`).
  - Bucket **dành riêng cho bản cài này**. Mỗi đêm hệ thống xóa tệp thư gốc quá hạn mà không thư nào trong CSDL của nó dùng, nên bản chạy thử và bản thật dùng chung bucket thì sẽ xóa thư của nhau. Phục hồi CSDL vào một bản khác thì bản đó cũng phải dùng bucket khác.
  - Bucket **không bật lưu phiên bản**: hệ thống từ chối xóa thư quá hạn ở bucket có phiên bản, vì bản cũ vẫn còn trong kho.
  - Khóa truy cập cần quyền **liệt kê** (`s3:ListBucket` cho `ListObjectsV2`) trên **cả bucket** (bucket đã dành riêng cho bản cài và chỉ chứa `eml/`). Không giới hạn quyền liệt kê theo tiền tố vì khi gọi `HeadObject`/`GetObject` cho tệp không còn, kho S3 có thể trả "không được phép" (`403`) thay vì "không có tệp" (`404`), khiến lượt dọn mỗi đêm báo lỗi giả. Thiếu quyền liệt kê thì việc tìm và xóa tệp thư gốc quá hạn không có dòng thư cũng báo lỗi mỗi đêm.
  - Với từng tệp, khóa truy cập chỉ cần quyền **đọc** (`s3:GetObject` cho `GetObject` và `HeadObject`), **ghi** (`s3:PutObject`) và **xóa** (`s3:DeleteObject`) trong `eml/*`; không cần quyền nào khác.
  - Nếu nhật ký tiến trình nền lặp lại `code=EML_FILE_TOO_OLD`, đồng hồ của kho tệp đang chậm hơn máy chủ quá 12 giờ, cần chỉnh lại giờ; thư không mất vì vẫn ở hộp thư.

## Biến môi trường

Để trong một tệp **ngoài kho mã**, ví dụ `/etc/vpm/vpm.env`, quyền `600`. Mỗi dòng một `TÊN=giá trị`. Giá trị có ký tự `$` thì bọc trong nháy đơn.

| Biến | Bắt buộc | Ghi chú |
|---|---|---|
| `SITE_ADDRESS` | Có | Tên miền, ví dụ `vpm.example.com`: Caddy tự bật HTTPS. `:80` là chạy HTTP, chỉ để thử |
| `APP_ORIGIN` | Có | Địa chỉ người dùng gõ trên trình duyệt, ví dụ `https://vpm.example.com`. Không có dấu `/` ở cuối. Sai thì không đăng nhập được |
| `POSTGRES_PASSWORD` | Có | Mật khẩu tài khoản quản trị CSDL (`postgres`). API không dùng tới |
| `DB_PASSWORD` | Có | Mật khẩu vai trò `vpm`, chủ CSDL. Khác `POSTGRES_PASSWORD`. Chỉ dùng chữ và số (`openssl rand -hex 24`) để ghép được vào `DATABASE_URL` |
| `DATABASE_URL` | Có | `postgres://vpm:<DB_PASSWORD>@postgres:5432/vpm`. Chỉ lệnh `migrate` nhận biến này |
| `APP_DB_PASSWORD` | Có | Mật khẩu vai trò `vpm_app` mà API và tiến trình nền dùng. Khác hai mật khẩu trên, tạo cùng cách |
| `APP_DATABASE_URL` | Có | `postgres://vpm_app:<APP_DB_PASSWORD>@postgres:5432/vpm` |
| `DATA_KEYS` | Có | Khóa mã hóa dữ liệu: `1:<khóa>`, khóa tạo bằng `openssl rand -base64 32`. **Mất khóa là mất dữ liệu đã mã hóa**, nên cất một bản ở nơi khác. Nhiều khóa thì cách nhau bằng dấu phẩy |
| `DATA_KEY_CURRENT` | Có | Số của khóa đang dùng để mã hóa, ví dụ `1` |
| `S3_ENDPOINT`, `S3_BUCKET`, `S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY` | Có | Kho lưu thư gốc |
| `S3_REGION`, `S3_FORCE_PATH_STYLE` | Không | Mặc định `us-east-1`, `true` |
| `EMAIL_SYSTEM_SENDERS` | Không | Các địa chỉ gửi của chính hệ thống, cách nhau bằng dấu phẩy |
| `LOGIN_RATE_LIMIT_PER_MIN` | Không | Mặc định `10` |
| `COOKIE_SECURE` | Không | Mặc định `true`. Chỉ đặt `false` khi thử bằng HTTP |
| `HTTP_PORT`, `HTTPS_PORT` | Không | Mặc định `80`, `443`. Chỉ để thử |

**Chạy thật thì luôn dùng HTTPS:** `SITE_ADDRESS` là tên miền, không đặt `COOKIE_SECURE`, `HTTP_PORT`, `HTTPS_PORT`. Chạy HTTP thì mật khẩu đi trên mạng không được mã hóa.

Ba mật khẩu CSDL chỉ có tác dụng ở lần tạo CSDL đầu tiên. Lần đó hỏng giữa chừng thì CSDL thiếu vai trò `vpm` hoặc `vpm_app`, lệnh `migrate` báo lỗi: xem `docker compose logs postgres`, sửa lỗi, xóa volume rồi tạo lại. Chỉ xóa volume khi CSDL chưa có dữ liệu.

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
  docker compose run --rm migrate &&
  docker compose up -d --wait
```

- Phải `build` trước: `migrate` và `worker` dùng lại ảnh dựng cho `api`, không tìm ảnh trên mạng.
- `migrate` xong thì in `Database ready`. Hỏng thì in một dòng `<BƯỚC> <MÃ>`, xem mục "Mã lỗi của lệnh `migrate`".
- `compose.yaml` đặt sẵn `MIGRATE_ON_START=false` cho `api` và `worker`, kể cả lần cài đầu: hai dịch vụ này chỉ kiểm, không tự đổi cấu trúc CSDL. `up` báo `api` không khỏe mà `docker compose logs api` có `MIGRATIONS_PENDING` hoặc `42501` thì lệnh `migrate` chưa chạy, hoặc chưa chạy xong.
- `worker` và `web` chờ `api` khỏe rồi mới chạy.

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
     IMAGE=$(docker inspect -f '{{.Config.Image}}' "$(docker compose ps -aq api)") &&
     COMMIT=$(git rev-parse --verify --quiet "${IMAGE##*:}^{commit}") &&
     [ "${COMMIT#"${IMAGE##*:}"}" != "$COMMIT" ]; then
     OLD=$COMMIT
     OLD_VERSION=${IMAGE##*:}
     echo "OLD='$OLD' OLD_VERSION='$OLD_VERSION'"
   else
     echo 'Không xác định được bản đang chạy: DỪNG, không nâng cấp.'
   fi
   ```

   Chép lại dòng `OLD=… OLD_VERSION=…` vừa in, lúc quay lại bản trước cần dùng. Làm các bước sau trong cùng phiên; phải mở phiên khác thì xem mục "Làm tiếp ở phiên mới".

2. **Kiểm bản mới có đổi cấu trúc CSDL không.** `OLD` có sẵn từ bước 1, `NEW` là mã commit bản mới:

   ```bash
   NEW=''
   if [ -n "$OLD" ] && [ -n "$NEW" ] &&
     OLD_COMPOSE=$(git show "$OLD":deploy/compose.yaml) &&
     NEW_COMPOSE=$(git show "$NEW":deploy/compose.yaml) &&
     MIGRATIONS=$(git diff --name-only "$OLD" "$NEW" -- ':(top)apps/api/src/migrations' \
       ':(top)apps/api/src/db/app-grants.ts' ':(top)apps/api/src/cli/migrate.ts') &&
     OLD_LOCK=$(git show "$OLD":pnpm-lock.yaml) &&
     NEW_LOCK=$(git show "$NEW":pnpm-lock.yaml) &&
     OLD_BOSS=$(grep '^  pg-boss@[^(]*:$' <<<"$OLD_LOCK" | sort -u) &&
     NEW_BOSS=$(grep '^  pg-boss@[^(]*:$' <<<"$NEW_LOCK" | sort -u) &&
     [ -n "$OLD_BOSS" ] && [ "$(wc -l <<<"$OLD_BOSS")" -eq 1 ] &&
     [ -n "$NEW_BOSS" ] && [ "$(wc -l <<<"$NEW_BOSS")" -eq 1 ]; then
     if [[ $NEW_COMPOSE = *$'\n  migrate:\n'* && $OLD_COMPOSE != *$'\n  migrate:\n'* ]]; then
       echo 'Bản đang chạy chưa dùng `vpm_app`: làm mục "Máy đã cài trước khi có `vpm_app`".'
     elif [ -z "$MIGRATIONS" ] && [ "$OLD_BOSS" = "$NEW_BOSS" ]; then
       echo 'Cấu trúc CSDL không đổi: làm bước 3A.'
     else
       echo 'Cấu trúc CSDL đã đổi: làm bước 3B.'
     fi
   else
     echo 'Không kiểm được: DỪNG, không nâng cấp.'
   fi
   ```

   Khối này xem trước hết `compose.yaml` của hai bản có dịch vụ `migrate` không. Bản mới có mà bản đang chạy chưa có thì phải đổi tài khoản CSDL: chuyển sang mục "Máy đã cài trước khi có `vpm_app`", **không tự chọn 3A hay 3B**, kể cả khi cấu trúc CSDL không đổi.

   Cả hai bản đều có thì khối so thư mục migration, danh sách quyền của `vpm_app`, lệnh `migrate`, và phiên bản `pg-boss`, vì gói này có bảng hàng đợi riêng. Chỉ đổi danh sách quyền cũng phải làm bước 3B, vì quyền chỉ được cấp khi chạy `migrate`. Có hơn một phiên bản `pg-boss` cũng coi là không kiểm được. Chỉ làm đúng bước hoặc mục mà khối này in ra.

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

   Có tệp rồi thì đổi cấu trúc CSDL, xong mới chạy riêng `api`. Từ khối này trở đi, quay lại bản trước là phải phục hồi bản sao lưu:

   ```bash
   docker compose run --rm migrate &&
     docker compose up -d --no-build --wait api
   ```

   `migrate` hỏng thì khối dừng, `api` chưa chạy: xem mục "Mã lỗi của lệnh `migrate`", không mở dịch vụ. Xong không lỗi thì chạy nốt `worker` và `web`. Từ lúc một trong hai dịch vụ này chạy, quay lại bản trước có thể mất dữ liệu, xem mục "Cấu trúc CSDL đã đổi":

   ```bash
   docker compose up -d --no-build --wait
   ```

4. Làm mục "Kiểm sau khi chạy". Không đạt, hoặc bước 3 dừng giữa chừng mà không sửa được, thì quay lại bản trước.

## Làm tiếp ở phiên mới

Đang nâng cấp, quay lại hoặc phục hồi mà phải mở phiên khác thì **đừng dùng khối ba biến ở "Cài lần đầu"**: khối đó lấy phiên bản theo mã đang mở, có thể không phải bản cần chạy. Dùng khối này:

```bash
RUN_COMMIT=''
RUN_VERSION=''
: "${RUN_COMMIT:?}" "${RUN_VERSION:?}" &&
  export COMPOSE_FILE=deploy/compose.yaml COMPOSE_ENV_FILES=/etc/vpm/vpm.env VPM_VERSION="$RUN_VERSION" &&
  git checkout "$RUN_COMMIT"
```

Chọn dòng theo **đường đang đi**, không theo việc đã có `OLD` (đã chuyển sang "Dựng lại trên máy mới" vì `OLD` cũ hơn bản sao lưu thì theo hai dòng cuối, dù biết `OLD`):

| Đường đang đi và bước sắp làm | `RUN_COMMIT` | `RUN_VERSION` |
|---|---|---|
| Nâng cấp bước 2, hoặc khối đầu của bước 3A, 3B | `OLD` | `OLD_VERSION` |
| Nâng cấp bước 3B, các khối sau khi đã sao lưu | `NEW` | Thẻ ảnh của bản mới, xem `docker image ls vpm-server` |
| Quay lại bản trước, hoặc phục hồi vì sự cố vẫn chạy bản `OLD`: khối có `db-restore.sh` | `OLD` | `OLD_VERSION`. Khối đó tự chuyển sang mã mới nhất |
| Quay lại bản trước, hoặc phục hồi vì sự cố vẫn chạy bản `OLD`: mọi khối sau khi đã phục hồi | `OLD` | `OLD_VERSION` |
| Dựng lại trên máy mới (kể cả khi chuyển sang vì `OLD` quá cũ): từ lúc phục hồi tới hết bước 4 | `origin/main` | `local`. Bước 4 tự đặt lại cả hai; dừng giữa bước 4 thì làm lại cả bước đó |
| Dựng lại trên máy mới (kể cả khi chuyển sang vì `OLD` quá cũ): sau bước 4 | Thẻ ảnh của `api` | Thẻ ảnh của `api` |

`OLD`, `OLD_VERSION`, `NEW` là các giá trị đã chép lại ở "Nâng cấp"; điền lại cả các biến này nếu khối sắp chạy có dùng. Xem thẻ ảnh của `api` bằng lệnh dưới đây, lấy phần sau `vpm-server:`:

```bash
docker ps -a --filter label=com.docker.compose.service=api --format '{{.Image}}'
```

### Khi chưa lấy được mã mới nhất

Các khối phục hồi chạy `git fetch` rồi `git checkout origin/main` trước khi gọi script:

- `git fetch` hỏng vì mất mạng: bỏ dòng đó rồi chạy lại. `origin/main` khi đó là bản mới nhất đã tải về máy; không có `deploy/db-restore.sh` thì phải có mạng mới làm tiếp được.
- Báo thiếu biến môi trường: bản mới nhất cần thêm biến. Bổ sung theo bảng "Biến môi trường" của bản đó, giá trị chỉ dùng để chạy lệnh, rồi chạy lại.

## Quay lại bản trước

### Cấu trúc CSDL không đổi

Dùng khi bước 2 lúc nâng cấp đã in "không đổi", hoặc bước 3B dừng **trước khi chạy `migrate`**. Đã chạy `migrate`, kể cả hỏng giữa chừng, thì làm mục "Cấu trúc CSDL đã đổi".

Không mất dữ liệu. Ảnh cũ vẫn còn trên máy nên không phải dựng lại:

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

Hệ thống không có migration lùi, nên phải đưa CSDL về bản sao lưu ở bước 3B rồi mới chạy bản cũ. **Mọi dữ liệu ghi sau lúc sao lưu sẽ mất.**

- **`worker` hoặc `web` của bản mới đã chạy, dù chỉ một lúc, thì phải hỏi chủ dự án trước khi phục hồi.** Từ lúc chạy, `worker` đã có thể nhận thư, dọn thư hết hạn và xóa tệp trên kho S3. Phục hồi khi đó có thể mất dữ liệu, hoặc CSDL cũ trỏ tới tệp đã xóa, kể cả khi chưa mở `web`.
- Chỉ khi cả `worker` lẫn `web` của bản mới chưa chạy lần nào thì mới coi là không mất gì. Lệnh `up` báo lỗi thì `worker` vẫn có thể đã chạy. Không chắc thì coi là đã chạy.

1. **Phục hồi bằng script của bản mã mới nhất.** Bản cũ có thể chưa có script này. `DUMP` là đường dẫn tệp đã chép lại:

   ```bash
   DUMP=''
   : "${DUMP:?}" &&
     docker compose stop web worker api &&
     git fetch &&
     git checkout origin/main &&
     bash deploy/db-restore.sh "$DUMP"
   ```

   Xem mã thoát ở mục "Mã thoát". Thường là mã 3, vì bản sao lưu thiếu migration của bản mới.

2. **Chạy bản cũ**, `web` vẫn dừng:

   ```bash
   OLD=''
   OLD_VERSION=''
   : "${OLD:?}" "${OLD_VERSION:?}" &&
     git checkout "$OLD" &&
     git show HEAD:./deploy/compose.yaml | cmp -s - deploy/compose.yaml &&
     export VPM_VERSION="$OLD_VERSION" &&
     { RUN_COMPOSE=$'\n'$(git show HEAD:./deploy/compose.yaml)$'\n' &&
       case $RUN_COMPOSE in
         *$'\n  migrate:\n'*) docker compose run --rm migrate ;;
         *$'\n  postgres:\n'*) [[ $RUN_COMPOSE = *$'\n  api:\n'* && $RUN_COMPOSE = *$'\n  worker:\n'* && $RUN_COMPOSE = *$'\n  web:\n'* ]] ;;
         *) false ;;
       esac; } &&
     docker compose up -d --no-build --wait api
   ```

   Ngay sau `git checkout`, khối so từng byte `deploy/compose.yaml` trên máy với tệp đó trong bản vừa mở, khác thì dừng trước mọi lệnh `docker`. Đúng bản rồi thì khối đọc nội dung từ chính bản đó. Tệp có dịch vụ `migrate` thì khối chạy lệnh đó để cấp lại quyền cho `vpm_app`. Bản cũ hơn, chưa có dịch vụ này mà có đủ bốn dịch vụ kia, thì khối bỏ qua và `api` tự đổi cấu trúc CSDL. Hai mục dưới dùng cùng cách.

   Khối dừng mà không có dòng lỗi nào, hoặc `git` báo lỗi ở `deploy/compose.yaml`, thì `api` chưa chạy. Xem lý do bằng lệnh dưới đây. Lệnh chỉ nói hai tệp có khác nhau không, không in nội dung:

   ```bash
   git show HEAD:./deploy/compose.yaml | cmp - deploy/compose.yaml
   ```

   - Có dòng `fatal:`: đang đứng sai thư mục, hoặc bản đó không có tệp này. Về thư mục gốc của kho rồi chạy lại khối. Vẫn vậy thì dừng, hỏi người phụ trách.
   - Không in gì: tệp đúng bản, nhưng bản đó thiếu dịch vụ. Dừng, hỏi người phụ trách.
   - In dòng khác: tệp trên máy đã bị sửa hoặc bị xóa. Chạy khối dưới đây để cất rồi trả tệp về đúng bản, sau đó chạy lại khối phục hồi:

     ```bash
     KEEP=~/compose-lech.1 && mkdir -m 755 "$KEEP" &&
       git show :./deploy/compose.yaml >"$KEEP/index.yaml" &&
       { [ ! -e deploy/compose.yaml ] || cp deploy/compose.yaml "$KEEP/dia.yaml"; } &&
       echo "Đã cất ở $KEEP" &&
       git update-index --no-assume-unchanged deploy/compose.yaml &&
       git update-index --no-skip-worktree deploy/compose.yaml &&
       git restore --staged deploy/compose.yaml &&
       git restore deploy/compose.yaml
     ```

     `dia.yaml` là tệp đang nằm trên máy, `index.yaml` là bản đã `git add` (chưa `git add` lần nào thì là bản gốc). Chưa thấy dòng `Đã cất ở` thì tệp chưa bị đụng tới: hỏi người phụ trách. Hai bản này có thể có mật khẩu: không gửi đi, không cần nữa thì xóa.

3. **Làm mục "Kiểm tài khoản trước khi mở `web`".** Đã mở `web` ở bản mới thì luôn phải làm, dù mã thoát là 0 hay 3. Chưa mở `web` ở bản mới cũng chỉ được bỏ qua khi đủ cả ba điều ở đầu mục "Kiểm tài khoản trước khi mở `web`"; bỏ qua được mà script báo không còn quản trị nào thì vẫn làm bước 1 của mục đó.

4. Chạy nốt, rồi làm mục "Kiểm sau khi chạy":

   ```bash
   docker compose up -d --no-build --wait
   ```

**Bản mới có đổi quyền của một vai trò thì mọi người thuộc vai trò đó sẽ bị khóa** sau khi phục hồi, dù không ai sửa tài khoản của họ. Mở khóa như bước 5 của mục "Kiểm tài khoản trước khi mở `web`". Vai trò `ADMIN` không bị ảnh hưởng vì quyền của vai trò này không nằm trong bảng quyền.

## Sao lưu CSDL

```bash
BACKUP_DIR=''
bash deploy/db-backup.sh "${BACKUP_DIR:?}"
```

`BACKUP_DIR` là thư mục riêng ngoài kho mã, ví dụ `/var/backups/vpm`. Chưa có thì script tạo với quyền `700`; có sẵn mà quyền khác `700`, hoặc thuộc tài khoản khác, thì script từ chối. Sao lưu và phục hồi bằng cùng một tài khoản của máy chủ. Không phải dừng dịch vụ. Xong thì dòng cuối là đường dẫn tệp `vpm-<ngày giờ>-<phiên bản đang chạy>.dump`, đã được đọc lại trọn vẹn.

- **Chưa an toàn khi hỏng đĩa:** bản sao lưu vẫn nằm cùng máy.
- Bản sao lưu có dữ liệu cá nhân. Không gửi đi, không đổi quyền cho người khác đọc, xóa khi không cần.
- Bản sao lưu chỉ có CSDL. Thư gốc nằm ở kho S3.
- Phục hồi cần đúng `DATA_KEYS` của lúc sao lưu. Thiếu khóa đó thì không đọc được dữ liệu đã mã hóa.

## Phục hồi vì sự cố

CSDL quay về đúng lúc sao lưu, **mọi dữ liệu ghi sau lúc đó sẽ mất**. Script nạp vào một CSDL tạm, xong trọn vẹn mới thay cho CSDL đang dùng, nên đĩa cần đủ chỗ cho cả hai. Mọi phiên đăng nhập bị thu hồi.

Bản sao lưu có quyền của `vpm_app` nhưng không tạo được chính vai trò đó. `postgres` chưa có vai trò này thì script dừng, chưa làm gì: làm bước 1, 3, 4 của mục "Máy đã cài trước khi có `vpm_app`", kể cả khối kiểm đăng nhập ở bước 4, rồi chạy lại.

Người đã bị khóa hay bớt quyền sau lúc sao lưu sẽ có lại quyền theo bản cũ. Vì vậy script **khóa mọi tài khoản khác với CSDL cũ** và in `id` cùng phần bị khác: khóa, khóa tạm, mật khẩu, vai trò, phạm vi.

Script khởi động lại `postgres` lúc bắt đầu, và lần nữa khi hỏng giữa chừng, để không còn lệnh cũ nào chạy muộn. Trong lúc script chạy, cả CSDL đang dùng lẫn CSDL tạm đều tạm chuyển chủ sang `postgres` và bị chặn kết nối; riêng `vpm_app` không nối được vào CSDL tạm từ lúc tạo tới lúc thay xong. Đừng tự mở `psql` bằng tài khoản `postgres` lúc này: tài khoản đó không bị chặn, và thay đổi ghi vào sẽ mất.

1. **Xác định bản cần chạy** bằng khối ở bước 1 của mục "Nâng cấp", chép lại dòng `OLD=… OLD_VERSION=…`. Bản này **không được cũ hơn phiên bản trong tên tệp sao lưu**, vì mã cũ không chạy được với cấu trúc CSDL mới hơn. Cũ hơn, hoặc khối báo không xác định được vì container `api` không còn, thì làm bước 2 dưới đây rồi chuyển sang bước 3 của mục "Dựng lại trên máy mới".

2. **Dừng dịch vụ, sao lưu hiện trạng rồi phục hồi** bằng script của bản mã mới nhất:

   ```bash
   BACKUP_DIR=''
   DUMP=''
   : "${BACKUP_DIR:?}" "${DUMP:?}" &&
     docker compose stop web worker api &&
     git fetch &&
     git checkout origin/main &&
     bash deploy/db-backup.sh "$BACKUP_DIR" &&
     bash deploy/db-restore.sh "$DUMP"
   ```

   CSDL hỏng tới mức không sao lưu được hiện trạng thì dùng khối này:

   ```bash
   DUMP=''
   : "${DUMP:?}" &&
     docker compose stop web worker api &&
     git fetch &&
     git checkout origin/main &&
     bash deploy/db-restore.sh "$DUMP"
   ```

   Xem mã thoát ở mục "Mã thoát". Chép lại danh sách tài khoản script in ra. Khối dừng trước khi tới script thì xem mục "Khi chưa lấy được mã mới nhất".

3. **Chạy `api` đúng bản cần chạy, chưa mở `web`:**

   ```bash
   OLD=''
   OLD_VERSION=''
   : "${OLD:?}" "${OLD_VERSION:?}" &&
     git checkout "$OLD" &&
     git show HEAD:./deploy/compose.yaml | cmp -s - deploy/compose.yaml &&
     export VPM_VERSION="$OLD_VERSION" &&
     { RUN_COMPOSE=$'\n'$(git show HEAD:./deploy/compose.yaml)$'\n' &&
       case $RUN_COMPOSE in
         *$'\n  migrate:\n'*) docker compose run --rm migrate ;;
         *$'\n  postgres:\n'*) [[ $RUN_COMPOSE = *$'\n  api:\n'* && $RUN_COMPOSE = *$'\n  worker:\n'* && $RUN_COMPOSE = *$'\n  web:\n'* ]] ;;
         *) false ;;
       esac; } &&
     docker compose up -d --no-build --wait api
   ```

4. **Làm mục "Kiểm tài khoản trước khi mở `web`".** Chỉ được bỏ qua khi đủ cả ba điều ở đầu mục đó; bỏ qua được mà script báo không còn quản trị nào thì vẫn làm bước 1 của mục đó.

5. **Mở `web`.** Quản trị xử lý từng tài khoản trong danh sách như bước 5 của mục "Kiểm tài khoản trước khi mở `web`":

   ```bash
   docker compose up -d --no-build --wait web
   ```

6. **Chạy `worker`**, rồi làm mục "Kiểm sau khi chạy":

   ```bash
   docker compose up -d --no-build --wait
   ```

**Thư nhận sau lúc sao lưu** không còn trong CSDL, mà hộp thư có thể đã đánh dấu là đã đọc nên hệ thống không tự đọc lại. Hiện chưa có cách đọc lại từ một thời điểm; phần này thuộc việc nối hộp thư (Task 07). Kho S3 không cần làm gì: hệ thống tự dọn mỗi đêm.

CSDL trước khi phục hồi được giữ với tên `vpm_truoc_<mã lần chạy>`, chỉ tài khoản `postgres` nối được. CSDL này cũng có dữ liệu cá nhân và chiếm chỗ trên đĩa: khi chắc chắn không cần nữa thì xóa bằng lệnh mà script in ra.

## Kiểm tài khoản trước khi mở `web`

**Phải làm sau mọi lần phục hồi**, kể cả quay lại bản trước, dựng lại trên máy mới và sau mã 4. Chỉ được bỏ qua khi không thuộc trường hợp quay lại bản trước sau khi đã mở `web` ở bản mới, **và** thấy đủ cả ba điều sau:

- Mã thoát là 0.
- Script có in dòng `Đã so xong tài khoản với CSDL cũ.` Không thấy dòng đó, kể cả vì mất màn hình, thì phải kiểm.
- Từ lúc có sự cố (hoặc từ lúc bắt đầu quay lại), mọi lần chạy `db-restore.sh` trước lần này đều thoát mã 1. Lần trước đã thay CSDL thì lần này so với CSDL vừa phục hồi, không phải với CSDL cũ.

Không có ngoại lệ nào khác.

Lúc bắt đầu: `api` đã chạy xong bằng `up --wait`, nghĩa là CSDL đã đủ migration; `web` còn dừng.

**Bước 1. Tạo quản trị phục hồi** với tên chưa ai dùng. Lệnh in tên, `id` và mật khẩu tạm một lần, chép lại cả ba:

```bash
RESCUE=''
docker compose exec api node apps/api/dist/cli/create-admin.js \
  --username "${RESCUE:?}" --full-name 'Quan tri phuc hoi'
```

**Bước 2. So quyền của từng vai trò** với CSDL cũ. `OLD_DB` là tên `vpm_truoc_…` script đã in. Dòng bắt đầu bằng `>` là quyền chỉ có ở CSDL đang dùng, `<` là chỉ có ở CSDL cũ. Máy mới không có CSDL cũ để so thì sang thẳng bước 4:

```bash
OLD_DB=''
ROLES="with rows as (select r.code, p.permission from role r left join role_permission p on p.role_id = r.id) select code, permission from (select 0 as o, code, permission from rows union all select 1, 'HET', count(*)::text from rows) t order by o, code, permission"
ROLE_OK='ended { bad = 1; next } $1 == "HET" && NF == 2 && $2 ~ /^[0-9]+$/ { ended = 1; total = $2; next } { n++ } END { exit (bad || !ended || n == 0 || total "" != (n + 0) "") ? 1 : 0 }'
: "${OLD_DB:?}" &&
  ROLE_DIR=$(mktemp -d) &&
  docker compose exec -T postgres psql -U postgres -d "$OLD_DB" -v ON_ERROR_STOP=1 -Atc "$ROLES" >"$ROLE_DIR/cu" &&
  docker compose exec -T postgres psql -U vpm -d vpm -v ON_ERROR_STOP=1 -Atc "$ROLES" >"$ROLE_DIR/moi" &&
  if awk -F'|' "$ROLE_OK" "$ROLE_DIR/cu" && awk -F'|' "$ROLE_OK" "$ROLE_DIR/moi"; then
    diff "$ROLE_DIR/cu" "$ROLE_DIR/moi" &&
      echo 'Quyền các vai trò giống nhau.'
  else
    echo 'Không so được: đọc chưa trọn, chạy lại.' >&2
    false
  fi
```

**Bước 3. Có phải khóa hết không?** Chỉ được bỏ bước 4 khi thấy đủ ba điều: `db-restore.sh` có in `Đã so xong tài khoản với CSDL cũ.`; mọi lần chạy script đó trước lần này đều thoát mã 1; bước 2 in `Quyền các vai trò giống nhau.` Thiếu một điều thì làm bước 4, trừ khi đã tự kiểm được trạng thái khóa, mật khẩu, vai trò, phạm vi của mọi tài khoản bằng cách khác.

**Bước 4. Khóa mọi người trừ quản trị phục hồi.** `RESCUE` và `RESCUE_ID` là tên và `id` **đúng như lệnh ở bước 1 in ra**. Thấy `COMMIT` là xong. Thấy `ERROR` là chưa khóa ai: sửa hai giá trị đó rồi chạy lại, **không mở `web`**:

```bash
RESCUE=''
RESCUE_ID=''
docker compose exec -T postgres psql -U vpm -d vpm -v ON_ERROR_STOP=1 \
  -v rescue="${RESCUE_ID:?}" -v rescue_name="${RESCUE:?}" <<'SQL'
begin;
select set_config('vpm.rescue', :'rescue', true), set_config('vpm.rescue_name', :'rescue_name', true);
do $$
declare
  rescue integer := current_setting('vpm.rescue')::integer;
begin
  if not exists (
    select from "user" u join user_role x on x.user_id = u.id join role r on r.id = x.role_id
    where u.id = rescue
      and u.username = current_setting('vpm.rescue_name')
      and r.code = 'ADMIN'
      and not u.locked
      and (u.locked_until is null or u.locked_until <= now())
  ) then
    raise exception 'id % không phải quản trị đang mở có tên đó, chưa khóa ai', rescue;
  end if;
  with newly_locked as (
    update "user"
    set locked = true, version = version + 1, updated_at = now(), updated_by = null
    where id <> rescue and not locked
    returning id
  )
  insert into audit_log (entity, entity_id, field, old_value, new_value, user_id, at, source)
  select 'user', id::text, 'locked', 'false', 'true', null, now(), 'SYSTEM'
  from newly_locked;
  if (select array_agg(id) from "user" where not locked) is distinct from array[rescue] then
    raise exception 'còn người khác chưa bị khóa, đã hủy hết';
  end if;
end $$;
commit;
SQL
```

**Bước 5. Mở `web`, sửa rồi mới mở khóa.** Mở `web` theo mục đang làm dở, đăng nhập bằng quản trị phục hồi, rồi:

1. Sửa quyền các vai trò khác nhau ở bước 2.
2. Với **từng người** đang bị khóa: xem và chỉnh vai trò, phạm vi, cấp lại mật khẩu, rồi mới mở khóa. Không mở khóa hàng loạt.
3. Tài khoản script ghi "không có trong bản sao lưu" thì tạo lại.
4. Xong thì khóa tài khoản phục hồi nếu không dùng nữa.

## Mã thoát của hai script

Xem mã thoát bằng `echo $?` ngay sau khối lệnh.

| Script | Mã | Nghĩa | Làm gì |
|---|---|---|---|
| `db-backup.sh` | 0 | Xong, dòng cuối là đường dẫn tệp. Không thấy đường dẫn thì tệp mới nhất trong thư mục là bản vừa xong | – |
| `db-backup.sh` | 1 | Không có bản sao lưu mới dùng được, các bản cũ vẫn nguyên. Chỉ bỏ tệp đứng trong câu cảnh báo có chữ "đừng dùng"; tệp trong câu "không đặt được tên" là bản cũ còn tốt | Đọc câu lỗi, sửa rồi chạy lại |
| `db-restore.sh` | 0 | Đã phục hồi. Có dòng `Đã so xong tài khoản với CSDL cũ.` thì đã khóa các tài khoản khác với CSDL cũ. CSDL cũ còn trống thì không so, không khóa ai, không có dòng đó | Làm bước kế tiếp của mục đang làm |
| `db-restore.sh` | 1 | Chưa phục hồi, CSDL đang dùng vẫn nguyên và dùng được. Điều gì chưa xác nhận được (còn bị chặn kết nối, CSDL tạm còn sót) thì script nói ra kèm lệnh để chạy tay | Chạy các lệnh script in ra nếu có, đọc câu lỗi, sửa rồi chạy lại |
| `db-restore.sh` | 3 | Đã phục hồi nhưng **chưa chắc về tài khoản**: không so được, hoặc còn migration sẽ chạy thêm, có thể cấp lại quyền đã thu | Chạy `api` theo bước của mục đang làm (quay lại bản trước / phục hồi vì sự cố / dựng lại trên máy mới) **rồi** mới làm mục "Kiểm tài khoản trước khi mở `web`" |
| `db-restore.sh` | 4 | **Không rõ đã đổi CSDL hay chưa** | Không mở dịch vụ, không chạy lại. Làm như dưới đây |
| Cả hai | Khác | Bị giết hoặc máy tắt giữa chừng | `db-restore.sh`: làm như mã 4 (nếu xác nhận đã phục hồi xong thì chạy `api` theo bước của mục đang làm rồi mới kiểm tài khoản). `db-backup.sh`: chạy lại, không dùng tệp của lần đó |

**Phục hồi xong rồi mà chạy lại thì script so với CSDL vừa phục hồi**, nên mã 0 và dòng "Đã so xong" của lần sau không thay được phần kiểm tài khoản mà lần trước đòi.

**Khi thoát mã 4, hoặc bị giết giữa chừng.** Chỉ chép số OID từ dòng `CSDL tạm: …, OID … HET` **kết thúc bằng `HET`**; dòng thiếu `HET` thì coi như không thấy. Không thấy dòng đó thì không kết luận theo tên CSDL: giữ nguyên, không mở dịch vụ, hỏi người phụ trách. Còn thấy thì điền số OID đó vào khối dưới đây để khởi động lại `postgres` (dừng hẳn mọi lệnh chạy muộn) và kiểm tra:

```bash
OID=''
: "${OID:?}" &&
  docker compose stop postgres &&
  docker compose up -d --no-recreate --wait postgres &&
  docker compose exec postgres psql -U postgres \
    -Atc "select case when oid = $OID then 'DA_PHUC_HOI' else 'CHUA_PHUC_HOI' end from pg_database where datname = 'vpm'"
```

- **Ra đúng `DA_PHUC_HOI`:** đã phục hồi xong. Chạy `api` theo bước của mục đang làm (quay lại bản trước / phục hồi vì sự cố / dựng lại trên máy mới) **rồi** mới làm mục "Kiểm tài khoản trước khi mở `web`".
- **Ra đúng `CHUA_PHUC_HOI`:** chưa phục hồi. Xem giới hạn kết nối và chủ của các CSDL bằng lệnh dưới đây (mỗi dòng phải có cột cuối là `HET`; thiếu `HET` hoặc lệnh báo lỗi thì giữ nguyên, không mở dịch vụ, hỏi người phụ trách):

  ```bash
  docker compose exec postgres psql -U postgres \
    -c "select oid, datname, datconnlimit, pg_get_userbyid(datdba) as owner, 'HET' from pg_database where datname like 'vpm%' order by oid"
  ```

  - **Chủ (`owner`) khác `vpm`:** trả lại chủ bằng lệnh riêng:

    ```bash
    docker compose exec postgres psql -U postgres -c 'alter database vpm owner to vpm'
    ```

  - **Giới hạn (`datconnlimit`) khác `0`:** giữ nguyên. **Đang là `0`:** chỉ chép số từ dòng `Giới hạn kết nối của CSDL vpm: <số> HET` **kết thúc bằng `HET`**; không thấy dòng đó thì dùng `-1`, còn **thấy dòng mà thiếu `HET`** thì dừng, không đặt lại, hỏi người phụ trách. Đủ rõ thì đặt lại rồi phục hồi lại từ đầu:

    ```bash
    LIMIT=''
    docker compose exec postgres psql -U postgres -c "alter database vpm connection limit ${LIMIT:?}"
    ```

- **Ra chữ khác, thiếu chữ, không ra gì, hoặc lệnh báo lỗi:** giữ nguyên, không mở dịch vụ, hỏi người phụ trách.

API báo `too many connections for database "vpm"`, hoặc `db-backup.sh` hỏng mà tệp lỗi có câu đó, khi không có lần phục hồi nào đang chạy: CSDL còn bị chặn từ một lần phục hồi bị ngắt. Khởi động lại `postgres` và kiểm tra bằng khối `OID` ở trên nếu không rõ đã đổi CSDL chưa; khi chắc chắn chưa đổi thì xem `datconnlimit` và `owner`, trả chủ bằng lệnh riêng nếu khác `vpm`, giữ nguyên giới hạn nếu khác `0`, chỉ đặt lại giới hạn khi đang là `0` (chỉ chép số từ dòng kết thúc bằng `HET` mà script đã in; không thấy dòng đó thì `-1`, thấy dòng mà thiếu `HET` thì dừng, hỏi người phụ trách).

Chi tiết lỗi nằm ở tệp `loi-sao-luu.*` hoặc `loi-phuc-hoi.*` cạnh bản sao lưu. Tệp này **có thể chứa dữ liệu thật**: không gửi đi, xem xong thì xóa.

## Dựng lại trên máy mới

1. Chuẩn bị máy như mục "Cần có", lấy mã về, tạo tệp biến môi trường với **đúng `DATA_KEYS` cũ** và đúng bucket cũ. Bản cũ còn chạy ở máy khác thì không dùng chung bucket. Đặt ba biến như ở "Cài lần đầu", nhưng **chưa dựng ảnh và chưa chạy `api`**.

2. Chép tệp sao lưu vào một thư mục riêng quyền `700`, thư mục và tệp đều thuộc tài khoản đang dùng. **Phục hồi bằng script của bản mã mới nhất**; script tự chạy `postgres`:

   ```bash
   DUMP=''
   : "${DUMP:?}" &&
     docker compose stop web worker api &&
     git fetch &&
     git checkout origin/main &&
     bash deploy/db-restore.sh "$DUMP"
   ```

3. **Tìm phiên bản cần chạy.** Đó là phần cuối tên tệp sao lưu, `vpm-<ngày giờ>-<phiên bản>.dump`. Tên ghi `khong-ro` thì tìm bản mới nhất có đúng số migration như CSDL vừa phục hồi:

   ```bash
   COUNT=$(docker compose exec -T postgres psql -U vpm -d vpm -Atc 'select count(*) from drizzle.__drizzle_migrations') &&
     for COMMIT in $(git rev-list --first-parent origin/main); do
       JOURNAL=$(git show "$COMMIT:apps/api/src/migrations/meta/_journal.json") || break
       [ "$(grep -c '"idx"' <<<"$JOURNAL")" != "$COUNT" ] || { echo "RUN_COMMIT='$COMMIT'"; break; }
     done
   ```

   Không in ra `RUN_COMMIT` thì dùng `origin/main`: lệnh `migrate` của bản mới nhất chạy các migration còn thiếu.

4. **Dựng và chạy `api` đúng bản đó**, chưa mở `web`:

   ```bash
   RUN_COMMIT=''
   : "${RUN_COMMIT:?}" &&
     git checkout "$RUN_COMMIT" &&
     git show HEAD:./deploy/compose.yaml | cmp -s - deploy/compose.yaml &&
     VPM_VERSION=$(git rev-parse --short HEAD) &&
     export VPM_VERSION &&
     docker compose build &&
     { RUN_COMPOSE=$'\n'$(git show HEAD:./deploy/compose.yaml)$'\n' &&
       case $RUN_COMPOSE in
         *$'\n  migrate:\n'*) docker compose run --rm migrate ;;
         *$'\n  postgres:\n'*) [[ $RUN_COMPOSE = *$'\n  api:\n'* && $RUN_COMPOSE = *$'\n  worker:\n'* && $RUN_COMPOSE = *$'\n  web:\n'* ]] ;;
         *) false ;;
       esac; } &&
     docker compose up -d --no-build --wait api
   ```

5. **Làm mục "Kiểm tài khoản trước khi mở `web`"**, dù mã thoát là 0. CSDL trên máy mới còn trống nên script không so và không khóa ai: người bị khóa hay bớt quyền sau lúc sao lưu sẽ có lại quyền.

6. Mở `web` và chạy `worker` như bước 5, 6 của mục "Phục hồi vì sự cố".

## Máy đã cài trước khi có `vpm_app`

Chỉ dành cho máy có CSDL tạo từ trước khi `compose.yaml` có dịch vụ `migrate`. CSDL tạo sau đó đã có vai trò này. CSDL đang dùng phải đi đủ năm bước: lệnh `migrate` ở bước 5 là chỗ kiểm và cấp quyền trước khi `api`, `worker` chuyển sang `vpm_app`.

**Bước 1.** Thêm `APP_DB_PASSWORD`, `APP_DATABASE_URL` vào tệp biến môi trường như bảng "Biến môi trường". Mật khẩu mới, khác hai mật khẩu cũ.

**Bước 2.** Làm bước 1 và bước 2 của mục "Nâng cấp" nếu chưa làm: bước 2 ở đó in ra tên mục này là đúng. Rồi làm **khối đầu của bước 3B**: dựng ảnh, dừng dịch vụ, sao lưu. Phải có đường dẫn bản sao lưu mới đi tiếp.

**Bước 3.** Dựng lại container `postgres` để nó nhận biến mới. Dữ liệu nằm ở volume nên không mất:

```bash
docker compose up -d --no-build --wait postgres
```

**Bước 4.** Tạo vai trò. Thấy `CREATE ROLE` là vừa tạo xong. Thấy `role "vpm_app" already exists` là đã có từ trước, vai trò đó giữ nguyên, kể cả mật khẩu:

```bash
docker compose exec -T postgres psql -U postgres -d postgres --no-psqlrc -v ON_ERROR_STOP=1 <<'SQL'
\getenv app_db_password APP_DB_PASSWORD
set log_min_error_statement = panic;
create role vpm_app login nosuperuser nocreatedb nocreaterole noreplication password :'app_db_password';
SQL
```

Dù thấy câu nào trong hai câu đó cũng phải kiểm: `vpm_app` đăng nhập được bằng đúng `APP_DB_PASSWORD`.

```bash
docker compose exec -T postgres sh -c \
  'PGPASSWORD=$APP_DB_PASSWORD psql -h postgres -U vpm_app -d vpm -w --no-psqlrc -v ON_ERROR_STOP=1 -Atc "select current_user"'
```

In ra đúng `vpm_app` là đạt. Báo lỗi hoặc in ra chữ khác thì **dừng, chưa làm bước 5**, hỏi người phụ trách: vai trò có sẵn đang dùng mật khẩu khác hoặc bị cấm đăng nhập. Không tự đổi mật khẩu của vai trò đó khi chưa biết ai tạo ra nó. Đừng thay `-h postgres` bằng `localhost`: ảnh `postgres` cho kết nối nội bộ vào mà không hỏi mật khẩu.

**Bước 5.** Làm nốt bước 3B của mục "Nâng cấp", từ khối có lệnh `migrate`.

## Mã lỗi của lệnh `migrate`

`docker compose run --rm migrate` chạy lần lượt `ROLE`, `MIGRATE`, `BOSS_MIGRATE`, `BOSS_DOCTOR`, `GRANTS`, `VERIFY`. Hỏng ở đâu thì dừng ở đó, thoát mã 1 và in một dòng `<BƯỚC> <MÃ>`. Từ sau bước `ROLE` tới khi in `Database ready`, `vpm_app` không đọc, ghi được gì nên `api`, `worker` không khởi động được. Sửa xong nguyên nhân thì chạy lại cả lệnh. Không sửa được, hoặc mã không có trong bảng, thì chưa mở dịch vụ, hỏi người phụ trách.

| Dòng in ra | Nghĩa | Làm gì |
|---|---|---|
| `ROLE 28P01`, `ROLE UNKNOWN` | Sai mật khẩu ở `DATABASE_URL`, hoặc không nối được `postgres`. Chưa đổi gì | Sửa `DATABASE_URL`, xem `docker compose logs postgres`, rồi chạy lại |
| `ROLE APP_ROLE_MISSING` | `postgres` chưa có vai trò `vpm_app`. Chưa đổi gì | Mục "Máy đã cài trước khi có `vpm_app`" |
| `ROLE BUSY` | Một lệnh `migrate` khác đang chạy trên CSDL này. Chưa đổi gì | Chờ lệnh kia xong rồi chạy lại |
| `ROLE APP_ROLE_UNSAFE`, `GRANTS APP_ROLE_UNSAFE` | `vpm_app` làm được nhiều hơn danh sách đã duyệt, kể cả qua view, rule, kế thừa, khóa ngoại kéo theo, trigger hay hàm `SECURITY DEFINER` của chủ. Ở `ROLE` thì chưa đổi gì | Dùng tài khoản `postgres` bỏ quyền dư (thường là của `PUBLIC`) hoặc đối tượng gây ra, rồi chạy lại |
| `<BƯỚC> LOCK_LOST` | Lệnh không còn giữ khóa của nó: mất kết nối giữa chừng, hoặc một migration tự nhả khóa. Lệnh dừng hẳn, không nối lại | Kiểm `postgres`, chạy lại. Lặp lại ở `MIGRATE` dù kết nối ổn thì tìm `pg_advisory_unlock` trong migration mới |
| `MIGRATE 0A000`, `MIGRATE 2D000` | Thường do một migration có lệnh mở hoặc kết thúc giao dịch, hoặc có `SELECT … INTO`. Chưa lưu migration nào | Người viết mã bỏ lệnh giao dịch, đổi `SELECT … INTO` thành `CREATE TABLE … AS`, rồi chạy lại |
| `BOSS_MIGRATE QUEUE_UNSAFE` | Thiếu bảng `pgboss.queue`, hoặc bảng này không khớp phân vùng thật của `pgboss.job`, hoặc tên bảng không phải tên do `pg-boss` đặt. Chưa nâng `pg-boss` | Xem dòng sai bằng tài khoản `postgres`, tìm nguyên nhân (có thể bị ghi từ ngoài), sửa `partition`, `table_name` hoặc bỏ bảng lạ, rồi chạy lại |
| `BOSS_DOCTOR BUILDING` | `pgboss.bam` còn việc dựng chỉ mục chưa xong | Xem dưới đây |
| `BOSS_DOCTOR DRIFT` | Bảng của `pg-boss` thiếu hoặc lệch so với bản chuẩn | Xem chi tiết như dưới đây. Đang nâng cấp thì phục hồi bản sao lưu ở bước 3B (mục "Cấu trúc CSDL đã đổi") rồi nâng cấp lại. CSDL mới cài, chưa có dữ liệu, thì báo người phụ trách |

**Khi gặp `BUILDING`**, xem cột `status` của việc còn chờ:

```bash
docker compose exec postgres psql -U postgres -d vpm -x -c "select * from pgboss.bam where status <> 'completed'"
```

Lệnh `migrate` dựng chỉ mục ngay tại chỗ, không để lại việc chờ trong bảng này. Dòng chờ là do **bản trước** để lại: các bản chưa có dịch vụ `migrate` tự đổi cấu trúc CSDL (`MIGRATE_ON_START=true`) rồi để `worker` của bản đó dựng chỉ mục dần. Vì vậy phải để chính bản trước làm nốt:

1. Chưa mở dịch vụ nào của bản mới. Quay lại bản trước theo mục "Cấu trúc CSDL đã đổi", tới hết bước chạy `worker`.
2. Bản trước chạy bình thường và tự làm nốt. Thỉnh thoảng chạy lại lệnh `select` ở trên.
3. Không còn dòng nào thì nâng cấp lại từ đầu.

**Dừng, giữ lại nội dung các dòng và báo người phụ trách** khi gặp một trong các trường hợp:

- Có dòng `failed` hoặc `rejected`. `rejected` là câu lệnh không phải của `pg-boss`, có thể bảng bị ghi từ ngoài.
- Bản trước đã chạy 30 phút mà số dòng chờ không giảm.
- Máy mới cài, không có bản trước; hoặc bản trước đã có dịch vụ `migrate`, vì bản đó không để lại dòng chờ và cũng không làm nốt được.

Không chạy tay câu lệnh trong bảng, vì `vpm_app` ghi được bảng này. Không tự xóa dòng.

**Khi gặp `DRIFT`**, lệnh `doctor` của `pg-boss` thấy lệch ở **bất kỳ** đâu: cột, ràng buộc, chỉ mục, hàm hay đối tượng khác. Xem chi tiết bằng lệnh dưới đây, gửi kết quả cho người phụ trách, không tự sửa theo:

```bash
docker compose run --rm migrate \
  sh -c 'PGBOSS_DATABASE_URL=$DATABASE_URL node apps/api/node_modules/pg-boss/dist/cli.js doctor'
```

## Những điều không nên làm

- Điền tài khoản `vpm` hay `postgres` vào `APP_DATABASE_URL`: ai chiếm được API là xóa được nhật ký thao tác và cả bảng.
- Đổi `MIGRATE_ON_START` trong `compose.yaml` thành `true`: `vpm_app` không có quyền đổi cấu trúc nên `api` không khởi động được.
- `docker compose down -v`: xóa luôn CSDL và chứng chỉ HTTPS. Dừng hệ thống thì dùng `docker compose down`.
- Thêm `init: true` cho `worker`: tiến trình nền phải là tiến trình số 1 thì lúc dừng mới thoát mã 0.
- Mở `script-src` trong `Caddyfile` để chữa lỗi CSP. Tìm nguồn cần thêm và ghi rõ nguồn đó.

## Kiểm gói triển khai

`smoke.sh` và `smoke-ui.mjs` chạy ở job `docker` của CI, với biến giả và project riêng `vpm-smoke`. Không chạy trên máy chủ thật: script tạo tài khoản quản trị, dừng và dựng lại mọi dịch vụ.
