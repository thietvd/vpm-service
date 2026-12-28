# Hai ảnh: `server` (API và tiến trình nền, khác lệnh khởi động) và `web` (Caddy kèm bản build web).
# Cách dùng ở deploy/README.md. Đổi bản Node thì đổi cùng lúc với .nvmrc.

FROM node:24-bookworm-slim@sha256:57701ab7c5e907b8a28c043c4ae5dad66156fc2016bc05602f07d688cf2c0202 AS pnpm
ENV CI=true COREPACK_ENABLE_DOWNLOAD_PROMPT=0
WORKDIR /app
RUN corepack enable
# Chỉ tệp khai báo gói: sửa mã thì không phải cài lại thư viện. Thêm gói mới thì thêm một dòng.
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY apps/api/package.json apps/api/
COPY apps/web/package.json apps/web/
COPY packages/api-client/package.json packages/api-client/
COPY packages/email-parser/package.json packages/email-parser/
COPY packages/shared/package.json packages/shared/
COPY packages/sla-engine/package.json packages/sla-engine/
COPY packages/ticket-rules/package.json packages/ticket-rules/

FROM pnpm AS build
RUN pnpm install --frozen-lockfile
COPY . .
RUN pnpm -r build

# Thư viện chạy thật của máy chủ. @node-rs/argon2 có bản riêng cho từng hệ điều hành nên phải cài ở đây.
FROM pnpm AS server-deps
RUN pnpm install --frozen-lockfile --prod --filter '@vpm/api...' \
  && rm -r apps/web packages/api-client pnpm-lock.yaml

FROM node:24-bookworm-slim@sha256:57701ab7c5e907b8a28c043c4ae5dad66156fc2016bc05602f07d688cf2c0202 AS server
ENV NODE_ENV=production
WORKDIR /app
# Tệp thuộc về root nên tiến trình chạy bằng `node` không sửa được mã của chính nó.
COPY --from=server-deps /app ./
COPY --from=build /app/packages/shared/dist packages/shared/dist
COPY --from=build /app/packages/email-parser/dist packages/email-parser/dist
# Hai gói dưới chưa có trong apps/api/package.json, chép sẵn cho Task 03 của đợt 2.3.
COPY --from=build /app/packages/ticket-rules/dist packages/ticket-rules/dist
COPY --from=build /app/packages/sla-engine/dist packages/sla-engine/dist
COPY --from=build /app/apps/api/dist apps/api/dist
COPY apps/api/src/migrations apps/api/src/migrations
USER node
EXPOSE 3000
CMD ["node", "apps/api/dist/main.js"]

FROM caddy:2@sha256:ba5419d52b77fc3e52d78418342ed27f009d9d36dbae790d12a5dfbbde1b4ab7 AS web
COPY deploy/Caddyfile /etc/caddy/Caddyfile
COPY --from=build /app/apps/web/dist /srv
