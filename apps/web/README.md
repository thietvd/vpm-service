# VPM Service Web (`@vpm/web`)

Ứng dụng web React + Mantine cho hệ thống quản lý dịch vụ bảo trì thiết bị ngân hàng VPM Service.

## Lệnh phát triển

```sh
# Chạy môi trường phát triển (gọi API thật ở /api/v1)
pnpm --filter @vpm/web dev

# Chạy bản mẫu có giả lập API (MSW)
pnpm --filter @vpm/web dev:demo

# Sinh lại token giao diện từ docs/thiet-ke/giao-dien/DESIGN.md
pnpm --filter @vpm/web gen-theme
```

## Lệnh build

```sh
# Build bản thật (không chứa mã giả lập hay mockServiceWorker.js)
pnpm --filter @vpm/web build

# Build bản mẫu có MSW
pnpm --filter @vpm/web build:demo

# Xem trước bản đã build
pnpm --filter @vpm/web preview
```

## Lệnh kiểm thử và kiểm tra

```sh
# Kiểm tra kiểu TypeScript
pnpm --filter @vpm/web typecheck

# Kiểm thử đơn vị và tích hợp (Vitest)
pnpm --filter @vpm/web test

# Kiểm tra bản build thường không chứa giả lập và bản build mẫu có MSW
pnpm --filter @vpm/web test:build

# Kiểm thử đầu cuối trên trình duyệt (Playwright, chạy bản build:demo)
pnpm --filter @vpm/web e2e

# Kiểm tra token và tương phản trong DESIGN.md
pnpm design:lint
```

## Đưa bản mẫu lên Cloudflare Pages

Bản mẫu đang chạy ở https://vpm-service.pages.dev (project Pages `vpm-service`, build từ nhánh `main`).

> **Để công khai cho team xem, không bật Access** (chủ dự án chốt W-Q1 ngày 15/12/2026).
> - Ai có link cũng mở được. Màn đăng nhập bản mẫu có sẵn nút tài khoản demo nên không chặn ai.
> - Chỉ dùng dữ liệu tự dựng, không có máy chủ hay CSDL thật.
> - Có `noindex` để không lên kết quả tìm kiếm.
>
> Không đưa dữ liệu thật vào bản mẫu.

### Cách 1 (đang dùng): build trên máy, đưa lên bằng wrangler

Chạy từ thư mục gốc kho, đứng ở nhánh `main` đã cập nhật:

```bash
pnpm --filter @vpm/web build:demo
npx wrangler@4 pages deploy apps/web/dist --project-name vpm-service --branch main
```

- Lần đầu cần `npx wrangler@4 login` bằng tài khoản Cloudflare của chủ dự án.
- Project `vpm-service` là project Pages kiểu tải lên trực tiếp (Direct Upload). Nó đã được tạo với `--force` để không bị chuyển sang Workers. Các lệnh sau **không** cần `--force`.

### Cách 2 (sau này): nối GitHub, push là tự build

Project kiểu tải lên trực tiếp **không đổi sang nối Git được**, nên phải tạo project mới:

1. **Chọn tên project:**
   - Muốn giữ link `vpm-service.pages.dev` thì xóa project `vpm-service` hiện tại trước. Link sẽ trống trong lúc build lần đầu.
   - Hoặc đặt tên khác; link đổi theo tên mới.
2. **Tạo project:** Cloudflare Dashboard → Workers & Pages → Create → Pages → kết nối kho Git của dự án.
3. **Cấu hình build:**
   - **Production branch:** `main`
   - **Root directory:** để trống (thư mục gốc của monorepo, để `pnpm` workspace nhận đủ các gói `@vpm/*`).
   - **Build command:** `pnpm --filter @vpm/web build:demo`
   - **Build output directory:** `apps/web/dist`
   - **Node version:** Node.js LTS (như cấu hình CI của kho).

### Muốn chặn người ngoài (tùy chọn)

- **Cloudflare Access (Zero Trust):** tạo ứng dụng Self-hosted cho `vpm-service.pages.dev` và `*.vpm-service.pages.dev`, chỉ cho phép danh sách email. Cần chọn gói Zero Trust (gói Free có thể đòi khai thẻ). Nút "Access policy" trong cài đặt project Pages chỉ chặn các bản xem trước, không chặn link chính.
- **Mật khẩu chung:** thêm Pages Function kiểm tra Basic Auth, mật khẩu đặt trong biến bí mật của project (không ghi vào code).

### Kiểm tra sau mỗi lần đưa lên

- Phản hồi HTTP có các header từ `apps/web/public/_headers`: `X-Robots-Tag: noindex, nofollow`, `X-Frame-Options: DENY`, `Referrer-Policy: same-origin`.
- `index.html` có thẻ `<meta name="robots" content="noindex, nofollow">`.
- Mở trực tiếp hoặc tải lại một đường dẫn con (ví dụ `/cho-duyet`) phải trả `200`, nhờ `apps/web/public/_redirects` (`/* /index.html 200`).
- Bản mẫu chạy độc lập từ `dist/` tĩnh, có `mockServiceWorker.js` và thư mục `mau/`. Đăng nhập thử một tài khoản demo.
