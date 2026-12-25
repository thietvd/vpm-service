# Task 06 – Gói triển khai

**Đọc trước:** [phần chung](README.md) K9, "Phần còn chờ"; [kien-truc.md](../../../thiet-ke/kien-truc.md) mục 1; đặc tả 11.1, 11.2, 11.5; `apps/api/src/config/env.ts`, `apps/api/src/main.ts`; `apps/web/public/_headers`; `.github/workflows/ci.yml`.

## Phạm vi

| Tệp | Việc |
|---|---|
| `Dockerfile`, `.dockerignore` (mới, gốc kho) | Hai đích: `server`, `web` |
| `deploy/compose.yaml`, `deploy/Caddyfile` (mới) | Chạy cùng nhau |
| `deploy/README.md` (mới) | Cách cài, nâng cấp, quay lại bản trước, danh sách biến môi trường |
| `deploy/smoke.sh` (mới) | Kiểm sau khi dựng |
| `.github/workflows/ci.yml` | Job `docker` |

Không làm: chọn máy chủ, tên miền thật, kho S3, sao lưu, Uptime Kuma (Task 09); tự đẩy ảnh lên kho ảnh; đổi mã ứng dụng. Thấy phải đổi mã thì dừng và hỏi.

## Hợp đồng riêng

**`Dockerfile`** (`node:24-bookworm-slim`, ghim theo digest; cùng bản Node với `.nvmrc`)

| Tầng | Việc |
|---|---|
| `build` | `corepack enable`; chép tệp `package.json`, khóa, `pnpm-workspace.yaml` trước rồi `pnpm install --frozen-lockfile`; chép mã; `pnpm -r build` (web bản thường, không phải `demo`) |
| `server` | Cài lại `pnpm install --frozen-lockfile --prod --filter '@vpm/api...'`; chép `dist` của `api`, `shared`, `email-parser`, `ticket-rules`, `sla-engine` (Task 03 mới dùng tới, chép sẵn để khỏi sửa lại tệp này; đối chiếu danh sách với `apps/api/package.json`), `apps/api/src/migrations`; người dùng `node`, không phải root; `CMD ["node", "apps/api/dist/main.js"]` |
| `web` | `caddy:2` ghim digest, bản build web, `Caddyfile` |

- Tiến trình nền dùng cùng ảnh, lệnh `node apps/api/dist/worker.js`.
- `.dockerignore`: `.git`, `node_modules`, `dist`, `.env*`, `reference`, `docs` (trừ một tệp, xem dưới), `*.eml`, `*.mbox`, kết quả kiểm thử. Không có tệp thư mẫu hay bí mật trong ảnh.
- `prebuild` của web chạy `gen-theme.ts`, đọc `docs/thiet-ke/giao-dien/DESIGN.md` và cấu hình `prettier`. `.dockerignore` mở đúng tệp đó, theo thứ tự: `docs/*`, `!docs/thiet-ke`, `docs/thiet-ke/*`, `!docs/thiet-ke/giao-dien`, `docs/thiet-ke/giao-dien/*`, `!docs/thiet-ke/giao-dien/DESIGN.md`; giữ `.prettierrc.json`. Chỉ tầng `build` có tệp này.

**`compose.yaml`**

