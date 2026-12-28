# Cài VPM Service bằng Docker

Bốn dịch vụ trong `compose.yaml`: `postgres`, `api`, `worker` (tiến trình nền), `web` (Caddy: HTTPS, trang web, chuyển `/api/v1` tới `api`). Chỉ `web` mở cổng ra ngoài (80, 443).

Chưa có ở đây: chọn máy chủ, tên miền, kho tệp S3, sao lưu tự động, Uptime Kuma (GĐ2 đợt 2.3, Task 09).

## Cần có

- Docker Engine 25 trở lên, kèm Docker Compose v2.
- Tên miền đã trỏ về máy chủ, cổng 80 và 443 mở ra ngoài để Caddy tự xin chứng chỉ HTTPS.
- Kho tệp S3:
  - Địa chỉ `https:` (API từ chối `http:`).
  - Bucket **không bật lưu phiên bản**: hệ thống từ chối xóa thư quá hạn ở bucket có phiên bản, vì bản cũ vẫn còn trong kho.
  - Khóa truy cập có quyền đọc, ghi và **xóa** tệp.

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

Mọi lệnh trong tài liệu này chạy ở gốc kho mã. Mỗi phiên làm việc đặt ba biến này trước:

```bash
export COMPOSE_FILE=deploy/compose.yaml COMPOSE_ENV_FILES=/etc/vpm/vpm.env
export VPM_VERSION=$(git rev-parse --short HEAD)
```

```bash
docker compose build
docker compose up -d --wait
```

`api` tự chạy migration khi khởi động; `worker` và `web` chờ `api` khỏe rồi mới chạy. Phải `build` trước: `worker` dùng lại ảnh dựng cho `api` và không tìm ảnh trên mạng.

Tạo tài khoản quản trị. Lệnh in mật khẩu tạm một lần, đăng nhập xong phải đổi:

```bash
docker compose exec api node apps/api/dist/cli/create-admin.js --username <tên đăng nhập> --full-name "<họ tên>"
```

Lệnh trong container gọi thẳng bằng `node`, không qua `pnpm`: container chỉ cho đọc nên Corepack không ghi được vào thư mục người dùng.

Xong thì làm mục "Kiểm sau khi chạy".

## Kiểm sau khi chạy

`up --wait` chưa đợi Caddy và `worker` khởi động xong, nên kiểm thêm:

```bash
docker compose ps
curl --fail --retry 10 --retry-delay 3 --retry-all-errors https://<tên miền>/api/v1/health
docker compose logs --since 5m worker | grep 'VPM worker started'
```

Đạt khi: bốn dịch vụ đều `running`; `curl` trả `{"status":"ok","db":"ok"}`; dòng `VPM worker started` hiện ra. Chưa thấy dòng đó thì chờ một phút rồi chạy lại lệnh cuối.

## Nâng cấp

1. **Ghi lại bản đang chạy**, để còn quay lại được:

   ```bash
   git rev-parse HEAD
   docker compose images api
   ```

   Lệnh đầu cho mã commit, cột `TAG` của lệnh sau là `VPM_VERSION` đang chạy. Kiểm `echo $VPM_VERSION` ra đúng giá trị này.

2. **Dừng dịch vụ rồi sao lưu.** Phải dừng trước, vì dữ liệu ghi sau lúc sao lưu sẽ mất nếu phải phục hồi:

   ```bash
   docker compose stop web api worker && bash deploy/db-backup.sh /var/backups/vpm
   ```

   Script tạo thư mục quyền `700`, tệp quyền `600`, tên có ngày giờ và phiên bản, và đọc lại trọn tệp trước khi báo xong. Đạt thì dòng cuối là đường dẫn tệp sao lưu; ghi lại đường dẫn đó.

   **Lệnh báo lỗi thì không nâng cấp.** Chạy lại bản cũ bằng `docker compose up -d --no-build --wait` rồi tìm nguyên nhân.

3. **Chép một bản đã mã hóa ra nơi khác máy chủ.** Tệp này chứa dữ liệu thật. Công cụ mã hóa và nơi cất chọn ở Task 09.

4. **Lấy mã mới rồi chạy:**

   ```bash
   git fetch && git checkout <mã commit bản mới>
   export VPM_VERSION=$(git rev-parse --short HEAD)
   docker compose build
   docker compose up -d --wait
   ```

5. Làm mục "Kiểm sau khi chạy". Không đạt thì quay lại bản trước.

## Quay lại bản trước

Hệ thống không có migration lùi, nên trước hết xem bản mới có đổi cấu trúc CSDL không:

```bash
git diff --stat <mã commit bản cũ> <mã commit bản mới> -- apps/api/src/migrations pnpm-lock.yaml
```

- Không in gì: cấu trúc không đổi, làm theo cách A.
- Có tệp trong `migrations`: làm theo cách B.
- Chỉ có `pnpm-lock.yaml`: xem `pg-boss` có lên bản mới không (`git diff <cũ> <mới> -- apps/api/package.json pnpm-lock.yaml | grep pg-boss`), vì gói này tự đổi bảng hàng đợi. Có thì cách B, không thì cách A.

### Cách A: CSDL không đổi cấu trúc

Không mất dữ liệu. Ảnh cũ vẫn còn trên máy nên không phải dựng lại:

```bash
git checkout <mã commit bản cũ>
export VPM_VERSION=<VPM_VERSION của bản cũ>
docker compose up -d --no-build --wait
```

### Cách B: phải phục hồi CSDL

**Mất mọi thứ ghi vào CSDL sau lúc sao lưu**: thư nhận được, sửa đổi của người dùng, nhật ký. Tệp trong kho S3 không quay lại theo: thư gốc lưu sau đó vẫn nằm trong kho mà CSDL không biết, thư đã xóa thì không lấy lại được. Việc nền đang chờ lúc sao lưu có thể chạy lại.

Làm đúng thứ tự, phục hồi xong mới đổi mã:

```bash
docker compose stop web api worker && bash deploy/db-restore.sh /var/backups/vpm/<tệp sao lưu>.dump
```

Script chỉ chạy `postgres`, phục hồi vào một CSDL mới, xong trọn vẹn mới đổi tên thay cho CSDL cũ. Báo lỗi thì CSDL đang dùng vẫn nguyên. Đạt thì chạy bản cũ:

```bash
git checkout <mã commit bản cũ>
export VPM_VERSION=<VPM_VERSION của bản cũ>
docker compose up -d --no-build --wait
```

CSDL trước khi phục hồi được giữ lại với tên `vpm_truoc_<ngày giờ>` và chiếm thêm chỗ trên đĩa. Khi chắc chắn không cần nữa thì xóa bằng lệnh mà script in ra.

Cả hai cách đều kết thúc bằng mục "Kiểm sau khi chạy".

## Những điều không nên làm

- `docker compose down -v`: xóa luôn CSDL và chứng chỉ HTTPS. Dừng hệ thống thì dùng `docker compose down`.
- Thêm `init: true` cho `worker`: tiến trình nền phải là tiến trình số 1 thì lúc dừng mới thoát mã 0.
- Mở `script-src` trong `Caddyfile` để chữa lỗi CSP. Tìm nguồn cần thêm và ghi rõ nguồn đó.
- Đổi quyền thư mục hoặc tệp sao lưu để người khác đọc được.

## Kiểm gói triển khai

`smoke.sh` và `smoke-ui.mjs` chạy ở job `docker` của CI, với biến giả và project riêng `vpm-smoke`. Không chạy trên máy chủ thật: script tạo tài khoản quản trị, dừng và dựng lại mọi dịch vụ.
