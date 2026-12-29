# Cài VPM Service bằng Docker

Bốn dịch vụ trong `compose.yaml`: `postgres`, `api`, `worker` (tiến trình nền), `web` (Caddy: HTTPS, trang web, chuyển `/api/v1` tới `api`). Chỉ `web` mở cổng ra ngoài (80, 443).

Chưa có ở đây: chọn máy chủ, tên miền, kho tệp S3, sao lưu và phục hồi CSDL, Uptime Kuma (GĐ2 đợt 2.3, Task 09).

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

Chưa có quy trình sao lưu, phục hồi CSDL (Task 09). **Khi máy chủ đã có dữ liệu thật thì chưa được nâng cấp lên bản có đổi cấu trúc CSDL** cho tới khi xong Task 09.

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
     git diff --quiet "$OLD" "$NEW" -- ':(top)apps/api/src/migrations' &&
     OLD_LOCK=$(git show "$OLD":pnpm-lock.yaml) &&
     NEW_LOCK=$(git show "$NEW":pnpm-lock.yaml) &&
     OLD_BOSS=$(grep '^  pg-boss@[^(]*:$' <<<"$OLD_LOCK" | sort -u) &&
     NEW_BOSS=$(grep '^  pg-boss@[^(]*:$' <<<"$NEW_LOCK" | sort -u) &&
     [ -n "$OLD_BOSS" ] && [ "$OLD_BOSS" = "$NEW_BOSS" ] &&
     [ "$(wc -l <<<"$NEW_BOSS")" -eq 1 ]; then
     echo 'Cấu trúc CSDL không đổi: đi tiếp.'
   else
     echo 'Cấu trúc CSDL đã đổi hoặc không kiểm được: DỪNG, không nâng cấp.'
   fi
   ```

   Khối này so thư mục migration và phiên bản `pg-boss`, vì gói này tự đổi bảng hàng đợi. Có hơn một phiên bản `pg-boss` cũng coi là không kiểm được. Chỉ làm bước 3 khi thấy câu "đi tiếp".

3. **Chạy bản mới**, với đúng `NEW` vừa kiểm:

   ```bash
   git checkout "${NEW:?}" &&
     VPM_VERSION=$(git rev-parse --short HEAD) &&
     export VPM_VERSION &&
     docker compose build &&
     docker compose up -d --wait
   ```

4. Làm mục "Kiểm sau khi chạy". Không đạt, hoặc bước 3 dừng giữa chừng mà không sửa được, thì quay lại bản trước.

## Quay lại bản trước

Chỉ làm được khi hai bản **không khác cấu trúc CSDL**, tức là bước 2 lúc nâng cấp đã in "đi tiếp". Cấu trúc đã đổi thì **không chạy bản cũ**: hệ thống không có migration lùi, phải chờ quy trình ở Task 09.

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

## Những điều không nên làm

- `docker compose down -v`: xóa luôn CSDL và chứng chỉ HTTPS. Dừng hệ thống thì dùng `docker compose down`.
- Thêm `init: true` cho `worker`: tiến trình nền phải là tiến trình số 1 thì lúc dừng mới thoát mã 0.
- Mở `script-src` trong `Caddyfile` để chữa lỗi CSP. Tìm nguồn cần thêm và ghi rõ nguồn đó.

## Kiểm gói triển khai

`smoke.sh` và `smoke-ui.mjs` chạy ở job `docker` của CI, với biến giả và project riêng `vpm-smoke`. Không chạy trên máy chủ thật: script tạo tài khoản quản trị, dừng và dựng lại mọi dịch vụ.