| Dịch vụ | Cấu hình |
|---|---|
| `postgres` | `postgres:17` như CI, ghim digest; volume; `healthcheck` bằng `pg_isready`; không mở cổng ra ngoài |
| `api` | Chờ `postgres` khỏe; `healthcheck` gọi `/api/v1/health` bằng `node -e`; `TRUST_PROXY=1`; không mở cổng ra ngoài |
| `worker` | Chờ `api` khỏe (API đã migrate); `stop_grace_period: 45s`, dài hơn chốt chặn 40 giây của tiến trình nền (PR #209) |
| `web` | Cổng 80, 443; chờ `api` khỏe |

Mọi dịch vụ: `restart: unless-stopped`, `read_only: true` kèm `tmpfs: /tmp` khi chạy được, `cap_drop: [ALL]` (Caddy thêm lại `NET_BIND_SERVICE`; `postgres` thêm lại `CHOWN`, `DAC_OVERRIDE`, `FOWNER`, `SETGID`, `SETUID`, vì ảnh này khởi động bằng root rồi mới đổi người dùng), `no-new-privileges`, giới hạn log `10m` × 5. Biến môi trường đọc từ tệp ngoài kho; `compose.yaml` chỉ có tên biến. Thiếu biến bắt buộc thì `compose` báo lỗi (`${TÊN:?}`).

- Không dùng mạng `internal: true` cho `api`, `worker`: hai dịch vụ này phải gọi ra kho tệp và hộp thư.
- `web` có volume cho `/data` và `/config`: chứng chỉ HTTPS nằm ở `/data`, mất mỗi lần dựng lại thì dễ bị giới hạn số lần cấp.
- Lệnh trong container gọi thẳng bằng `node` (`node apps/api/dist/cli/create-admin.js`), không qua `pnpm`: Corepack ghi vào thư mục người dùng nên lỗi khi `read_only`. Ghi như vậy cả trong `deploy/README.md`.
- `postgres` chạy `read_only` thì cần thêm `tmpfs` cho `/var/run/postgresql`.

**`Caddyfile`:** `{$SITE_ADDRESS}`; `/api/v1/*` → `api:3000`; còn lại là tệp tĩnh, không có thì trả `index.html`. `index.html` không lưu cache; tệp có mã băm trong tên thì cache một năm. Nén. Giới hạn thân yêu cầu 12 MB (tệp nhập tối đa 10 MB cộng phần bọc). Header:

| Header | Giá trị |
|---|---|
| `Content-Security-Policy` | `default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self' data:; connect-src 'self'; object-src 'none'; base-uri 'self'; form-action 'self'; frame-ancestors 'none'` |
| `Strict-Transport-Security` | `max-age=31536000` khi chạy HTTPS |
| `X-Content-Type-Options`, `X-Frame-Options`, `Referrer-Policy`, `X-Robots-Tag` | `nosniff`, `DENY`, `same-origin`, `noindex, nofollow` (ba cái sau như `_headers`) |

`'unsafe-inline'` cho style vì Mantine ghi style vào trang. CSP làm hỏng màn nào thì ghi rõ nguồn cần thêm, không mở `script-src`.

**Job CI `docker`:** dựng hai ảnh, chạy `compose` với biến giả sinh trong job (S3 trỏ `https://s3.invalid`, không gọi tới lúc khởi động), `SITE_ADDRESS=:80`, `COOKIE_SECURE=false`, chạy `smoke.sh`, in `docker stats` một lần, luôn `down -v`. Không đẩy ảnh. Quét lỗ hổng ảnh chưa thêm; nêu đề xuất trong PR.

## Tiêu chí đạt

| ID | Ca (`smoke.sh`) | Khẳng định | Bỏ gì để đỏ |
|---|---|---|---|
| T06-01 | Dựng từ kho sạch | Hai ảnh dựng được; `docker history` và danh sách tệp không có `.env`, `*.eml`, `reference`, `.git` | Bỏ `.dockerignore` |
| T06-02 | `GET /api/v1/health` qua Caddy | 200, `db: ok` | – |
| T06-03 | `GET /`, `/thiet-bi/1`, một tệp có mã băm, một tệp không có | `index.html` không cache; `index.html`; cache một năm; tệp `.js` không có trả 404, không trả `index.html` | Bỏ quy tắc |
| T06-04 | Header của `/` | Đủ và đúng từng giá trị ở bảng. `Strict-Transport-Security` kiểm bằng lần chạy riêng với `SITE_ADDRESS=https://localhost` và chứng chỉ nội bộ của Caddy (`curl -k`); ở `:80` thì không có header này | Bỏ từng header |
| T06-05 | Tiến trình nền | Log "started"; hàng đợi có trong schema `pgboss` | – |
| T06-06 | `docker compose stop worker` | Thoát mã 0 trong 45 giây, không bị giết | Bỏ `enableShutdownHooks` |
| T06-07 | Khởi động lại toàn bộ | Dữ liệu còn; không chạy lại migration | Bỏ volume |
| T06-08 | Thiếu từng biến bắt buộc | `compose` hoặc API dừng, nêu đúng tên biến, không in giá trị | – |
| T06-09 | Người dùng trong container `api`, `worker` | Không phải root | Bỏ `USER` |
| T06-10 | Mở trang đăng nhập bằng Playwright sau Caddy, tạo quản trị bằng `node apps/api/dist/cli/create-admin.js`, đăng nhập, mở ba màn | Không có lỗi CSP trong bảng điều khiển | – |
| T06-11 | Cổng ra ngoài | Chỉ cổng của `web` | – |

## Bẫy

- API từ chối `http:` cho `S3_ENDPOINT` ở production (Task 03 đợt 2.1): kho tệp tự dựng phải có HTTPS.
- `@node-rs/argon2` có bản riêng cho từng hệ điều hành: cài trong ảnh, không chép `node_modules` từ máy ngoài.
- `pnpm install --prod` ở tầng `server` không được chạy lại `gen-theme` hay build web.
- Máy làm việc không có Docker: đẩy nhánh sớm để CI kiểm, đừng đoán.

## Bằng chứng trong PR

Log job `docker`; dung lượng hai ảnh; bộ nhớ từng container lúc rảnh; số kết nối CSDL; dòng đỏ của T06-01, 03, 04, 06, 07, 09.

**Kết quả nháp 26/12/2026** (Windows, không Docker): cài theo tầng `server` ra 111 MB, chép `dist` vào rồi chạy `node apps/api/dist/main.js` bằng PGlite, `GET /api/v1/health` trả 200.
