# Cài VPM Service bằng Docker

Bốn dịch vụ trong `compose.yaml`: `postgres`, `api`, `worker` (tiến trình nền), `web` (Caddy: HTTPS, trang web, chuyển `/api/v1` tới `api`). Chỉ `web` mở cổng ra ngoài (80, 443).

Chưa có ở đây: chọn máy chủ, tên miền, kho tệp S3, sao lưu tự động, Uptime Kuma (GĐ2 đợt 2.3, Task 09).

## Cần có

- Docker Engine 25 trở lên, kèm Docker Compose v2.
- Tên miền đã trỏ về máy chủ, cổng 80 và 443 mở ra ngoài để Caddy tự xin chứng chỉ HTTPS.
- Kho tệp S3 có địa chỉ `https:` (API từ chối `http:`).

## Biến môi trường

Để trong một tệp **ngoài kho mã**, ví dụ `/etc/vpm/vpm.env`, quyền `600`. Mỗi dòng một `TÊN=giá trị`. Giá trị có ký tự `$` thì bọc trong nháy đơn.

| Biến | Bắt buộc | Ghi chú |
|---|---|---|
| `SITE_ADDRESS` | Có | Tên miền, ví dụ `vpm.example.com`: Caddy tự bật HTTPS. `:80` là chạy HTTP, chỉ để thử |
| `APP_ORIGIN` | Có | Địa chỉ người dùng gõ trên trình duyệt, ví dụ `https://vpm.example.com`. Không có dấu `/` ở cuối. Sai thì không đăng nhập được |
| `POSTGRES_PASSWORD` | Có | Chỉ dùng chữ và số (`openssl rand -hex 24`) để ghép được vào `DATABASE_URL`. Chỉ có tác dụng ở lần tạo CSDL đầu tiên |
| `DATABASE_URL` | Có | `postgres://vpm:<POSTGRES_PASSWORD>@postgres:5432/vpm` |
| `DATA_KEYS` | Có | Khóa mã hóa dữ liệu: `1:<khóa>`, khóa tạo bằng `openssl rand -base64 32`. **Mất khóa là mất dữ liệu đã mã hóa**, nên cất một bản ở nơi khác. Nhiều khóa thì cách nhau bằng dấu phẩy |
| `DATA_KEY_CURRENT` | Có | Số của khóa đang dùng để mã hóa, ví dụ `1` |
| `S3_ENDPOINT`, `S3_BUCKET`, `S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY` | Có | Kho lưu thư gốc |
| `S3_REGION`, `S3_FORCE_PATH_STYLE` | Không | Mặc định `us-east-1`, `true` |
| `EMAIL_SYSTEM_SENDERS` | Không | Các địa chỉ gửi của chính hệ thống, cách nhau bằng dấu phẩy |
| `LOGIN_RATE_LIMIT_PER_MIN` | Không | Mặc định `10` |
| `COOKIE_SECURE` | Không | Mặc định `true`. Chỉ đặt `false` khi thử bằng HTTP |

Thiếu biến bắt buộc thì lệnh dừng và nêu tên biến. Đừng dán kết quả của `docker compose config` vào đâu: lệnh đó in cả giá trị bí mật.

## Cài lần đầu

Chạy ở gốc kho mã. Giữ hai biến này trong phiên làm việc:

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

## Xem tình trạng

```bash
docker compose ps
docker compose logs --tail 100 api worker
curl https://<tên miền>/api/v1/health
```

## Nâng cấp

1. Sao lưu CSDL. Tệp này chứa dữ liệu thật, cất như dữ liệu mật:

   ```bash
   docker compose exec -T postgres pg_dump -U vpm -Fc vpm > /var/backups/vpm-$(date +%F).dump
   ```

2. Lấy mã mới, đặt lại `VPM_VERSION` như ở phần cài, rồi:

   ```bash
   docker compose build
   docker compose up -d --wait
   ```

`worker` có tối đa 45 giây để làm xong việc dở trước khi dừng.

## Quay lại bản trước

Ảnh cũ vẫn còn trên máy theo `VPM_VERSION`. Về đúng mã của bản đó rồi chạy, không cần dựng lại:

```bash
git checkout <mã commit bản trước>
export VPM_VERSION=<mã ngắn của bản trước>
docker compose up -d --no-build --wait
```

Hệ thống không có migration lùi. Bản mới có migration mà bản cũ không chạy được với CSDL đã đổi thì phải phục hồi bản sao lưu ở bước nâng cấp; dữ liệu nhập sau lúc sao lưu sẽ mất.

## Những điều không nên làm

- `docker compose down -v`: xóa luôn CSDL và chứng chỉ HTTPS. Dừng hệ thống thì dùng `docker compose down`.
- Thêm `init: true` cho `worker`: tiến trình nền phải là tiến trình số 1 thì lúc dừng mới thoát mã 0.
- Mở `script-src` trong `Caddyfile` để chữa lỗi CSP. Tìm nguồn cần thêm và ghi rõ nguồn đó.

## Kiểm gói triển khai

`smoke.sh` và `smoke-ui.mjs` chạy ở job `docker` của CI, với biến giả và project riêng `vpm-smoke`. Không chạy trên máy chủ thật: script chiếm cổng 80, 443, tạo tài khoản quản trị và dựng lại mọi dịch vụ.
