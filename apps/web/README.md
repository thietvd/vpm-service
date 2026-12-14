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

> Chỉ chuẩn bị cấu hình và hướng dẫn; không tự triển khai từ máy phát triển và không chạy `wrangler`. Danh sách email được phép mở bản mẫu chờ chủ dự án chốt (**W-Q1**).

1. **Tạo project Pages:** vào Cloudflare Dashboard → Workers & Pages → Create → Pages → kết nối kho Git của dự án (tạo project riêng cho bản mẫu, tách biệt bản chính thức).
2. **Cấu hình build:**
   - **Root directory:** để trống (thư mục gốc của monorepo để `pnpm` workspace nhận đủ các gói `@vpm/*`).
   - **Build command:** `pnpm --filter @vpm/web build:demo`
   - **Build output directory:** `apps/web/dist`
   - **Node version:** Node.js LTS (như cấu hình CI của kho).
3. **Bật Cloudflare Access (Zero Trust):**
   - Tạo ứng dụng Access (Self-hosted) cho domain của project Pages bản mẫu.
   - Chỉ cho phép danh sách email được chủ dự án chốt (câu hỏi **W-Q1** trong `docs/plans/gd1/1-3-khung-web-ban-mau.md`).
   - Không mở công khai đường dẫn bản mẫu khi chưa bật Access.
4. **Kiểm tra `noindex` và SPA routing sau khi triển khai:**
   - Kiểm tra phản hồi HTTP có các header từ `apps/web/public/_headers`: `X-Robots-Tag: noindex, nofollow`, `X-Frame-Options: DENY`, `Referrer-Policy: same-origin`.
   - Kiểm tra `index.html` có thẻ `<meta name="robots" content="noindex, nofollow">`.
   - Mở trực tiếp hoặc tải lại một đường dẫn con (ví dụ `/cho-duyet`) và xác nhận trả `200` qua `apps/web/public/_redirects` (`/* /index.html 200`).
   - Xác nhận bản mẫu chạy độc lập từ `dist/` tĩnh có `mockServiceWorker.js` và thư mục `mau/`.
