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
