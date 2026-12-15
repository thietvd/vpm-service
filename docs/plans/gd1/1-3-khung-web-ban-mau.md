# GĐ1 đợt 1.3 – Khung web và bản mẫu luồng ticket: kế hoạch thực hiện

> **Cách thực hiện:**
> - Mỗi task là một issue GitHub (nhãn `gđ1` + độ khó), giao worker agy qua Orca theo bảng ở mục [Giao việc](#giao-việc) cuối file.
> - Worker đọc `AGENTS.md`, rồi làm đúng task trong issue. Đọc cả các mục Quyết định kỹ thuật, Ràng buộc chung, Điểm cần soát, Câu hỏi chờ chủ dự án chốt và Interfaces của các task phụ thuộc. Đọc [thiết kế ứng dụng web](../../thiet-ke/giao-dien/ung-dung-web.md) cùng `docs/thiet-ke/giao-dien/DESIGN.md`.
> - Viết kiểm thử trước.
> - Tiến độ theo dõi trên issue, không đánh dấu trong file này.

**Mục tiêu:** dựng ứng dụng web `apps/web` dùng chung cho mọi giai đoạn (phần A của thiết kế). Trên khung đó dựng bản mẫu luồng ticket chạy bằng API giả lập, dữ liệu tự dựng (phần B), để ban giám đốc tự mở link dùng thử và chốt quy trình, giao diện.

**Kiến trúc** (theo `docs/thiet-ke/kien-truc.md` mục 3.1 và 4.9: giao diện chỉ hiển thị, gọi API và quy tắc nghiệp vụ phía máy ở `packages/`):

| Gói | Nội dung | Dùng lại ở |
|---|---|---|
| `packages/api-client` (mới) | TypeScript thuần: gọi HTTP, lỗi, phiên CSRF, hàm gọi từng endpoint và kiểu trả về; kiểu tạm của phần máy chủ chưa có | `apps/web`, sau này Capacitor hoặc React Native |
| `packages/ticket-rules` (mới) | TypeScript thuần: bảng chuyển trạng thái 5.5.1, nút theo trạng thái 10.3, quy tắc chữ ký, trường bắt buộc | `apps/web`, lớp giả lập, máy chủ GĐ3 |
| `packages/shared` (sửa) | Thêm mã trạng thái ticket và kiểu ký (kiến trúc 4.6: mã nghiệp vụ một chỗ) | mọi gói |
| `apps/web` (mới) | React: màn hình, phiên đăng nhập, TanStack Query; lớp giả lập MSW trong `src/mock/` | – |

Khi bật `VITE_MOCK_API`, MSW (Mock Service Worker) chặn `/api/v1/*` trong trình duyệt và trả dữ liệu giả lưu trong `localStorage`.

**Công nghệ** (bản mới nhất ngày 14/12/2026; ghim `^` theo bản này, trừ `@google/design.md` ghim cứng; lệch bản chính thì dừng và hỏi):

| Nhóm | Thư viện |
|---|---|
| Nền | Vite 8, `@vitejs/plugin-react` 6, React 19.3, `@types/react`, `@types/react-dom` |
| Giao diện | Mantine 9.9 (`@mantine/core`, `hooks`, `form`, `dates`, `notifications`, `charts` kèm `recharts` 3), `postcss-preset-mantine`, `@tabler/icons-react` 3, `dayjs` |
| Điều hướng, dữ liệu | `react-router` 8, `@tanstack/react-query` 5 |
| Ngôn ngữ | `i18next` 27, `react-i18next` 18 |
| Giả lập API | `msw` 3 |
| Đọc token `DESIGN.md` | `yaml` 2 |
| Kiểm thử | Vitest 5, `@testing-library/react` 16, `jsdom`, `@playwright/test` 1.66 |
| Kiểm `DESIGN.md` | `@google/design.md` (phiên bản đầy đủ do Task 0 ghim, CLI `designmd`) |
| Lint | `eslint-plugin-react-hooks` 7. Không dùng `eslint-plugin-react` (chưa hỗ trợ ESLint 10 của kho) |

Trước khi dùng một API của thư viện, tra tài liệu bản đang ghim (Context7 hoặc trang chính thức), không viết theo trí nhớ. Riêng MSW 3 đổi một số tên tùy chọn so với MSW 2.

**Căn cứ:**
- [Thiết kế ứng dụng web](../../thiet-ke/giao-dien/ung-dung-web.md): phần A cho mọi task, phần B cho Task 3–6, nhất là B10 "Bản mẫu làm gọn".
- [Đặc tả](../../dac-ta-he-thong-vpm.md):
  - mục 3.2–3.3: vai trò, phạm vi;
  - 5.5.1: trạng thái, bảng chuyển, quy tắc;
  - 5.5.3–5.5.12: tạo, danh sách, giao việc, xử lý, chữ ký, duyệt, chi tiết;
  - 5.8: dashboard;
  - 6.5–6.6: dữ liệu ticket, email;
  - 8 và 10.2–10.3: màn hình, nút theo trạng thái;
  - 9.1–9.2: quy ước API, endpoint;
  - FR-M5-22, FR-M5-85, FR-M5-91, FR-M5-92;
  - quyết định D2, D7, D13, D14, D36, D42.
- [Kế hoạch đợt 1.2](1-2-nen-tang-api.md): K3, K4 (phiên, CSRF), K7 (cấu hình gói), bảng Lỗi, Quy ước API, bảng quyền mặc định của vai trò (Task 3).
- Mã hiện có: `packages/shared/src` (`MeDto`, `ApiErrorBody`, `Page<T>`, `ROLE_CODES`, `PERMISSIONS`, schema zod), `apps/api/src/modules/m1-platform/*.controller.ts`.

## Quyết định kỹ thuật của đợt

| # | Quyết định |
|---|---|
| W1 | **Cấu hình TypeScript:** `apps/web/tsconfig.json` gồm `files: []` và `references` tới hai tệp. `tsconfig.app.json` cho `src/`: kế thừa `tsconfig.base.json`, đặt `module: "ESNext"`, `moduleResolution: "Bundler"`, `jsx: "react-jsx"`, `lib: ["ES2024", "DOM", "DOM.Iterable"]`, `types: ["vite/client"]`, `customConditions: ["@vpm/source"]`. `tsconfig.node.json` cho `scripts/`, `*.config.ts`, `test/`, `e2e/`: kế thừa cùng tùy chọn ứng dụng, thêm `allowImportingTsExtensions: true`, `types: ["node", "vite/client"]`, cùng `customConditions`. `vite.config.ts` của web và `vitest.config.ts` của `apps/web`, `packages/api-client`, `packages/ticket-rules` đặt `resolve.conditions` gồm `@vpm/source` **cộng các điều kiện mặc định của Vite** (không thay hẳn), để đọc thẳng `src/` của gói khác mà không cần `dist/`. Script `typecheck` chạy `tsc --noEmit -p tsconfig.app.json && tsc --noEmit -p tsconfig.node.json`. Hai gói mới cấu hình theo K7 đợt 1.2. `apps/web` tên `@vpm/web`, `private: true`. |
| W2 | **Lớp gọi API ở `packages/api-client`:** `createHttp({ baseUrl, fetchImpl? })` là chỗ duy nhất trong mã ứng dụng gọi `fetch`. `apps/web` truyền `baseUrl = location.origin + '/api/v1'`; kiểm thử Node truyền `http://localhost/api/v1` (Node không nhận URL tương đối). Mọi yêu cầu dùng `credentials: 'include'`. Yêu cầu ghi gửi `X-CSRF-Token` lấy từ `setCsrfToken` (đặt từ `user.csrf_token` sau đăng nhập, `csrf_token` của `GET /me`, `user.csrf_token` sau đổi vai), trừ `POST /auth/login` (công khai, K4). Thân lỗi `ApiErrorBody` ném thành `ApiRequestError`. Phản hồi `401` gọi các callback `onUnauthorized`, trừ yêu cầu gắn `{ authProbe: true }` (đăng nhập và lần `GET /me` lúc khởi động). Màn hình thật dùng hook trong `apps/web/src/queries/` hoặc `useSession`. Hook bản mẫu ở `mock/ui/` cũng dùng TanStack Query, không tự `fetch`. |
| W3 | **Phiên ở `apps/web`:** khởi động gọi `GET /me` (`authProbe`): được thì `authenticated`, `401` thì `anonymous`, chờ kết quả rồi mới xét route. Lỗi khác hiện lỗi và nút thử lại. Route cần phiên chuyển người chưa đăng nhập sang `/dang-nhap` kèm `next`. Đăng xuất chủ động xóa token, phiên và bộ nhớ đệm, về `/dang-nhap` không kèm `next`. Đăng nhập sai hiện lỗi tại chỗ. Khi đang `authenticated` mà một yêu cầu nhận `401` (phiên hết hạn): xóa phiên, `queryClient.clear()`, chuyển **một lần** về `/dang-nhap?next=<đường dẫn + query hiện tại>`; đang ở `/dang-nhap` thì không chuyển. |
| W4 | **Ranh giới giả lập:** handler, dữ liệu và giao diện giả lập chỉ ở `apps/web/src/mock/` (handler `handlers/`, kho dữ liệu `db/`, giao diện chỉ dành cho bản mẫu `ui/`). Ngoài `mock/`, trong mã chạy của web chỉ hai tệp được nạp nó, và chỉ bằng `import()` động đặt trong `if (import.meta.env.VITE_MOCK_API === '1')`: `src/main.tsx` (khởi động MSW, **chờ worker sẵn sàng rồi mới gọi `/me`**) và `src/demo-bridge.tsx`. `demo-bridge.tsx` xuất `<DemoSlot name="…">` (component `React.lazy`, tắt giả lập thì trả `null`) và `notifyDemoAction(event)` (tắt giả lập thì không làm gì). Trang thật chỉ dùng hai thứ này, không có chuỗi `__mock`, tên tài khoản mẫu hay đường dẫn ảnh mẫu. Mọi tên slot khai ở Task 1: `login-accounts`, `role-switcher`, `home-reset`, `email-simulate`, `next-step-notice`, `photo-source`; `mock/ui/slots.tsx` ánh xạ mỗi tên tới một tệp `mock/ui/<Tên>.tsx` nạp lười. Task 1 tạo sẵn mọi tệp đó (tệp chưa đến lượt làm trả `null`), task sau chỉ sửa tệp của mình, không sửa `slots.tsx`. Hàm gọi `/__mock/*` ở `packages/api-client/src/demo.ts` (Task 1 tạo `reset`, `switchRole`; Task 3 thêm `simulateEmail`), không xuất qua `index.ts`, chỉ `src/mock/` nhập (qua đường dẫn con `@vpm/api-client/demo`). Trong mã chạy ngoài `mock/`, ESLint chặn cả nhập `@vpm/api-client/demo` và nhập giả lập: `no-restricted-imports` mẫu `**/mock/**` và `no-restricted-syntax` cho `ImportExpression` trỏ vào `mock/`, kể cả đường dẫn `./mock/…`. Hai tệp trên chỉ được miễn lệnh cấm nhập động `mock/`. Tệp `mockServiceWorker.js` (sinh bằng `msw init`) và ảnh mẫu đặt ở `apps/web/public-demo/`, không ở `public/`: plugin trong `vite.config.ts` chỉ bật ở `mode === 'demo'`. Khi dev chỉ phục vụ các tệp mẫu đã liệt kê. Khi build chép chúng vào thư mục đầu ra thực tế (`outDir`). Preview phục vụ đúng bản đã build. MSW cấu hình để yêu cầu `/api/v1/*` chưa có handler trả lỗi, không đi tiếp ra mạng. |
| W5 | **Hợp đồng giả lập:** endpoint đã có ở `apps/api` mà bản mẫu dùng (`/auth/login`, `/auth/logout`, `/me`, `/stations`, `/teams/candidates`, `/users`, `/catalog/{group}`) trả đúng hình dạng, mã HTTP, mã lỗi và quyền của máy chủ (`*Dto` trong `@vpm/shared`; `GET /users` cần `user.manage`, `GET /teams/candidates` cần `team.manage`). Không giả lập `/roles`, `/settings`, `/audit`. Endpoint chưa có máy chủ đặt tên theo đặc tả 9.2; danh sách trả `Page<T>` (`{ total, items }`), riêng `GET /customers/{id}/branches` và `GET /sla/levels` trả mảng phẳng (Quy ước API đợt 1.2). Thân yêu cầu ghi kiểm bằng zod (schema có sẵn ở `@vpm/shared`, schema tạm ở `api-client/src/tam/`; Task 3 thêm phụ thuộc trực tiếp `zod` 4 cho các schema tạm), sai trả `400 VALIDATION_FAILED`. Như K4: mọi lệnh ghi có header `Origin` khác origin của trang → `403 CSRF_INVALID`, kiểm trước phiên và token. Endpoint chỉ cho bản mẫu có tiền tố `/__mock/` (W11). |
| W6 | **Mã lỗi khi quy tắc ticket chặn** (đặc tả 9.1, bảng Lỗi đợt 1.2). Handler **kiểm phạm vi đọc trước** (ngoài phạm vi → `404 NOT_FOUND`), rồi mới gọi `canTransition`, và đổi lý do bị chặn thành: `ROLE_NOT_ALLOWED`, `NOT_ASSIGNEE` → `403 FORBIDDEN` (`details.reason`); `NOT_ALLOWED_FROM_STATUS` → `409 CONFLICT` (`details.reason`, `details.status`); `MISSING_FIELDS` (`details.fields`), `MISSING_SIGNATURES` (`details.missing`), `ASSIGNEE_NOT_ALLOWED` → `422` với `code` là chính lý do đó; `OUT_OF_SCOPE` → `404 NOT_FOUND`. Hàm đổi đặt ở `src/mock/handlers/rule-errors.ts`; mã 422 mới dịch ở `errors.json`. |
| W7 | **Kiểu tạm:** đặt ở `packages/api-client/src/tam/`, mỗi tệp mở đầu bằng `// TẠM: chốt lại khi máy chủ có <module> (<giai đoạn/task>). Không dùng ở apps/api.` Tên trường theo đặc tả mục 6.5–6.6 (snake_case). Thời gian là chuỗi ISO `+07:00` (`toVnIso` của `@vpm/shared`). Không đưa vào `packages/shared`. |
| W8 | **Lưu dữ liệu giả:** khóa `localStorage` `vpm-mock-db`, giá trị `{ version: number; seeded_at: string; data: … }`. `version` khác hằng `MOCK_DB_VERSION` thì tạo lại. Ghi vượt 4 MiB (4.194.304 byte UTF-8 của toàn bộ JSON) hoặc gặp `QuotaExceededError` thì ném lỗi `MOCK_STORAGE_FULL`, không ghi một phần, giao diện gợi ý "Làm lại từ đầu". Dữ liệu sinh bằng bộ số giả ngẫu nhiên hạt cố định (`seed = 20261214`); mốc thời gian tính lùi từ `seeded_at`. Hàm sinh nhận `seeded_at` làm tham số để kiểm thử cố định được. |
| W9 | **Theme từ `DESIGN.md`:** `apps/web/scripts/gen-theme.ts` đọc khối YAML đầu tệp `docs/thiet-ke/giao-dien/DESIGN.md`, xuất `apps/web/src/theme/tokens.gen.ts` (đối tượng `as const`, đầu tệp ghi "Tệp sinh tự động, không sửa tay"). Chạy bằng `node scripts/gen-theme.ts` (Node 24 chạy thẳng TypeScript: nhập tệp phải ghi đuôi `.ts`, không dùng `enum` hay `namespace`), trong `predev`, `prebuild`, `pretypecheck`. CI kiểm tệp sinh khớp tệp đã commit. `src/theme/theme.ts` dựng `createTheme` của Mantine chỉ từ `tokens.gen.ts`: `colors.vpm` là bộ 10 bậc `[primary-soft ×5, primary, primary, primary-strong ×3]`, `primaryColor: 'vpm'`, `primaryShade: 6` (nút chính màu `primary`, rê chuột thành `primary-strong`); `fontFamily` lấy từ `typography.body-md`; `radius` từ `rounded`; `spacing` từ `spacing`. Huy hiệu trạng thái, màu biểu đồ dùng thẳng token `components`/`colors`, không qua bảng màu Mantine. Không ghi mã màu, cỡ chữ, bo góc trong component, trừ `0` và `100%`. |
| W10 | **Ngôn ngữ:** `src/i18n/vi/<khu-vực>.json`; `src/i18n/index.ts` nạp mọi tệp bằng `import.meta.glob('./vi/*.json', { eager: true })`, tên tệp là namespace, nên task thêm tệp mới không phải sửa `index.ts`. Mã lỗi API dịch qua `errors:<code>`, thiếu thì `errors:UNKNOWN`. Tên trạng thái qua `ticket:status.<CODE>`. Chữ và gợi ý riêng bản mẫu đặt ở `mock/ui/vi.json` (namespace `demo`, nạp khi khởi động MSW, riêng chữ bộ chọn ảnh theo Task 5). Không có chuỗi hiển thị viết cứng trong `.tsx` (Điểm cần soát 3). |
| W11 | **Endpoint chỉ cho bản mẫu:** `POST /__mock/reset` (khôi phục dữ liệu ban đầu, giữ người đang đăng nhập, trả `{ user: MeDto }`); `POST /__mock/switch-role { username }` (đổi phiên sang tài khoản đó, trả `{ user: MeDto }` có `csrf_token` mới); `POST /__mock/emails/simulate` (Task 3). Sau `switch-role`: hủy truy vấn đang chạy, `queryClient.clear()`, đặt token mới, rồi mới điều hướng về trang mặc định của vai trò mới. Riêng nút "Chuyển sang" của thông báo dùng đích ở Task 4. Đổi vai không giữ `next` của người trước. Sau `reset`: đặt lại phiên từ phản hồi, bỏ thông báo cũ, hủy truy vấn đang chạy rồi `queryClient.invalidateQueries()`. |
| W12 | **Định tuyến và quyền vào trang.** Đường dẫn tiếng Việt không dấu. Route khai trong `src/routes/<khu-vực>.tsx` (`auth`, `coord`, `ktv`, `approvals`, `samples`, `account`), `src/router.tsx` chỉ ghép các mảng này; task sau chỉ sửa tệp khu vực của mình. Trang M1 (quản trị) kiểm theo `me.permissions`; trang ticket kiểm theo mã vai trò, lấy từ `me.roles` sau khi lọc qua `ROLE_CODES` (không ép kiểu cả mảng). Không đủ quyền thì hiện trang "Không có quyền". Bảng route ở dưới. |
| W13 | **Khung trang:** `AppShell` của Mantine. Thanh đầu trang nền trắng: logo, tên "VPM Service", `<DemoSlot name="role-switcher" />`, tên người dùng, đăng xuất. Menu trái nền sáng, mục hiện theo bảng route W12. Dưới 768px menu trái thành ngăn kéo. Trang KTV (`ENG`, `TEAM_LEAD`) dùng `KtvLayout`: một cột rộng tối đa 720px căn giữa, thanh điều hướng đáy 2 mục "Việc của tôi" và "Tài khoản", chừa vùng an toàn (`env(safe-area-inset-bottom)`). |
| W14 | **Ảnh và chữ ký:** 4 ảnh mẫu `public-demo/mau/anh-1.webp` … `anh-4.webp`, tự vẽ hoặc chụp vật thể chung (không logo ngân hàng, biển số, người, không siêu dữ liệu EXIF), tổng dưới 1 MB. Ô ký là `<canvas>` thuần. Chữ ký **chỉ lưu chuỗi `d` của một `<path>`**: khớp `/^[MLQCZmlqcz0-9.,\s-]+$/`, có ít nhất một nét (điểm đầu `M` và đoạn `L` với tọa độ khác nhau trong bản mẫu), dài tối đa 20.000 ký tự (máy giả lập kiểm, sai trả `400`). Hiển thị bằng `<svg><path d={…} /></svg>` của React, không dùng `dangerouslySetInnerHTML`. Không thêm thư viện chữ ký. |
| W15 | **Đưa lên mạng:** `apps/web/public/_headers` mở đầu bằng dòng `/*`, thụt lề các header `X-Robots-Tag: noindex, nofollow`, `X-Frame-Options: DENY`, `Referrer-Policy: same-origin`. `apps/web/public/_redirects` có dòng `/* /index.html 200`. `index.html` có `<meta name="robots" content="noindex, nofollow">`. Lệnh build bản mẫu `pnpm --filter @vpm/web build:demo` = `node scripts/gen-theme.ts && vite build --mode demo`; `vite.config.ts` dùng `define` cho đúng khóa `import.meta.env.VITE_MOCK_API` với `JSON.stringify(mode === 'demo' ? '1' : '0')` (không dùng tệp `.env`). Lệnh `dev:demo` tương tự cho `vite --mode demo`. Task 6 ghi hướng dẫn tạo project Pages và Access ở `apps/web/README.md`. Không task nào tự triển khai. |

**Bảng route (W12):**

| Đường dẫn | Màn | Ai vào |
|---|---|---|
| `/dang-nhap` | AUTH-01 | Chưa đăng nhập |
| `/` | HOME-01 | `ADMIN`, `COORD` |
| `/hop-thu` | EM-01 | `ADMIN`, `COORD` |
| `/ticket`, `/ticket/moi`, `/ticket/:id` | TK-01, TK-02, TK-03 | `ADMIN`, `COORD` |
| `/viec-cua-toi`, `/viec-cua-toi/:id` | TK-06, TK-07 | `ENG`, `TEAM_LEAD` |
| `/cho-duyet`, `/cho-duyet/:id` | TK-08, TK-09 | `COORD` |
| `/ky-xac-nhan`, `/ky-xac-nhan/:id` | TK-10 | `CUSTOMER_SIGNER` |
| `/khach-hang` | CU-01 (mẫu) | quyền `customer.view` |
| `/thiet-bi` | EQ-01 (mẫu) | quyền `equipment.view` |
| `/bao-cao` | RP-01 (mẫu) | `ADMIN`, `COORD` |
| `/nguoi-dung` | AD-01 (mẫu) | quyền `user.manage` |
| `/sla` | SLA-01 (mẫu) | quyền `sla.manage` |
| `/tai-khoan` | Tài khoản (tên, vai trò, đăng xuất) | Mọi người đã đăng nhập |

Trang mặc định sau đăng nhập: `ADMIN`, `COORD` → `/`; `ENG`, `TEAM_LEAD` → `/viec-cua-toi`; `CUSTOMER_SIGNER` → `/ky-xac-nhan`; vai trò khác → `/tai-khoan`. Có `next` hợp lệ (`safeNext`) và người dùng được vào route đó thì đi `next`, ngược lại về trang mặc định.

- Task 1 đặt tiêu đề tab `<Tên màn> – VPM Service` theo khóa dịch của route, kể cả trang tạm. `coord` giữ HOME, EM và TK-01–04 (TK-04 là hộp thoại). `ktv` giữ TK-06–07. `approvals` giữ TK-08–10. `samples` giữ 5 trang mẫu. `auth` và `account` giữ đăng nhập và tài khoản.
- Menu chỉ liệt kê các trang đầu, bỏ đăng nhập, trang con và trang tạo. Vai trò kiêm nhiệm lấy trang mặc định đầu tiên theo thứ tự trên. Người đã có phiên mở `/dang-nhap` thì về trang mặc định. Chọn khung theo trang, tài khoản KTV dùng `KtvLayout` cả ở `/tai-khoan`. Cả hai khung giữ thanh đầu trang W13.

## Ràng buộc chung

- **Dữ liệu:**
  - Chỉ dữ liệu tự dựng: ngân hàng "Ngân hàng A/B/C", người dùng đặt theo vai trò và số thứ tự.
  - Số điện thoại hiển thị và lưu ở dạng che `09xx xxx 123`. Email chỉ đuôi `@example.com`.
  - Giả lập kiểm các ô văn bản nghiệp vụ, kể cả nhận xét và mô tả. Từ chối nếu có số điện thoại chưa che (10–11 chữ số liền) hoặc email khác `@example.com` (`400 VALIDATION_FAILED`). Ô điện thoại chỉ nhận mẫu đã che khi có giá trị. Chỉ điền sẵn điện thoại, email mẫu. Không quét mã ticket, mốc giờ, token hay nét ký như số điện thoại.
  - 3 trạm: Miền Bắc, Miền Trung, Miền Nam.
  - Thư mẫu chép dạng từ `docs/test-emails/` (đã ẩn danh), đổi tên ngân hàng và máy cho khớp. Không đọc `reference/`.
- **Thiết kế:**
  - Màu, chữ, khoảng cách, bo góc, màu trạng thái lấy từ theme (W9).
  - Dùng thành phần Mantine trước, tự viết thành phần chỉ khi Mantine không có.
  - Chép mã từ `ui.mantine.dev` (MIT) thì ghi nguồn ở đầu tệp và trong PR. Không chép mã AGPL (thiết kế A4).
- **Khổ màn hình:**
  - Màn điều phối, duyệt, quản trị kiểm ở 1280×800 và 1440×900.
  - Màn KTV và ký xác nhận kiểm ở 360×740 và 390×844.
  - Không cuộn ngang, không có chữ hay khung bị cắt mép, phần tử cuối trang không bị thanh cố định che (Điểm cần soát 4).
- **Trạng thái màn hình:** mọi danh sách và trang chi tiết có:
  - đang tải: khung xương theo bố cục thật (`LoadingState`);
  - rỗng: chữ hướng dẫn việc tiếp theo (`EmptyState`); rỗng do bộ lọc thì có nút "Xóa bộ lọc";
  - lỗi: thông điệp dịch từ mã lỗi, nút "Thử lại", giữ nguyên dữ liệu đã nhập (`ErrorState`);
  - đang lưu: khóa nút gửi, tránh bấm hai lần.
- **Truy cập:**
  - Mọi nút, ô nhập có nhãn đọc được (chữ hoặc `aria-label`).
  - Điều khiển được bằng bàn phím.
  - Vùng bấm trên khổ điện thoại tối thiểu 48×48px.
- **Lệnh kiểm tra xong:** `pnpm lint && pnpm typecheck && pnpm build && pnpm test`. Task 1 và 5 chạy thêm `pnpm --filter @vpm/web test:build`. Task có Playwright thêm `pnpm --filter @vpm/web e2e`. Vitest chỉ thu `*.test.ts(x)`; Playwright chỉ thu `apps/web/e2e/*.spec.ts`.
- **Người gộp:** Theo `AGENTS.md` mục 6, PR sửa tệp cần duyệt (kể cả mã phân quyền) do **chủ dự án gộp**. PR khác trưởng nhóm gộp khi CI xanh và người soát đạt.
- **Đường dẫn:** các đường dẫn web rút gọn `pages/`, `mock/`, `queries/`, `routes/`, `components/`, `i18n/` tính từ `apps/web/src/`. `test/`, `scripts/` và `e2e/` của web tính từ `apps/web/`.
- **TDD:** tạo cấu hình gói và cài phụ thuộc trước khi chạy kiểm thử đỏ. Chạy riêng từng lệnh để không bỏ sót ca sau lỗi đầu tiên. Task 3 chạy `pnpm --filter @vpm/web test`. Task 4–6 chạy `pnpm --filter @vpm/web e2e` kèm tên tệp `.spec.ts` của task. Task 5 chạy cả Vitest web. Xác nhận lỗi đúng phần chưa làm, rồi chạy đủ lệnh kiểm tra xong.

## Câu hỏi chờ chủ dự án chốt

| # | Câu hỏi | Ảnh hưởng |
|---|---|---|
| W-Q1 | Danh sách email được mở link bản mẫu (Cloudflare Access) | **Đã chốt 15/12/2026:** để công khai cho team xem, không bật Access (Zero Trust đòi chọn gói). Bản mẫu chỉ có dữ liệu tự dựng, giữ `noindex`. Cách đưa lên ghi ở `apps/web/README.md`. |
| W-Q2 | Mục 5.8, ô "Hôm nay" tính "Đã xong" từ lúc KTV hoàn tất hay khi ticket thành `SUCCESS`? Xếp `APPROVAL` và `DISCARD` vào đâu? | Task 3–4 dùng nhãn trạng thái cụ thể và bộ lọc ghi dưới widget, chưa gộp thành chỉ tiêu này. Chốt trước dashboard thật. |
| W-Q3 | Khi khách hàng chưa có `signature_stage` (đợt 1.2 Task 5 cho phép `null`), xử lý ticket thế nào trước khi có cấu hình ký? | Ba khách hàng mẫu đều có cấu hình. Task 2–3 không đặt kiểu ký mặc định. Cần chốt trước khi nối M5 thật. |
| W-Q4 | APP-02 dùng giờ hẹn nào để xếp việc nếu có cả SLM và CIT khác nhau? Việc không có hẹn xếp ở đâu? | Task 3–5 dùng dữ liệu có tối đa một giờ hẹn, kiểm riêng thứ tự các việc có hẹn và các việc không có hẹn. Chốt trước khi áp dụng ưu tiên nghiệp vụ. |

## Điểm cần soát (đã giao vào task sở hữu)

1. **Bản build thường không chứa giả lập** (Task 1, `test/build-no-mock.test.ts`): `dist/` không có `mockServiceWorker.js`, thư mục `mau/`; không tệp nào chứa `msw`, `__mock`, `vpm-mock-db`, `dieuphoi.mb`, `nganhang.a`, `anh-1.webp`. Bản `build:demo` thì có đủ worker, ảnh (từ Task 5) và đăng nhập được (Playwright chạy trên bản này).
2. **Phiên và chuyển hướng** (Task 1): yêu cầu ghi có `X-CSRF-Token` (trừ đăng nhập); `safeNext` chặn chuyển ra ngoài; `401` chỉ chuyển trang khi phiên đang có (W3).
3. **Không có chuỗi hiển thị viết cứng trong `.tsx`** (Task 1 dựng quy tắc, Task 3–6 giữ): `no-restricted-syntax` chặn `JSXText` có chữ cái, `Literal` có chữ cái là con trực tiếp của `JSXExpressionContainer` ở phần nội dung, và `Literal` ở thuộc tính `label|placeholder|title|aria-label|description`, cho `apps/web/src/**/*.tsx` trừ `*.test.tsx`. Có kiểm thử ca đạt và ca trượt.
4. **Không cuộn ngang, không bị che** (Task 1 dựng hàm kiểm, Task 4–6 dùng): `scrollWidth <= clientWidth`; nút chính ghim đáy và phần tử cuối (sau khi cuộn tới cuối) nằm trọn trong vùng nhìn thấy, không bị thanh cố định đè.
5. **Phạm vi trong giả lập** (Task 3): ngoài phạm vi → `404`, kiểm trước quy tắc trạng thái (W6).
6. **Chuyển trạng thái đi qua `@vpm/ticket-rules`** (Task 3): giả lập không tự viết điều kiện riêng.
7. **Chữ ký chỉ là chuỗi path đã kiểm** (Task 3, Task 5): W14.

---

### Task 0 (trưởng nhóm, trước khi giao Task 1): `DESIGN.md`, logo, lệnh kiểm `DESIGN.md`

Trưởng nhóm làm, dùng skill `ui-ux-pro-max` và `dataviz`:
- Viết `docs/thiet-ke/giao-dien/DESIGN.md` theo thiết kế A3. Token bắt buộc:
  - `colors`: `primary` `#2563eb` và các bậc nhạt/đậm; `surface`, `background`, `text`, `muted`, `border`; `danger`, `warning`, `success`, `info`; màu biểu đồ.
  - Màu nhãn cho đủ 11 trạng thái ticket, phân biệt rõ các cặp dễ lẫn (`SOLVED`/`SUCCESS`, `ASSIGN`/`RECEIVING`), chữ trên nền nhạt đạt tương phản 4,5:1. Nhãn "Quá hạn" có biểu tượng riêng, không chỉ dựa vào màu.
  - `typography`, `rounded` (14px, 10px), `spacing`, `motion`, `components` (nút, ô nhập, thẻ, huy hiệu, bảng).
- Chép logo và bộ biểu tượng PWA từ maloivpm (`web/public/`) vào `apps/web/public/` (chủ dự án đồng ý 14/12/2026). Không chép thư mục `data/`.
- Thêm `@google/design.md` phiên bản đầy đủ (không `^`) vào `devDependencies` gốc, và script gốc `design:lint`. Thử CLI với một tệp có tham chiếu token hỏng và một cặp màu thiếu tương phản để biết CLI báo lỗi hay cảnh báo, mã thoát ra sao; script `design:lint` phải thoát khác 0 khi có **lỗi hoặc cảnh báo**. Ghi lệnh đã chốt vào PR.
- **Đã chốt (14/12/2026):** `@google/design.md` `0.5.0`. CLI `designmd lint` chỉ thoát 1 khi có lỗi (tương phản thấp, token mồ côi chỉ là cảnh báo), nên `design:lint` = `node scripts/design-lint.js`: gọi `lint` của `@google/design.md/linter`, thoát 1 khi có lỗi hoặc cảnh báo. Đã thử với tệp có tham chiếu hỏng và cặp màu 4,45:1 → thoát 1.

PR riêng, chủ dự án gộp. Task 1 bắt đầu khi PR này đã gộp.

---

### Task 1: Dựng `apps/web` và `packages/api-client`: khung trang, theme, gọi API, giả lập, đăng nhập, CI

Độ khó: **phức tạp** (nhiều công cụ ghép với nhau, có phần bảo mật phiên).

**Files:**
- Create:
  - `packages/api-client/`: `package.json`, `tsconfig.json`, `tsconfig.build.json`, `vitest.config.ts`, `src/{index.ts,http.ts,errors.ts,demo.ts,endpoints/auth.ts,endpoints/me.ts}`, `test/http.test.ts`; `exports` có thêm đường dẫn con `./demo`. Task 1 chỉ phụ thuộc `@vpm/shared` (`workspace:*`) khi chạy. `./demo` áp dụng K7 với `src/demo.ts` và `dist/demo.*`. `lib` gồm `DOM` để có kiểu `fetch`.
  - `apps/web` cấu hình: `package.json` (phụ thuộc `@vpm/shared`, `@vpm/api-client` dạng `workspace:*`; script `dev`, `dev:demo`, `build`, `build:demo`, `preview`, `typecheck`, `test`, `test:build`, `e2e`, `gen-theme`, các script `pre…` W9 và `"type": "module"`; mục `msw.workerDirectory: ["public-demo"]`), `tsconfig.json`, `tsconfig.app.json`, `tsconfig.node.json`, `vite.config.ts` (kèm plugin `public-demo`, W4), `vitest.config.ts`, `playwright.config.ts`, `postcss.config.cjs`, `index.html`, `README.md`.
  - Tệp tĩnh: `public/_headers`, `public/_redirects` (W15); `public-demo/mockServiceWorker.js` (sinh bằng `msw init`).
  - `apps/web/scripts/gen-theme.ts` (xuất `parseTokens(markdown: string)`, chỉ ghi tệp khi chạy trực tiếp), `apps/web/test/setup.ts`, `apps/web/vitest.build.config.ts`.
  - `apps/web/src/`:
    - Khởi động: `main.tsx`, `App.tsx`, `router.tsx`, `demo-bridge.tsx`.
    - Route: `routes/{auth.tsx,coord.tsx,ktv.tsx,approvals.tsx,samples.tsx,account.tsx,route-access.ts}`. Mọi route trong bảng W12 khai sẵn, màn chưa có dùng `PlaceholderPage`.
    - Theme: `theme/{theme.ts,tokens.gen.ts}`.
    - Ngôn ngữ: `i18n/{index.ts,vi/common.json,vi/auth.json,vi/nav.json,vi/errors.json}`.
    - Gọi API: `api/http.ts` (một thể hiện `createHttp`), `queries/{query-client.ts,auth.ts}` (xuất `queryClient` và các hook `useLogin`, `useLogout`, `useMe`).
    - Phiên: `session/{SessionProvider.tsx,useSession.ts,safe-next.ts,landing.ts}`.
    - Khung trang: `layout/{AppLayout.tsx,KtvLayout.tsx,NavMenu.tsx,nav-items.ts}`.
    - Trang: `pages/{LoginPage.tsx,AccountPage.tsx,NoAccessPage.tsx,NotFoundPage.tsx,PlaceholderPage.tsx}`.
    - Giả lập: `mock/{browser.ts,node.ts,handlers/index.ts,handlers/auth.ts,handlers/request.ts,ui/useDemoSession.ts,ui/events.ts,handlers/mock-only.ts,db/store.ts,db/accounts.ts}`, `mock/ui/{vi.json,slots.tsx,LoginAccounts.tsx,RoleSwitcher.tsx,HomeReset.tsx,EmailSimulate.tsx,NextStepNotice.tsx,PhotoSource.tsx}` (bốn component từ `HomeReset` đến `PhotoSource` tạm trả `null`).
  - Kiểm thử: `apps/web/e2e/{helpers.ts,login.spec.ts}`, `apps/web/test/{build-no-mock.test.ts,eslint-rules.test.ts}`, `apps/web/src/mock/handlers/auth.test.ts`, `src/session/{safe-next.test.ts,SessionProvider.test.tsx}`, `src/routes/route-access.test.ts`, `src/mock/db/store.test.ts`, `scripts/gen-theme.test.ts`.
- Modify:
  - `eslint.config.js`: khối `apps/web/**/*.{ts,tsx}` gồm `react-hooks`, `no-restricted-imports` và `no-restricted-syntax` (W4, Điểm 3); ghép các bộ chọn cùng khóa để không ghi đè nhau. Bỏ qua worker sinh tự động, `apps/web/playwright-report/` và `apps/web/test-results/`. Mở rộng khối `disableTypeChecked` từ `**/*.js` thành `**/*.{js,cjs,mjs}`.
  - `.github/workflows/ci.yml`: job mới `web` (Bước 4).
  - `package.json` gốc (thêm `eslint-plugin-react-hooks` cho cấu hình ở gốc), `.prettierignore` (worker và hai thư mục kết quả trên), `.gitignore` (hai thư mục kết quả); `pnpm-lock.yaml` qua `pnpm install`.

**Cấu hình chạy độc lập:**
- Web khai cả `react-dom` cùng bản React, `postcss` cho preset và `@testing-library/dom` cho Testing Library. Dùng TypeScript, Vitest và kiểu Node của kho. Gói mới đặt `type: "module"`, nhập tương đối đuôi `.js` theo K7, có script `build` (`tsc -p tsconfig.build.json`), `typecheck` (`tsc --noEmit`), `test` (`vitest run`). Đưa `vitest.config.ts` và `test/` vào cấu hình kiểm kiểu. Web dùng Vite để build.
- `vitest.config.ts` web thu `src/`, `scripts/`, `test/` theo đuôi đã nêu, loại riêng `test/build-no-mock.test.ts`. `test:build` chạy `vitest run --config vitest.build.config.ts` chỉ với tệp đó. Dùng Node cho script, kiểm build, ESLint và MSW Node. Ca React dùng `jsdom`, nạp i18n và dọn giao diện sau mỗi ca. `test/setup.ts` cấp kho nhớ thay `localStorage` ở Node, xóa sau từng ca. Với MSW, mở `server.listen` trước bộ kiểm, `resetHandlers` giữa các ca, `close` cuối bộ.
- `mock/handlers/request.ts` dùng chung cho trình duyệt và Node. So `Origin` với origin URL yêu cầu cùng trang (`http://localhost` trong Vitest). Không có header này thì tiếp tục. Task 1 dùng `loginSchema` từ `@vpm/shared`. Handler đổi vai dùng `loginSchema.pick({ username: true })`. Reset và mô phỏng không có thân. Handler cuối trả `404 NOT_FOUND` cho đường dẫn API chưa cài. Tệp tĩnh đi qua bình thường.
- `scripts/gen-theme.ts` đọc và ghi UTF-8, LF, cùng đầu vào phải ra cùng nội dung. Định dạng tệp sinh bằng Prettier của kho trước khi ghi. `README.md` ghi lệnh dev, build, kiểm thử thường và mẫu. `playwright.config.ts` đặt `testDir: './e2e'`, `baseURL: 'http://localhost:4173'`. Script `e2e` chạy `playwright test`.

**Interfaces (Produces):**
- `@vpm/api-client`:
  - `createHttp(opts: { baseUrl: string; fetchImpl?: typeof fetch }): Http`.
  - `interface Http { request<T>(method: 'GET'|'POST'|'PUT'|'PATCH'|'DELETE', path: string, opts?: { query?: Record<string, string | number | boolean | readonly (string | number)[] | undefined>; body?: unknown; signal?: AbortSignal; idempotencyKey?: string; authProbe?: boolean }): Promise<T>; setCsrfToken(t: string | null): void; onUnauthorized(cb: () => void): () => void }`. Chuyển `signal` vào fetch. Có `body` thì gửi JSON với `Content-Type: application/json`. Có `idempotencyKey` thì gửi `Idempotency-Key`. `204` trả `undefined`. Khóa `query` có giá trị mảng lặp lại khóa (`status=A&status=B`).
  - `class ApiRequestError extends Error { readonly status: number; readonly code: string; readonly details?: Record<string, unknown> }`.
  - `login(http, input: LoginInput): Promise<{ user: MeDto }>` (gửi `authProbe`), `logout(http): Promise<void>`, `getMe(http, opts?: { authProbe?: boolean }): Promise<MeDto>`.
  - `@vpm/api-client/demo` xuất `reset(http)` và `switchRole(http, username: string)`, cùng trả `Promise<{ user: MeDto }>` (W11).
- `apps/web`:
  - `useSession(): { me: MeDto | null; status: 'loading'|'authenticated'|'anonymous'; roles: RoleCode[]; can(p: Permission): boolean; signIn(input: LoginInput): Promise<void>; signOut(): Promise<void>; replaceSession(me: MeDto): void }`. `roles` là `me.roles` lọc qua `ROLE_CODES`.
  - `safeNext(raw: string | null, fallback: string, origin = location.origin): string`: từ chối ngay nếu `raw` rỗng, không bắt đầu bằng `/`, bắt đầu bằng `//`, chứa `\` hoặc ký tự điều khiển `[\x00-\x1f\x7f]`. Còn lại chuẩn hóa bằng `new URL(raw, origin)`: lỗi phân tích, đường dẫn sau chuẩn hóa bắt đầu `//`, khác `origin` hoặc `pathname` bắt đầu bằng `/dang-nhap` → `fallback`; được thì trả `pathname + search + hash` đã chuẩn hóa. Không giải mã thêm lần nào (`raw` lấy từ `URLSearchParams`). Quyền vào trang xét trên `pathname` đã chuẩn hóa.
  - `landingFor(roles: RoleCode[]): string` và `canEnter(path: string, me: MeDto): boolean` lần lượt ở `session/landing.ts` và `routes/route-access.ts`. Khớp trọn mẫu W12, `:id` là số nguyên dương. Route lạ không hợp lệ cho `next`, mở trực tiếp hiện `NotFoundPage`.
  - `NAV_ITEMS: { key: string; path: string; labelKey: string; icon: ComponentType; access: { roles?: RoleCode[]; permission?: Permission } }[]`, chỉ các mục menu W12.
  - `<DemoSlot name={…} />` với tên slot ở W4, `notifyDemoAction(e: DemoActionEvent): void` (`demo-bridge.tsx`). `DemoActionEvent` luôn có `ticket_id: number`, `ticket_no: string` và `kind`. Kiểu phân biệt theo `kind`, lấy `ticket_id` từ `id` của chi tiết hoặc `ticket_id` của lệnh mô phỏng. Lấy các trường sau từ phản hồi:
    - `ASSIGNED`, `REJECTED` thêm `engineer_id: number`, `engineer_name: string`.
    - `SUBMITTED` thêm `station_id: number`. `REVIEW_COMMENT_SAVED` thêm `customer_id: number`, `customer_name: string`, `branch_id: number | null`.
    - `APPROVED`, `SIGNED`, `EMAIL_SIMULATED` không thêm trường. Task 1 không nhập kiểu của Task 2.
  - `AppLayout` và `KtvLayout` đặt sẵn `<DemoSlot name="next-step-notice" />`. `mock/ui/events.ts` giữ sự kiện mới nhất trong bộ nhớ, xuất `publish(event)`, `useDemoAction()` và `clearDemoAction()`. Giữ qua chuyển trang cùng phiên kể cả khi slot chưa nạp. Xóa khi đóng, đổi vai, làm lại hoặc mất phiên.
  - `DemoSlot` với `name="photo-source"` nhận `{ onPick(sample: string): void }`; `onPick` chỉ bắt buộc với slot này. Trang thật truyền hàm, bản mẫu hiện bảng chọn ảnh mẫu (Task 5).
  - `mock/browser.ts` nạp namespace `demo` từ `mock/ui/vi.json` với khóa `phone` (số đã che) và `signatureHint` (chú thích khung ký Task 5). Biểu mẫu lấy giá trị mặc định qua i18n, thiếu namespace thì dùng chuỗi rỗng. Không chép dữ liệu mẫu vào tệp dịch thật.
- Giả lập:
  - `MOCK_ACCOUNTS`: `admin` (`ADMIN`, mọi trạm), `dieuphoi.mb` (`COORD`, Miền Bắc), `ktv.mb1`, `ktv.mb2` (`ENG`, Miền Bắc), `nganhang.a` (`CUSTOMER_SIGNER`, `customer_id` của Ngân hàng A, mọi chi nhánh). Theo thứ tự trên, id người dùng 1–5. Id trạm Bắc, Trung, Nam và id khách A, B, C lần lượt 1–3 trong mỗi bảng. Mật khẩu mẫu dùng chung sinh một lần ở `db/accounts.ts` khi nạp trang, hiện trên `LoginAccounts`, dùng lại cho cả nhập tay và bấm dòng. Không ghi mật khẩu vào kho mã hay dữ liệu phiên. `permissions` của mỗi tài khoản lấy theo bảng quyền mặc định của vai trò ở kế hoạch đợt 1.2 Task 3.
  - `MOCK_ACCOUNTS` ở `db/accounts.ts`. Mỗi dòng gồm `UserDto` và `branch_ids: number[]` (rỗng nghĩa là mọi chi nhánh của khách hàng). `MeDto` chỉ có các trường của `schemas/me.ts`, `stations = { all: all_stations, ids: station_ids }`, `must_change_password = false`. Người ký không có trạm. Đọc khách hàng và chi nhánh từ tài khoản trong giả lập, không mở rộng `MeDto`.
  - `api/http.ts` xuất `http`. `mock/ui/useDemoSession.ts` xuất `useDemoSession()` với `switchRole(username: string, target?: string)` và `resetDemo()` trả `Promise<void>`. Dùng mutation và `replaceSession` theo W11. Chỉ điều hướng một lần, dùng `canEnter` với phiên mới. Đổi sang tên ngoài danh sách → `400 VALIDATION_FAILED`, giữ phiên.
  - `LoginAccounts`: danh sách tài khoản mẫu, bấm một dòng là đăng nhập; dòng gợi ý "Nên bắt đầu với Điều phối viên Miền Bắc: mở Hộp thư, bấm Mô phỏng thư mới đến" (chủ dự án chốt 14/12/2026).
  - `mockDb` (`db/store.ts`): `load(): MockData`, `save(d: MockData): void`, `reset(): void` (tạo lại dữ liệu tại giờ hiện tại, giữ phiên), hằng `MOCK_DB_VERSION` (W8).
  - Task 1 dùng `MockData = { session: { user_id: number; csrf_token: string } | null }`, phiên đầu `null`, phiên mới có token mới. `MOCK_DB_VERSION = 1`. Task 3 mở rộng dữ liệu, tăng lên `2`. `load` trả bản tách riêng. Thiếu khóa, JSON hỏng hoặc sai phiên bản thì tạo lại.
  - `mock/node.ts` xuất `server = setupServer(...handlers)` cho Vitest.
- Playwright `e2e/helpers.ts`: `loginAs(page, username)`, `switchRole(page, username)`, `resetDemo(page)`, `expectNoHorizontalScroll(page)`, `expectInViewport(page, locator)`.
  - Mỗi ca dùng context mới. `loginAs` mở `/dang-nhap` rồi bấm dòng theo username. `switchRole` dùng nút đầu trang. Cả hai chờ đúng tài khoản và URL đích, kể cả khi hai vai có cùng trang mặc định. `resetDemo` chạy trong `page.evaluate` sau đăng nhập, đọc `GET /me`, gửi token kèm lệnh reset, kiểm 200 rồi tải lại trang. Chờ thanh đầu trang hiện trở lại trước lệnh tiếp theo. Không dùng `page.request` vì không qua worker.
  - `expectInViewport` kiểm hình chữ nhật trong viewport và điểm giữa không bị lớp khác che. Bước kiểm thanh đáy so thêm mép dưới nút với mép trên thanh. Dùng giờ `2026-12-14T15:00:00+07:00` cho ca cố định, đặt `page.clock.setFixedTime` trước khi mở trang.

- [ ] **Bước 0: Kiểm sớm công cụ** (trước khi viết nhiều mã): một handler MSW chạy được với `setupServer` trong Vitest 5 và với worker trong trình duyệt ở `vite preview` của bản `build:demo`. Không chạy được thì dừng và hỏi, không hạ hay đổi công nghệ.
- [ ] **Bước 1: Viết kiểm thử thất bại:**
  - `packages/api-client/test/http.test.ts` (giả `fetch`):
    - `request('POST','/x',{body:{a:1}})` gửi `X-CSRF-Token` đúng giá trị đã đặt; `GET` không gửi; `login` không gửi.
    - URL ghép đúng `http://localhost/api/v1/x`; `query` bỏ khóa `undefined`, mảng thành khóa lặp, mã hóa đúng tiếng Việt.
    - Kiểm `credentials: 'include'`, JSON và `Idempotency-Key` khi truyền khóa. Hủy bằng `signal` không gọi `onUnauthorized`.
    - 404 thân `{code:'NOT_FOUND',message:'m'}` → `ApiRequestError` `status 404`, `code 'NOT_FOUND'`. 500 thân không phải JSON → `code 'INTERNAL_ERROR'`.
    - 401 → callback `onUnauthorized` gọi đúng 1 lần; 401 của yêu cầu `authProbe` → không gọi.
    - `logout` nhận 204 → trả `undefined`.
  - `apps/web/src/mock/handlers/auth.test.ts` (MSW Node, gọi `fetch` tự đặt header): `POST /auth/login` có `Origin: https://evil.example.com` khi chưa có phiên → `403 CSRF_INVALID`; lệnh ghi khác có phiên, `Origin` lạ → `403 CSRF_INVALID`; có phiên, đúng `Origin`, thiếu token → `403 CSRF_INVALID`; không có phiên → `401 UNAUTHENTICATED`.
  - `apps/web/src/session/safe-next.test.ts` (fallback `'/viec-cua-toi'`): `'/ticket/5?status=SOLVED'` → giữ nguyên; `'//evil.example.com'`, `'https://evil.example.com'`, `'/\\evil'`, `'/x\u0000y'`, `'/dang-nhap?next=/'`, `'/x/../dang-nhap'`, `'/x/..//evil.example.com'`, `null`, `''` → `'/viec-cua-toi'`; `'/ticket/./5'` → `'/ticket/5'`.
  - `route-access.test.ts`: `landingFor` cho 5 mã `ROLE_CODES` theo W12 và mảng rỗng → `/tai-khoan`; `canEnter('/nguoi-dung', <COORD>)` = `false`; một vai trò tự tạo có `user.manage` vào được `/nguoi-dung`.
  - `SessionProvider.test.tsx`: hai phản hồi 401 cùng phiên → xóa phiên, token, cache và chuyển đúng một lần với `next`. 401 khi thăm dò không kích hoạt callback. Sau đổi vai, token cũ bị từ chối, token mới dùng được. Đăng xuất rồi tải lại → chưa đăng nhập.
  - `gen-theme.test.ts`: chạy `parseTokens` trên khối YAML mẫu đủ các nhóm W9 → `colors.primary === '#2563eb'`; YAML thiếu `colors` → ném lỗi nêu tên khóa.
  - `store.test.ts`: `save` rồi `load` trả đúng dữ liệu; `version` cũ → tạo lại; vượt 4 MiB → lỗi `MOCK_STORAGE_FULL`, `localStorage` không đổi.
  - `test/eslint-rules.test.ts` (API `ESLint` của kho, `lintText` với `filePath` của `src/pages/LoginPage.tsx` để `projectService` nhận tệp): `<p>Xin chào</p>`, `<p>{'Xin chào'}</p>`, `<TextInput label="Tên" />`, `import('./mock/x')`, `import '@vpm/api-client/demo'` trong trang thường → báo lỗi; `<p>{t('a')}</p>`, `<Box w="100%" />`, `<p>{' · '}</p>` → không lỗi. So riêng các quy tắc đang kiểm, không tính lỗi do đoạn mã mẫu thiếu khai báo.
  - `test/build-no-mock.test.ts` (chạy bằng `pnpm --filter @vpm/web test:build`, không nằm trong `pnpm test`; timeout 180 giây): dùng Vite JS API với hai `outDir` tạm riêng, build thường vào thư mục tạm và kiểm Điểm 1; build `--mode demo` thì có `mockServiceWorker.js` và chuỗi `__mock`.
  - `e2e/login.spec.ts`:
    - Trang đăng nhập có danh sách tài khoản mẫu và dòng gợi ý. Bấm "Điều phối viên Miền Bắc" → vào `/`, thấy tên người dùng.
    - `ktv.mb1` không có `next` → `/viec-cua-toi`; `nganhang.a` → `/ky-xac-nhan`.
    - Sai mật khẩu → thấy thông điệp dịch từ `INVALID_CREDENTIALS`, vẫn ở `/dang-nhap`.
    - Mở `/ticket?status=SOLVED` khi chưa đăng nhập → `/dang-nhap?next=%2Fticket%3Fstatus%3DSOLVED`; đăng nhập `dieuphoi.mb` → về đúng `/ticket?status=SOLVED`. Cùng URL nhưng đăng nhập `ktv.mb1` → về `/viec-cua-toi`.
    - `ktv.mb1` mở `/nguoi-dung` → "Không có quyền".
    - Đổi vai trò `admin` → `dieuphoi.mb` → `ktv.mb1` → `nganhang.a`: mỗi lần về đúng trang mặc định, tên người dùng đổi; bấm Back của trình duyệt không hiện dữ liệu của người trước.

    - Không cuộn ngang ở 390×844 và 1280×800.
- [ ] **Bước 2: Chạy** riêng `pnpm --filter @vpm/api-client test` và `pnpm --filter @vpm/web test` → FAIL.
- [ ] **Bước 3: Viết mã** theo Interfaces và W1–W5, W8–W13, W15. Handler `auth.ts` theo đúng `apps/api`:
  - `POST /auth/login` → `200 { user: MeDto }`; sai → `401 INVALID_CREDENTIALS`. Miễn token, vẫn kiểm `Origin`.
  - `POST /auth/logout` → `204`. `GET /me` → `MeDto`; chưa đăng nhập → `401 UNAUTHENTICATED`.
  - Yêu cầu ghi khác: chưa có phiên → `401 UNAUTHENTICATED`; có phiên mà thiếu hoặc sai `X-CSRF-Token` → `403 CSRF_INVALID`. Phiên giữ trong `mockDb`.
- [ ] **Bước 4: Viết CI.** Job `web` dùng cùng các bước checkout, pnpm và Node như `check`. Không phụ thuộc `dist/` của job khác.
  - `pnpm install --frozen-lockfile`, `pnpm --filter @vpm/web exec playwright install --with-deps chromium`.
  - `pnpm design:lint` (lệnh do Task 0 chốt); `pnpm --filter @vpm/web gen-theme && git diff --exit-code apps/web/src/theme/tokens.gen.ts`.
  - `pnpm --filter @vpm/web test:build`.
  - `pnpm --filter @vpm/web e2e`: `playwright.config.ts` có `webServer` chạy `pnpm build:demo && pnpm preview --port 4173 --strictPort`, chờ `http://localhost:4173`, timeout 180 giây, chỉ Chromium.
  - Job `check` sẵn có vẫn chạy `lint`, `typecheck`, `build`, `test` cho mọi gói.
- [ ] **Bước 5: Chạy** lệnh kiểm tra xong, `test:build` và `e2e` → PASS. Dán kết quả.
- [ ] **Bước 6:** chụp màn hình trang đăng nhập và khung trang (1280×800, 390×844), đính vào PR.
- [ ] **Bước 7: Commit**: "Dựng apps/web và api-client: khung trang, theme từ DESIGN.md, phiên, giả lập đăng nhập".

**Xong khi:** CI xanh cả job `web`.

---

### Task 2: `packages/ticket-rules`: bảng chuyển trạng thái, nút theo trạng thái, quy tắc chữ ký

Độ khó: **vừa**. Logic nhiều quy tắc nhưng thuần, kiểm thử theo bảng. Chạy song song với Task 1. Gói này làm **đủ** theo đặc tả cho bảng chuyển và nút KTV, kể cả `TEAM_LEAD` (`redispatch` không đổi trạng thái), vì máy chủ GĐ3 dùng lại; phần làm gọn của bản mẫu (thiết kế B10) chỉ ở lớp giả lập.

**Files:**
- Create: `packages/ticket-rules/{package.json,tsconfig.json,tsconfig.build.json,vitest.config.ts}`, `packages/ticket-rules/src/{index.ts,statuses.ts,actor.ts,transitions.ts,buttons.ts,signatures.ts,fields.ts}`; `packages/shared/src/ticket.ts`. Cấu hình theo K7 đợt 1.2. Phụ thuộc duy nhất `@vpm/shared` (`workspace:*`).
- Modify: `packages/shared/src/index.ts` (xuất `./ticket.js`), `pnpm-lock.yaml` qua `pnpm install`. Dùng hướng dẫn "Cấu hình chạy độc lập" của Task 1 cho gói mới, không phụ thuộc mã web hay `api-client`.
- Test: `packages/ticket-rules/test/{transitions.test.ts,buttons.test.ts,signatures.test.ts,fields.test.ts}`.

**Interfaces (Produces):**
- Ở `@vpm/shared` (`ticket.ts`): `TICKET_STATUSES` (11 mã đúng thứ tự 5.5.1), `type TicketStatus`, `SIGNATURE_STAGES = ['BEFORE_SUBMIT','AT_APPROVAL','BOTH'] as const`, `type SignatureStage`, `TICKET_SOURCES` (`EMAIL`, `MANUAL`, `APP`, `PHONE`, `SCHEDULED`, `IMPORT`), `STEP_SOURCES` (`WEB`, `APP`, `SYSTEM`), `TICKET_TYPE = { CORRECTIVE: 1, PREVENTIVE: 2 } as const` (mã số chuẩn của danh mục Loại dịch vụ, đặc tả mục 7; trường `ticket_type` là số; danh mục đầy đủ 12 mã chốt ở GĐ3).
  - `SIGNATURE_STAGES` cũng là đầu ra của đợt 1.2 Task 5 (khách hàng). Chỉ giữ **một** định nghĩa trong `@vpm/shared`: task nào gộp sau thì dùng lại hằng đã có, hợp nhất `packages/shared/src/index.ts`, không khai lần hai.
  - Các mảng mã dùng `as const`. Xuất cả `TicketSource`, `StepSource`, `TicketType` (kiểu giá trị số). Dùng trực tiếp `1` (CM) và `2` (PM) qua hằng trên, không tạo nhóm mới trong `CATALOG_GROUPS`. Xuất `FAULT_CAUSES` (`THF, TSP, TNP, NQP, TFV, OPS, CPH, ARO, TAC, CLI, EPR, OTR`), `FIELD_SOLUTION_STATUSES` (`SUSP, SWUP`) và kiểu `FaultCause`, `FieldSolutionStatus` theo mục 7.
  - `packages/ticket-rules/src/index.ts` xuất các hàm, hằng và kiểu công khai bên dưới. `actor.ts` giữ `RuleActor` và hàm xét phạm vi. `transitions.ts` giữ `RuleTicket`, `TransitionBlockReason`. `signatures.ts` giữ `RuleSign`. `ProcessField` và `TicketButton` là hợp các mã trong hai bảng tương ứng.
- Ở `@vpm/ticket-rules` (`statuses.ts`, nhập lại các mã trên): `OPEN_STATUSES` (`NEW` … `SOLVED` và `REJECTED`, theo cột Loại 5.5.1), `OVERDUE_STATUSES` (`ASSIGN` … `SOLVED` và `REJECTED`, dùng tính quá hạn FR-M5-31 và đếm việc KTV), `CLOSED_STATUSES` (`SUCCESS`, `DISCARD`), `statusGroup(s): 'OPEN'|'APPROVAL'|'CLOSED'`.
  - Giữ thứ tự `TICKET_STATUSES`. `APPROVAL` đứng riêng. `OPEN_STATUSES` có 8 mã, `OVERDUE_STATUSES` là 7 mã sau khi bỏ `NEW`. Kiểm các mảng và `statusGroup` cho cả 11 mã trong `transitions.test.ts`.
- `fields.ts`:
  - `PROCESS_FIELDS = ['problem_description','service_details','fault_cause','solution_status'] as const`; `missingProcessFields(t: Partial<Record<ProcessField, string | null>>): ProcessField[]` (chuỗi rỗng hoặc chỉ khoảng trắng là thiếu).
  - `missingCreateFields(input: { equipment_id?: number | null; station_id?: number | null; contact_name?: string | null; contact_phone?: string | null; ticket_type?: number | null; fault_description?: string | null; equipment_type?: string | null; tower?: 'LEFT'|'RIGHT' | null }, opts: { manual: boolean }): string[]` theo dòng `(tạo)` 5.5.1 và FR-M5-22: kiểm sau khi lấy trạm và loại máy từ thiết bị. Trả khóa thiếu theo thứ tự `equipment_id`, `station_id`, `ticket_type`, `fault_description`, `contact_name` (chỉ tạo tay, FR-M5-20 đánh dấu bắt buộc ở người liên hệ, số điện thoại là ô riêng), `tower`. Bỏ khoảng trắng hai đầu, `null` và `undefined` đều thiếu. `tower` bắt buộc khi `ticket_type === TICKET_TYPE.CORRECTIVE` và `equipment_type` (đổi sang chữ hoa sau khi cắt khoảng trắng) thuộc `VTM`, `CDM`, `CRS`.
- `interface RuleSign { stage: 'SOLVED'|'APPROVAL'; signer_type: 'ENG'|'CUSTOMER'; submission_no: number; invalidated_at: string | null }`.
- `interface RuleTicket { status: TicketStatus; signature_stage: SignatureStage; engineer_id: number | null; station_id: number; customer_id: number; branch_id: number | null; submission_no: number; signs: readonly RuleSign[]; tms_closed_at: string | null; missing_fields: readonly string[] }`.
  - `submission_no` bắt đầu `0`, tăng `1` mỗi lần `SOLVED → APPROVAL` (bên gọi tăng).
  - `missing_fields`: bên gọi tính bằng `missingProcessFields`. Khác rỗng thì chặn `MISSING_FIELDS` ở `SOLVING → SOLVED`, `REJECTED → SOLVED` và `SOLVED → APPROVAL` (FR-APP-04), trước khi xét chữ ký.
- `interface RuleActor { user_id: number; roles: readonly string[]; station_ids: readonly number[] | 'ALL'; led_team_engineer_ids: readonly number[]; customer_id: number | null; branch_ids: readonly number[] | 'ALL' }`. `station_ids` đã gồm trạm con (bên gọi mở rộng theo D37). Mã vai trò lạ bị bỏ qua.
- `canTransition(t: RuleTicket, actor: RuleActor, to: TicketStatus, opts?: { assignee?: { user_id: number; in_ticket_station: boolean; is_engineer: boolean }; note?: string }): { ok: true } | { ok: false; reason: TransitionBlockReason }`. `in_ticket_station` (người nhận có phạm vi trạm chứa trạm của ticket, kế thừa D37) và `is_engineer` (người nhận có vai trò `ENG` hoặc `TEAM_LEAD`) do bên gọi tính.
  - `TransitionBlockReason`: `'OUT_OF_SCOPE' | 'NOT_ALLOWED_FROM_STATUS' | 'ROLE_NOT_ALLOWED' | 'NOT_ASSIGNEE' | 'ASSIGNEE_NOT_ALLOWED' | 'MISSING_FIELDS' | 'MISSING_SIGNATURES'`, xét đúng thứ tự này.
  - `inTransitionScope(t: RuleTicket, actor: RuleActor): boolean` dùng trước khi xét cạnh. Người nội bộ theo `station_ids`. `TEAM_LEAD` thao tác trên ticket đã có KTV (ví dụ `REJECTED → ASSIGN`) thì KTV hiện tại phải là chính mình hoặc thuộc `led_team_engineer_ids`, sai → `OUT_OF_SCOPE`. `CUSTOMER_SIGNER` chỉ trong phạm vi khi ticket ở `APPROVAL`, đúng `customer_id`, (`branch_ids === 'ALL'` hoặc `branch_id` khác `null` và thuộc danh sách), kiểu ký `AT_APPROVAL`/`BOTH` (đặc tả 3.2); sai một điều → `OUT_OF_SCOPE`.
  - Chuyển sang `ASSIGN` cần `opts.assignee`: thiếu người nhận, `is_engineer = false` hoặc `in_ticket_station = false` → `ASSIGNEE_NOT_ALLOWED`; `TEAM_LEAD` chỉ giao cho người trong `led_team_engineer_ids` hoặc chính mình (D12, D38).
  - Chuyển sang `DISCARD` cần `opts.note` khác rỗng sau `trim` (D5), thiếu → `MISSING_FIELDS`.
  - Tạo ticket (`(tạo) → NEW`) kiểm bằng `missingCreateFields` và vai trò ở bên gọi; `redispatch` không thuộc hàm này.
- `allowedTransitions(t: RuleTicket, actor: RuleActor): TicketStatus[]` liệt kê đích theo thứ tự `TICKET_STATUSES`, bỏ qua dữ liệu chưa nhập (`assignee`, `note`). Vẫn kiểm mọi điều kiện trên ticket hiện tại, kể cả chữ ký. Không dùng hàm này để ẩn thao tác ký tạo ra chữ ký còn thiếu.
- Các cạnh 5.5.1 dùng chung cho hai hàm:
  - `NEW`, `REJECTED` → `ASSIGN` cho `ADMIN`, `COORD`, `TEAM_LEAD`. Từ 9 trạng thái chưa đóng → `DISCARD` cho `ADMIN`, `COORD`.
  - `ASSIGN → RECEIVING → STARTOFF → ARRIVED → SOLVING → SOLVED → APPROVAL` và `REJECTED → SOLVED` cho `ENG`, `TEAM_LEAD` được giao. Đúng vai nhưng khác người → `NOT_ASSIGNEE`. Giới hạn nhóm của `TEAM_LEAD` ở trên vẫn áp dụng nếu kiêm vai trò (3.2).
  - `APPROVAL → REJECTED` cho `COORD` hoặc `CUSTOMER_SIGNER` trong phạm vi, không đòi lý do. `APPROVAL → SUCCESS` theo bảng chữ ký dưới đây. Ngoài các cạnh này kể cả tự chuyển → `NOT_ALLOWED_FROM_STATUS`.
- `buttonsFor(t, actor): TicketButton[]`. Chỉ áp trong phạm vi trạm khi `t.engineer_id === actor.user_id` và `actor.roles` có `ENG` hoặc `TEAM_LEAD`; người khác nhận `[]`. Bảng cố định (10.3 và đoạn D13 dưới bảng), đúng thứ tự:

  | Trạng thái | Nút |
  |---|---|
  | `ASSIGN` | `RECEIVE` |
  | `RECEIVING` | `SET_OFF`, `PAUSE`, `EDIT_APPOINTMENT` |
  | `STARTOFF` | `ARRIVE`, `EDIT_APPOINTMENT` |
  | `ARRIVED` | `START`, `PAUSE`, `EDIT_APPOINTMENT` |
  | `SOLVING` | `COMPLETE`, `PAUSE`, `EDIT_APPOINTMENT`, `ADD_PART`, `TAKE_PHOTO` |
  | `SOLVED` | `SIGN`, `EDIT_TIMES`, `EDIT_APPOINTMENT`, `SUBMIT` |
  | `APPROVAL` | (không có, chỉ xem) |
  | `REJECTED` | `EDIT`, `EDIT_APPOINTMENT`, `TAKE_PHOTO`, `RESIGN`, `RECOMPLETE` |
  | `NEW`, `SUCCESS`, `DISCARD` | (không có) |

  Ở `ASSIGN`, `RECEIVING`, `STARTOFF` mà `tms_closed_at` khác `null`: thêm `CALL_BRANCH` vào cuối.
- `hasFieldSigns(t): boolean`: có chữ ký `stage = 'SOLVED'`, `invalidated_at === null` của cả `ENG` và `CUSTOMER`, **không** lọc theo `submission_no` (chữ ký hiện trường giữ qua các lần gửi lại, D7, FR-M5-92).
- `hasApprovalSign(t): boolean`: có chữ ký `stage = 'APPROVAL'`, `signer_type = 'CUSTOMER'`, `invalidated_at === null`, `submission_no === t.submission_no`.
- Điều kiện chữ ký trong `canTransition` (5.5.1):
  - `SOLVED → APPROVAL`: `BEFORE_SUBMIT`, `BOTH` cần `hasFieldSigns`; `AT_APPROVAL` không cần.
  - `APPROVAL → SUCCESS`: `BEFORE_SUBMIT` cần `hasFieldSigns`, chỉ `COORD`; `AT_APPROVAL` cần `hasApprovalSign`, chỉ `CUSTOMER_SIGNER`; `BOTH` cần cả hai, chỉ `CUSTOMER_SIGNER`.
  - Xuất `missingSignatures(t: RuleTicket, to: TicketStatus)` trả mảng các mã còn thiếu theo thứ tự `FIELD_ENG`, `FIELD_CUSTOMER`, `APPROVAL_CUSTOMER`. Chỉ kiểm hàng tương ứng khi gửi duyệt hoặc duyệt. `canTransition` và `details.missing` dùng cùng hàm.
- `invalidateSigns<T extends RuleSign>(signs: readonly T[], event: SignEvent, at: string): T[]` (trả mảng mới, giữ mọi trường bổ sung của bản ghi, không sửa đầu vào, chỉ gán `invalidated_at = at` nếu đang `null`):
  - `{ kind: 'TRANSITION', from: 'APPROVAL', to: 'REJECTED' }`: vô hiệu chữ ký `APPROVAL`, giữ `SOLVED`.
  - `{ kind: 'TRANSITION', from: 'REJECTED', to: 'ASSIGN' }`: vô hiệu cả hai loại.
  - `{ kind: 'NEW_FIELD_SIGN', signer_type }` (ký lại hiện trường ở `SOLVED`/`REJECTED`, D42): vô hiệu chữ ký `SOLVED` cũ cùng `signer_type`.
  - `SignEvent` là hợp của `{ kind: 'TRANSITION'; from: TicketStatus; to: TicketStatus }` và sự kiện ký lại ở trên (`signer_type` như `RuleSign`). Cạnh khác không đổi.

- [ ] **Bước 1: Viết kiểm thử thất bại** (dạng bảng `it.each`):
  - `transitions.test.ts`: **mỗi dòng bảng chuyển 5.5.1 có trạng thái nguồn có ít nhất một ca được và một ca bị chặn** (dòng `(tạo)` kiểm ở `fields.test.ts`). Ca bắt buộc:
    - `NEW → ASSIGN` bởi `COORD` cùng trạm, assignee trong trạm: được. `COORD` khác trạm: `OUT_OF_SCOPE`. Assignee ngoài trạm: `ASSIGNEE_NOT_ALLOWED`. `TEAM_LEAD` giao cho KTV ngoài nhóm mình: `ASSIGNEE_NOT_ALLOWED`; giao cho chính mình: được.
    - `ASSIGN → RECEIVING` bởi `ENG` không phải KTV của ticket: `NOT_ASSIGNEE`.
    - `SOLVING → SOLVED` và `REJECTED → SOLVED` khi thiếu trường: `MISSING_FIELDS`. `SOLVED → APPROVAL` đủ chữ ký nhưng thiếu `fault_cause`: `MISSING_FIELDS`.
    - `NEW → ASSIGN` với người nhận không phải KTV (`is_engineer = false`): `ASSIGNEE_NOT_ALLOWED`. `TEAM_LEAD` giao lại (`REJECTED → ASSIGN`) ticket mà KTV hiện tại thuộc nhóm khác cùng trạm, cho chính mình: `OUT_OF_SCOPE`.
    - `→ DISCARD` bởi `COORD` không có ghi chú: `MISSING_FIELDS`; có ghi chú: được.
    - `SOLVED → APPROVAL` với `BOTH` thiếu chữ ký `CUSTOMER`: `MISSING_SIGNATURES`. Với `AT_APPROVAL` không có chữ ký: được.
    - Gửi lại sau trả lại: ticket `BOTH`, chữ ký hiện trường mang `submission_no = 1`, ticket đang `submission_no = 2` → `SOLVED → APPROVAL` được.
    - `APPROVAL → SUCCESS`: `COORD` khi `BEFORE_SUBMIT`: được. `COORD` khi `BOTH`: `ROLE_NOT_ALLOWED`. `CUSTOMER_SIGNER` khi `BOTH` có đủ hai loại chữ ký: được; thiếu chữ ký `APPROVAL` lượt hiện tại (chỉ có của lượt trước): `MISSING_SIGNATURES`.
    - `CUSTOMER_SIGNER` của ngân hàng khác hoặc chi nhánh ngoài `branch_ids`: `OUT_OF_SCOPE`. Ticket không ở `APPROVAL`: `OUT_OF_SCOPE`.
    - `APPROVAL → REJECTED` bởi `CUSTOMER_SIGNER` khi `BEFORE_SUBMIT`: `OUT_OF_SCOPE`.
    - `SUCCESS → ASSIGN`: `NOT_ALLOWED_FROM_STATUS`.
    - Vai trò tự tạo `QA` duy nhất, cùng trạm: `ASSIGN → RECEIVING` và `NEW → ASSIGN` (các cạnh hợp lệ theo trạng thái) → `ROLE_NOT_ALLOWED`.
    - Dùng bảng cạnh trên làm kết quả mong đợi độc lập. Mỗi cạnh KTV thử thêm `COORD` đơn vai → `ROLE_NOT_ALLOWED`. Thử `DISCARD` đủ 9 nguồn với ghi chú và với chuỗi trắng. `allowedTransitions` cho `COORD` tại `NEW` → `['ASSIGN','DISCARD']`, tại `APPROVAL` kiểu `BOTH` → `['REJECTED','DISCARD']`. `ENG` tại `SOLVED` kiểu `BOTH` thiếu chữ ký → `[]`.
  - `buttons.test.ts`: một ca cho mỗi dòng bảng nút ở trên, so đúng mảng (đúng thứ tự). `ASSIGN` có `tms_closed_at` → thêm `CALL_BRANCH`; `ARRIVED` có `tms_closed_at` → không thêm. Người không phải KTV của ticket → `[]`.
  - `signatures.test.ts`: chữ ký đã `invalidated_at` không tính; `hasApprovalSign` bỏ chữ ký lượt cũ; `hasFieldSigns` vẫn tính chữ ký hiện trường lượt cũ; ba sự kiện `invalidateSigns` cho đúng kết quả trên mảng đầu vào dựng sẵn (có cả chữ ký `APPROVAL` lẫn `SOLVED`) và không sửa mảng đầu vào.
  - `fields.test.ts`: `missingProcessFields` với chuỗi chỉ có khoảng trắng; `missingCreateFields` cho tạo tay thiếu liên hệ, VTM sửa chữa thiếu `tower`, ATM sửa chữa không cần `tower`, thư (`manual = false`) không cần liên hệ.
    - Đầu vào rỗng khi tạo tay → `['equipment_id','station_id','ticket_type','fault_description','contact_name']`. Đủ trường, riêng `contact_name` trắng → `['contact_name']` khi tạo tay, `[]` khi từ thư. Kiểm cả CDM, CRS sửa chữa → `['tower']`, cùng máy PM → `[]`. Bốn trường xử lý trống → đủ `PROCESS_FIELDS` đúng thứ tự.
- [ ] **Bước 2: Chạy** `pnpm --filter @vpm/ticket-rules test` → FAIL.
- [ ] **Bước 3: Viết mã.** Bảng chuyển trạng thái khai dạng mảng dữ liệu (`from`, `to`, `roles`, `guard`), không dùng chuỗi `if` rải rác, để đối chiếu từng dòng với 5.5.1.
  - Ô nào của 5.5.1 ghi "[Giả định]" thì làm theo giả định đó và ghi chú `// Đặc tả 5.5.1 [Giả định]`.
  - Ô nào không rõ thì dừng và hỏi trong issue.
- [ ] **Bước 4: Chạy** lệnh kiểm tra xong → PASS.
- [ ] **Bước 5: Commit**: "ticket-rules: bảng chuyển trạng thái 5.5.1, nút theo trạng thái 10.3, quy tắc chữ ký D7".

**Xong khi:** CI xanh; PR có bảng đối chiếu "dòng 5.5.1 / dòng 10.3 → tên ca kiểm thử".

---

### Task 3: Dữ liệu tự dựng, API giả lập và thành phần dùng chung cho bản mẫu

Độ khó: **phức tạp**. Phần lớn logic của bản mẫu nằm ở đây, và sai phạm vi thì lộ dữ liệu âm thầm.

**Files:**
- Create:
  - Kiểu tạm (W7): `packages/api-client/src/tam/{customer.ts,equipment.ts,sla.ts,ticket.ts,email.ts,dashboard.ts,report.ts}`.
  - Hàm gọi API: `packages/api-client/src/endpoints/{org.ts,customers.ts,equipment.ts,sla.ts,tickets.ts,approvals.ts,emails.ts,dashboard.ts,reports.ts}`.
  - Hook: `apps/web/src/queries/{org.ts,customers.ts,equipment.ts,sla.ts,tickets.ts,approvals.ts,emails.ts,dashboard.ts,reports.ts}`.
  - Dữ liệu mẫu: `apps/web/src/mock/db/{seed.ts,rng.ts,names.ts,emails-sample.ts,selectors.ts}`.
  - Handler: `apps/web/src/mock/handlers/{scope.ts,org.ts,customers.ts,equipment.ts,sla.ts,tickets.ts,approvals.ts,emails.ts,dashboard.ts,reports.ts,rule-errors.ts}`.
  - Thành phần dùng chung (Task 4, 5, 6 cùng dùng): `apps/web/src/components/{StatusBadge.tsx,OvertimeBadge.tsx,LoadingState.tsx,EmptyState.tsx,ErrorState.tsx,SignatureView.tsx,TicketHistory.tsx,TicketLogs.tsx}`, `i18n/vi/ticket.json` (tên 11 trạng thái, tên trường ticket, nhãn nút `TicketButton`).
- Modify: `apps/web/package.json` (thêm `@vpm/ticket-rules` `workspace:*`), `packages/api-client/package.json` (thêm `zod`), `pnpm-lock.yaml`, `mock/handlers/index.ts`, `mock/handlers/mock-only.ts` và `packages/api-client/src/demo.ts` (thêm `emails/simulate`), `mock/db/store.ts` (kiểu `MockData`, version 2), `mock/db/store.test.ts` (dữ liệu mới), `i18n/vi/errors.json`, `packages/api-client/src/index.ts`, `apps/web/e2e/helpers.ts` (thêm `prepareAssignedTicket`, `demoTicketNo`).
- Test: `apps/web/src/mock/db/seed.test.ts`, `apps/web/src/mock/handlers/{org.test.ts,tickets.test.ts,signs.test.ts,scope.test.ts,emails.test.ts,dashboard.test.ts}`, `apps/web/src/components/*.test.tsx`. Handler kiểm qua `mock/node.ts` (`setupServer`) và `createHttp({ baseUrl: 'http://localhost/api/v1' })`.

**Interfaces:**
- Consumes: Task 1 (`mockDb`, `createHttp`, `server`), Task 2 (`@vpm/ticket-rules`).
- Xuất các hàm gọi và kiểu qua `@vpm/api-client`, trừ `demo.ts`. Mỗi tệp `queries/<tên>.ts` bọc `endpoints/<tên>.ts` cùng tên. Hàm gọi nhận `http: Http` trước, rồi tham số đường dẫn theo thứ tự, cuối là query hoặc thân. Lệnh tạo mới nhận thêm `idempotencyKey: string` sau thân, hook nhận khóa cùng `input` khi gọi `mutateAsync`. GET nhận thêm `signal?: AbortSignal`. Hook bỏ `http` và `signal`. `useQuery` nhận tham số đọc, `useMutation` nhận một đối tượng `{ id, input, idempotencyKey }` khi gọi `mutateAsync` (bỏ khóa không dùng, thay `input` bằng `part_id` hoặc `file_id` khi xóa).
- Tên hook lấy tên hàm viết hoa chữ đầu, thêm `use`, ví dụ `listTickets` → `useListTickets`. Khóa truy vấn gồm khu vực, tên hàm, id người dùng và toàn bộ tham số. Sau ghi thành công cập nhật chi tiết từ phản hồi, làm mới danh sách liên quan, widget và báo cáo. Riêng sau ký ngân hàng hoặc ngân hàng trả lại, ngừng truy vấn chi tiết trước khi xóa cache của ticket, chỉ làm mới danh sách.
- Dùng `number` cho id, số lượng, lượt gửi, mã số và số giờ. Dùng `string` cho văn bản, số máy (giữ số 0 đầu), số điện thoại và ngày giờ W7. Ngày bảo hành dạng `YYYY-MM-DD`. Trường chưa có (liên hệ, người nhận, mã thư, giờ chưa phát sinh, xử lý, `invalidated_at`, nhận xét, mức hài lòng, serial linh kiện, cấp module) nhận `null` ở giá trị tương ứng. `reference_no`, `tower`, `warranty_end`, `fault_level` và `due_at` cũng có thể `null`. `is_overtime` là boolean, `dup_flags` là `DupFlag[]`. Giá trị cũ, mới và ghi chú dùng `string | null`. Mảng rỗng là `[]`. Dùng `TicketStatus`, `TicketSource`, `StepSource`, `TicketType`, `SignatureStage`, `EmailState` từ `@vpm/shared`.
- Kiểu rút gọn của bản mẫu trong `tam/` (tên tệp như danh sách Files):
  - `customer.ts` xuất `CustomerItem { id, name, alias, active: boolean, signature_stage?: SignatureStage }` và `BranchItem { id, customer_id, name, address }`. Chỉ trả cột kiểu ký trên danh sách khách hàng cho người có `customer.manage` (đợt 1.2 Task 5). Kiểu ký trên biên bản là trường riêng của ticket.
  - `equipment.ts` xuất `EquipmentItem` gồm `id, serial_no, terminal_no, equipment_type, model, customer_id, customer_name, station_id, station_name, branch_id, branch_name, branch_address, warranty_end, sla_level_id`. `terminal_no` có thể `null`. Không có giá hay thông tin bí mật.
  - `sla.ts` xuất `SlaLevelItem { id, name, active: boolean, commitments: { without_part: { tat_hours: number }, with_part: null } }`. `report.ts` xuất `TicketReportRow = TicketListItem & { commit_tat_hours: number | null; qualified: null }`. Hiện "Chưa tính" khi chỉ tiêu trống.
  - `email.ts` xuất `EmailItem { id, sender, subject, received_at, state, ticket_id: number | null, ticket_no: string | null }` và `EmailDetail` thêm `body: string` (thư tự dựng dạng văn bản). `dashboard.ts` xuất `WidgetName` (5 tên dưới đây), `WidgetResult { name: WidgetName; items: WidgetItem[] }`, `WidgetItem { key: string; label: string | null; count: number; target: WidgetTarget }`. `label` chỉ chứa tên trạm hoặc mã máy từ dữ liệu. Dịch khóa nhãn ở màn. Với máy hiển thị `label`, không dịch id.
- Kiểu tạm chính (`tam/ticket.ts`), tên trường đúng đặc tả 6.5:
  - `TicketListItem`: `id`, `ticket_no`, `status`, `source`, `ticket_type`, `customer_id`, `customer_name`, `station_id`, `branch_id`, `branch_name`, `equipment_id`, `equipment_type`, `terminal_no`, `serial_no`, `engineer_id`, `engineer_name`, `tms_closed_at`, `call_in_time`, `slm_appointment_time`, `due_at`, `is_overtime`. `engineer_id` và `engineer_name` cùng trống khi chưa giao.
  - `TicketDetail` = mọi trường của `TicketListItem` (có `id`, `station_id`, `customer_id`, `branch_id`, `engineer_id`) cộng các khối 5.5.12 (TẠM: GĐ3 chốt tách hay gộp các bảng con):

    | Khối 5.5.12 | Trường |
    |---|---|
    | 1. Đầu trang | `ticket_no`, `status`, `is_overtime`, `tms_closed_at`, `signature_stage` (của khách hàng), `submission_no` |
    | 2. Thông tin cơ bản | `reference_no`, `customer_name`, `branch_name`, `branch_address`, `contact_name`, `contact_phone`, `equipment_type`, `serial_no`, `terminal_no`, `tower`, `warranty_end`, `ticket_type`, `fault_level`, `fault_description`, `call_in_time`, `slm_appointment_time`, `cit_appointment_time`, `source`, `email_message_id` |
    | 3. Thông tin xử lý | `engineer_id`, `engineer_name`, `assigned_at`, `receiving_time`, `setoff_time`, `arrive_time`, `start_time`, `completion_time`, `submitted_at`, `approved_at`, `problem_description`, `service_details`, `fault_cause`, `solution_status` |
    | 4. Tạm dừng | `pauses: []` (bản mẫu luôn rỗng, hiện trạng thái rỗng) |
    | 5. Linh kiện | `parts: { id, kind, sparepart_code, description, serial_no, qty, module_level }[]` |
    | 6. Đính kèm, chữ ký | `files: { id, kind: 'PHOTO', sample, url }[]` (kho lưu `id`, `kind` và `sample`, không lưu `url`, handler ánh xạ ra `url`; màn hình chỉ dùng `url`), `signs: { id, stage, signer_type, submission_no, signer_name, signer_phone, signer_position, path_d, signed_at, invalidated_at }[]` |
    | 7. Duyệt | `satisfaction`, `customer_review_comment`, `review_comment` |
    | 8. Lịch sử cùng máy | `history: { id, ticket_no, reference_no, tower, call_in_time, status, fault_description, fault_cause, solution_status, parts, engineer_name, dup_flags }[]` (FR-M5-112, lấy 10 ticket gần nhất khác ticket đang mở, cùng máy trong trạm, giảm theo `call_in_time` rồi `id`. KTV thấy lịch sử rút gọn kể cả việc người khác, không kèm link mở ngoài quyền) |
    | 9. Nhật ký | `steps: { status, at, user_id, user_name, source, note }[]`, `log: { field, old_value, new_value, user_id, user_name, source, at }[]`, `appointments: []`, `notes: []` (hai mục cuối luôn rỗng trong bản mẫu) |
    | 10. SLA | `sla: null` (bản mẫu chưa có kết quả SLA, hiện trạng thái rỗng) |

  - `BankTicketView`: kiểu riêng cho `CUSTOMER_SIGNER`, chỉ gồm `id`, khối 1 (bỏ `tms_closed_at`), khối 2 (bỏ `reference_no`, `source`, `email_message_id`), khối 3 bỏ giờ giao việc, khối 5, khối 6 (chữ ký chỉ `stage = 'SOLVED'` còn hiệu lực), và `satisfaction`, `customer_review_comment`. Không có `review_comment`, `steps`, `log`, `history`.
  - `BankTicketListItem` chỉ lấy `id, ticket_no, status, branch_name, terminal_no, serial_no, call_in_time` từ `BankTicketView`. Dựng cả hai bằng cách liệt kê khóa cho phép, không trải toàn bộ ticket. Không dùng `TicketListItem` cho danh sách ngân hàng.
  - `due_at` (TẠM, B10): giả lập tính = gốc + `commit_tat_hours` giờ (không xét lịch làm việc); gốc là `slm_appointment_time`, không có thì `receiving_time` (đặc tả 5.6 quy tắc 2 và 6); không có cả hai, hoặc ticket không phải sửa chữa (`ticket_type !== TICKET_TYPE.CORRECTIVE`), thì `null`. `is_overtime` = `due_at` khác `null`, trạng thái thuộc `OVERDUE_STATUSES` và giờ hiện tại quá `due_at`. `mock/db/selectors.ts` xuất `getDeadline(ticket, now: Date)`. Tính lại khi đọc, không lưu cờ. Màn hình chỉ đọc hai trường này.
- Produces (endpoint giả lập, W5; quyền và phạm vi theo W6):
  - **Tổ chức (`org.ts`):** `listStations` → `StationDto[]` (chỉ nội bộ, trạm trong phạm vi), `listCandidates` (query `{ station_id }`) → `TeamCandidateDto[]` (`team.manage`, trạm ngoài phạm vi hoặc không có → 404, mọi người nội bộ có phạm vi chứa trạm, kể cả người không phải KTV). Cả hai sắp `id` tăng. `listUsers` → `Page<UserDto>` (`user.manage`, `listUsersQuerySchema`). `listCatalog` (tham số `group, query`) → `CatalogItemDto[]` (đã đăng nhập, `listCatalogQuerySchema`, nhóm lạ → 404, sắp `sort` rồi `id`). Đường dẫn W5. Lọc như `teams.service.ts`, `users.service.ts`, `stations.service.ts` và `core/catalog.service.ts`.
  - **Khách hàng, thiết bị, SLA:** `listCustomers` → `GET /customers` (`customer.view`, `q` tìm tên hoặc bí danh, `active`), `listEquipment` → `GET /equipment` (`equipment.view`, trong trạm, lọc `serial_no`, `terminal_no`, `customer_id`, `station_id`, sắp `serial_no`). Trả `Page<CustomerItem>` và `Page<EquipmentItem>`. `listBranches` → `GET /customers/{id}/branches` (`customer.view`, `BranchItem[]`), `listSlaLevels` → `GET /sla/levels` (`sla.manage`, `SlaLevelItem[]`).
  - **Ticket, đọc:**
    - `listTickets` cho nội bộ và `listBankTickets` cho người ký → `GET /tickets` (`Page<TicketListItem>` cho nội bộ, `Page<BankTicketListItem>` cho người ký): lọc `status` (lặp khóa), `station_id`, `customer_id`, `equipment_id`, `engineer_id`, `ticket_type`, `q` (mã ticket, terminal, serial), `overtime=true|false`, `call_in_from`, `call_in_to`; `page`, `page_size` (mặc định 50, tối đa 200); sắp `call_in_time` giảm dần.
      - `TicketQuery` gồm các khóa trên, đều tùy chọn. `status` là `TicketStatus[]`, `overtime` là boolean. Đọc `status` bằng `getAll`, các trạng thái nối HOẶC, các nhóm lọc nối VÀ. Không có `overtime` thì bỏ lọc, chuỗi `false` lọc `is_overtime === false`. Mã tìm theo chuỗi con, bỏ khoảng trắng hai đầu, không phân biệt hoa thường. Khoảng giờ ISO gồm cả hai đầu. Trùng giờ sắp `id` giảm. Sai kiểu, mã lạ, trang hoặc cỡ trang sai → 400. Mọi `Page` dùng `pageQuerySchema`, đếm sau lọc, trước cắt trang.
    - `getTicket` → `GET /tickets/{id}` → `TicketDetail` (`getBankTicket` gọi cùng URL cho người ký, nhận `BankTicketView`). `log` hiển thị dạng `<Trường> FROM '<cũ>' CHANGE_TO '<mới>'`.
  - **Ticket, ghi** (người thao tác web ghi `source: 'WEB'`, màn KTV ghi `'APP'`, đây là nguồn nhật ký, không thay `ticket.source`):
    - `tickets.ts` xuất lần lượt `createTicket`, `assignTicket`, `transitionTicket`, `updateTicket`, `addPart`, `deletePart`, `addPhoto`, `deletePhoto`, `signField`. `approvals.ts` xuất `signBank` (cùng URL ký), `approveTicket`, `saveReviewComment`, `rejectTicket`, `rejectBankTicket` (cùng URL trả lại). Trả `TicketDetail` cho nội bộ, `BankTicketView` cho ngân hàng. Xóa ảnh hoặc linh kiện trả chi tiết đã cập nhật. Tạo ticket, thêm linh kiện, ảnh, chữ ký → 201, các lệnh còn lại → 200 với JSON (trừ logout).
    - Từng thân ghi có schema zod chặt trong `tam/ticket.ts`. Đặt tên theo hàm, thêm `Schema`, kiểu suy ra viết hoa chữ đầu và thêm `Input`. Id nguyên dương, ô tùy chọn rỗng lưu `null`. Lỗi 400 trả `details.issues` có `path: [tên_trường]` và `code`, không kèm giá trị nhập. Không nhận trường nội bộ từ màn.
    - Các lệnh trả 201 gửi `Idempotency-Key` (9.1), thiếu khóa → 400. Sinh một lần bằng `crypto.randomUUID()` cho một lần bấm, dùng lại khi thử lại cùng yêu cầu. Sau kiểm phiên và phạm vi, cùng người, đường dẫn, khóa và nội dung thì trả chi tiết hiện tại của ticket với mã thành công cũ, không tạo thêm bản ghi. Chỉ lưu khóa, mã băm của thân và id ticket, tránh nhân bản dữ liệu. Dùng lại khóa với thân khác → 409. Không bỏ qua phạm vi hiện tại khi đọc lại. Xóa dữ liệu chống trùng khi reset.
    - `POST /tickets { equipment_id, contact_name, contact_phone?, ticket_type, fault_description, tower?, source }` (`COORD`, `ADMIN`): tạo tay, `source = 'MANUAL'`, hoặc `'PHONE'` khi đánh dấu "Chi nhánh gọi điện báo". Bắt buộc theo FR-M5-22: thiết bị, liên hệ, loại dịch vụ, mô tả lỗi; chỉ nhận hai nguồn trên. Sao chép thông tin máy, trạm, khách hàng, chi nhánh, bảo hành và giờ cam kết từ máy trong phạm vi (id hợp lệ nhưng không có máy hoặc ngoài trạm → 404). `tower` (`LEFT`/`RIGHT`) bắt buộc khi là sửa chữa (`Corrective Maintenance`) của VTM, CDM, CRS. Thiếu → `400 VALIDATION_FAILED` có `details.issues` theo trường. `ticket_no` dạng `TyyyymmddNNNN` theo ngày `created_at` giờ `+07:00` (D44). Lấy số lớn nhất trong ngày trên cả ba trạm cộng 1, bắt đầu `0001`. `call_in_time = created_at`. Một dòng `NEW`, `submission_no = 0`.
    - `POST /tickets/{id}/assign { engineer_id }`: `ADMIN`, `COORD`, chỉ từ `NEW` (nguồn khác → 409, thiết kế B10); kiểm qua `canTransition(..., 'ASSIGN', { assignee })`.
    - `POST /tickets/{id}/transition { to, note? }`: Chỉ KTV được giao. `to` chỉ nhận `RECEIVING`, `STARTOFF`, `ARRIVED`, `SOLVING`, `SOLVED`, `APPROVAL`. Đích khác → 400. Cạnh sai tới đích hợp lệ → 409. Gửi duyệt tăng `submission_no`.
    - **Quyền sửa của KTV trong bản mẫu:** KTV của ticket sửa 4 trường xử lý, linh kiện, thêm/xóa ảnh chỉ ở `SOLVING` và `REJECTED` (đặc tả 5.5.1 bảng quyền sửa); trạng thái khác → `409 CONFLICT`. Người có quyền đọc nhưng không được sửa → `403 FORBIDDEN`. KTV khác ngoài phạm vi → 404.
    - `PUT /tickets/{id}`: gửi đủ 4 khóa `PROCESS_FIELDS`, cho phép `null` khi chưa hoàn tất. Hai mã theo `FAULT_CAUSES` và `FIELD_SOLUTION_STATUSES`; ghi `log` cho mỗi trường đổi.
    - `POST /tickets/{id}/parts { kind: 'FAULTY'|'REPLACE', sparepart_code, description, serial_no?, qty, module_level? }` (`qty` nguyên dương, `module_level` dạng chuỗi), `DELETE /tickets/{id}/parts/{part_id}`.
    - `POST /tickets/{id}/files { kind: 'PHOTO', sample: 'anh-1'|'anh-2'|'anh-3'|'anh-4' }`, `DELETE /tickets/{id}/files/{file_id}`; mỗi ảnh mẫu gắn tối đa 1 lần mỗi ticket. Gắn trùng → `409 CONFLICT`, `details.field = 'sample'`. Xóa id con không thuộc ticket → 404. Chỉ trong handler ánh xạ `sample` đã kiểm sang `/mau/<sample>.webp`.
    - `POST /tickets/{id}/signs`: thân `{ stage, signer_type, signer_name?, signer_phone?, signer_position?, path_d, satisfaction?, customer_review_comment? }`. `stage = 'SOLVED'` (KTV, ở `SOLVED`/`REJECTED`): gọi `invalidateSigns(NEW_FIELD_SIGN)` trên chữ ký cũ rồi nối chữ ký mới. `stage = 'APPROVAL'` (`CUSTOMER_SIGNER`): dựng bản nháp `{ ...ticket, signs: [...signs, newSign] }`, gọi `canTransition(nháp, actor, 'SUCCESS')`; được thì lưu chữ ký, `satisfaction` tùy chọn (1–5), `customer_review_comment`, chuyển `SUCCESS` và thêm `steps` trong cùng một lần ghi, trả `BankTicketView` đã `SUCCESS` (màn không gọi lại `GET /tickets/{id}`, vì sau `SUCCESS` người ký không còn thấy ticket); bị chặn thì không lưu gì.
      - Kiểm `path_d` theo W14. Kiểu `AT_APPROVAL` trong mẫu không ký hiện trường (B5), gửi yêu cầu này → 409. Chữ ký hiện trường sai trạng thái → 409. Với `SOLVED`, chỉ KTV được giao, `ENG` lấy tên từ phiên, `CUSTOMER` nhập tên và chức danh, điện thoại nếu có (FR-M5-81). Với `APPROVAL` chỉ nhận `CUSTOMER`, có tên, chức vụ và điện thoại mẫu. Chỉ chữ ký này nhận mức hài lòng, nhận xét khách. Sai tổ hợp trường → 400. Cả hai lưu `submission_no` hiện tại. Ký hiện trường không thêm bước, không sửa các mốc giờ.
    - `POST /tickets/{id}/approve { satisfaction, customer_review_comment?, review_comment? }`: `COORD`, chỉ `BEFORE_SUBMIT` → `SUCCESS`. Mức hài lòng theo mục 7 từ 1 (rất tốt) đến 5 (thất vọng), 4 là kém.
    - `PUT /tickets/{id}/review-comment { review_comment }`: `COORD`, ở `APPROVAL`, không đổi trạng thái (FR-M5-91).
    - `POST /tickets/{id}/reject { comment? }`: `COORD` (mọi kiểu ký) hoặc `CUSTOMER_SIGNER` (`AT_APPROVAL`/`BOTH`) → `REJECTED`; nếu có lý do thì lưu vào `steps.note` và `review_comment` (COORD) hoặc `customer_review_comment` (ngân hàng); gọi `invalidateSigns(APPROVAL → REJECTED)`.
  - **Việc và duyệt:** `tickets.ts` xuất `listMyTickets` → `GET /me/tickets` (KTV: ticket mở được giao cho mình, gồm `REJECTED`); `approvals.ts` xuất `listApprovals` và `listBankApprovals` → `GET /approvals` (`COORD`: `APPROVAL` trong trạm mình; `CUSTOMER_SIGNER`: `APPROVAL` của ngân hàng và chi nhánh mình, kiểu ký `AT_APPROVAL`/`BOTH`).
    - Trả `Page<TicketListItem>` cho nội bộ, `Page<BankTicketListItem>` cho người ký. Việc của tôi dùng `OPEN_STATUSES`, không gồm `APPROVAL`. Sau gửi KTV vẫn xem chi tiết đã giao. Trong mẫu chỉ tạo hẹn SLM, xếp tăng theo `slm_appointment_time ?? call_in_time` rồi `call_in_time`, `id`. Đây là cách hiển thị tạm trong khi chờ W-Q4. Danh sách duyệt xếp như `GET /tickets`.
  - **Email:** `listEmails` → `GET /emails?state=` (`Page<EmailItem>`, `state` đơn tùy chọn, `received_at` rồi `id` giảm), `getEmail` → `GET /emails/{id}` (`EmailDetail`). Thư có `station_id` trong kho mẫu kể cả khi chưa có ticket.
  - **Trang chủ:** `getWidget` → `GET /dashboard/widgets/{name}` cho `today`, `todo`, `by_station_status`, `email_queue`, `top_faulty_equipment`. Mỗi số liệu trả kèm `target: WidgetTarget`, `WidgetTarget = { path: '/ticket' | '/hop-thu'; query: Record<string, string | string[]> }` để màn mở đúng danh sách; tổng của danh sách đó bằng đúng số hiển thị. `top_faulty_equipment` chỉ đếm ticket sửa chữa (`ticket_type = 1`, đặc tả 5.9 FR-M9-07), `target.query` có `equipment_id` và `ticket_type`. `email_queue` mở `/hop-thu?state=…`.
    - `today` dùng `call_in_from`, `call_in_to` từ 00:00:00 đến 23:59:59 hôm nay `+07:00`. Ba số mẫu có nhãn đúng bộ lọc là "Hoàn thành" (`SUCCESS`), "Đang mở chưa quá hạn" (`OPEN_STATUSES`, `overtime=false`), "Đang mở quá hạn" (`OPEN_STATUSES`, `overtime=true`). Chưa suy ra tổng "Đã xong" (W-Q2).
    - `todo` có "Mới tạo" (`status=NEW`), "Chờ duyệt" (`status=APPROVAL`) và "Quá hạn" (chỉ `overtime=true`). `by_station_status` có một ô cho mỗi cặp `station_id` và `status` trong phạm vi, gồm cả số 0. `email_queue` đếm riêng `HANG_DOI_TAY`, `CHO_XAC_NHAN`.
    - `top_faulty_equipment` lấy tối đa 5 máy có CM trong 30 ngày lịch gồm hôm nay, giảm theo số ticket, cùng số thì `equipment_id` tăng. Gửi kèm hai biên giờ. `key` của 5 widget theo thứ tự trên dùng `SUCCESS/OPEN_ON_TIME/OPEN_OVERDUE`, `NEW/APPROVAL/OVERDUE`, mã trạng thái, mã thư, id máy dạng chuỗi. Tính `count` bằng cùng bộ lọc với danh sách đích.
  - **Báo cáo:** `listTicketReports` → `GET /reports/tickets` (`Page<TicketReportRow>`, lọc `call_in_from`, `call_in_to`, `station_id`).
  - **Chỉ cho bản mẫu:** `simulateEmail(http)` → `POST /__mock/emails/simulate` → tạo 1 thư và 1 ticket `NEW` của Ngân hàng A, Miền Bắc: thư `state = 'DA_TAO_TICKET'`, `email.ticket_id` ↔ `ticket.email_message_id`, ticket `source = 'EMAIL'`, dòng `steps` `NEW` có `source: 'SYSTEM'`, `user_id: null`. Dùng máy VTM đã chốt trong seed, `ticket_type = 1`, `tower = LEFT`, `fault_level = 3`, `call_in_time = received_at`, mã sự cố mới mỗi lần. Trả `200 { email_id, ticket_id, ticket_no }`.
- Quy tắc giả lập:
  - Phạm vi (đọc trước mọi thao tác, W6): `ADMIN` mọi trạm; `COORD` trạm mình; `ENG` ticket được giao cho mình trong trạm; `CUSTOMER_SIGNER` theo `inTransitionScope` (Task 2); ngoài phạm vi → `404`. Danh sách lọc phạm vi **trước** khi đếm `total`. Mọi phản hồi chi tiết cho người ký ngân hàng (đọc, sau ký, sau trả lại) dùng `BankTicketView`.
  - `handlers/scope.ts` dựng `RuleActor` từ tài khoản và `RuleTicket` từ chi tiết, `missing_fields = missingProcessFields(ticket)`. Đọc `signature_stage` từ cấu hình khách hàng khi dựng ticket. `led_team_engineer_ids = []` trong mẫu. Nội bộ dùng `stations.all` hoặc `stations.ids`. Người ký dùng `branch_ids`, rỗng chuyển thành `'ALL'`.
  - `ADMIN` và `COORD` được xem thư, mô phỏng thư, xem báo cáo và widget, đều lọc theo trạm. W11 cho mọi phiên mẫu đổi vai hoặc reset. Kiểm quyền với bản ghi theo W6, không trả dữ liệu ngoài phạm vi. Chỉ trả các trường dành cho ngân hàng ở mọi đường đọc của người ký, kể cả `GET /tickets`. Không gọi lại kiểm tra phạm vi trên trạng thái đích khi trả kết quả ký hoặc trả lại.
  - Với ticket đã đọc được, kiểm quyền endpoint trước trạng thái. Thiếu quyền endpoint (ví dụ `ENG` gọi `assign` trên ticket của mình) → `403 FORBIDDEN`. Vai trò đúng endpoint nhưng bị chặn theo kiểu ký hoặc trạng thái thì trả lỗi W6.
  - Tạo tay kiểm vai trò, tạo từ thư do hệ thống. Cả hai gọi `missingCreateFields`. Sau khi kiểm giới hạn B10, mọi chuyển trạng thái trong mẫu đều gọi `canTransition`; đổi lý do bị chặn theo W6.
  - Mỗi lần đổi trạng thái thêm một dòng `steps` (`status`, `at`, `user_id`, `source`, `note`).
  - Gán giờ tại bước `ASSIGN → assigned_at`, `RECEIVING → receiving_time`, `STARTOFF → setoff_time`, `ARRIVED → arrive_time`, `SOLVING → start_time`, `SOLVED` lần đầu → `completion_time`, `APPROVAL → submitted_at`, `SUCCESS → approved_at`. Trả lại lấy giờ ở `steps.at`. Hoàn tất lại giữ `completion_time`. Cùng giây vẫn giữ thứ tự thêm bước. Hệ thống có `user_id = user_name = null`.
  - Mỗi lệnh ghi ticket lưu thay đổi và `log` trong một `mockDb.save`. Mỗi trường đổi một dòng. Thêm, xóa linh kiện hoặc ảnh ghi loại và mã, ký ghi loại và id, không ghi đường nét. Nhận xét nội bộ không chép sang trường khách. Bị chặn thì dữ liệu, nhật ký và các mốc không đổi. `MOCK_STORAGE_FULL` → 413 cùng mã, dịch ở `errors.json`.
- Thành phần dùng chung nhận props `StatusBadge({ status })`, `OvertimeBadge({ is_overtime })` (false → không hiện), `LoadingState({ rows })`, `EmptyState({ message, onClear? })`, `ErrorState({ error, onRetry })`, `SignatureView({ path_d })` (`viewBox="0 0 600 240"`), `TicketHistory({ history })`, `TicketLogs({ steps, log, appointments, notes })`. Lấy kiểu dữ liệu từ `TicketDetail`, `rows: number`, `message: string`, `error: unknown`, callback không tham số. Dịch trạng thái theo thứ tự Task 2 là "Mới tạo", "Đã giao", "Đã nhận", "Đang đi", "Đã đến", "Đang xử lý", "Đã xử lý", "Chờ duyệt", "Bị trả lại", "Hoàn thành", "Đã hủy".
- Dữ liệu mẫu (W8, thiết kế B6):
  - 3 trạm; 3 ngân hàng A (`BOTH`), B (`BEFORE_SUBMIT`), C (`AT_APPROVAL`), mỗi ngân hàng 20 chi nhánh.
  - 60 máy ATM, CDM, VTM, CRS (20 máy mỗi trạm, đủ bốn dòng, `equipment_type` là dòng máy trong mẫu theo FR-M5-22, chờ Q1 đợt 1.2 cho máy thật) với model tự đặt (không dùng tên model thật của hãng).
  - `seed.ts` xuất `seedData(seeded_at: string): MockData` (phiên `null`, `reset` ghép lại phiên hiện có trước khi lưu), dùng hạt W8, không đọc đồng hồ trong hàm. `MockData` thêm `users, stations, catalogs, customers, branches, equipment, slaLevels, tickets, emails` và dữ liệu chống trùng. Dùng lại tài khoản Task 1, thêm 13 KTV chỉ để giao việc, đủ 5 KTV mỗi trạm. Chỉ 5 tài khoản `MOCK_ACCOUNTS` đăng nhập được.
  - 45 ticket trong 30 ngày, 20 thư. Bốn mức SLA A–D, dùng số giờ TAT tự dựng 4, 6, 8, 12, không coi là cam kết thật. Có thư chờ cả hai trạng thái ở Bắc và thư ở Nam. Có ticket ngoài Bắc. `DEMO_EQUIPMENT.A_VTM = 1` là máy VTM ở Bắc của A, `serial_no = 'VTM-001'`, `terminal_no = '0001'`. Dùng cho mô phỏng và kiểm tạo tay.
  - **Bảo đảm ở Miền Bắc** (mỗi ticket dưới đây có id cố định trong `seed.ts`, hằng `DEMO_TICKETS` ánh xạ 6 tên dưới đây lần lượt tới id 1–6, để kiểm thử gọi đúng):
    - `A_APPROVAL_1` (Ngân hàng A, `APPROVAL`, KTV `ktv.mb1`, đủ chữ ký hiện trường): dùng cho ca ngân hàng ký.
    - `A_APPROVAL_2` (Ngân hàng A, `APPROVAL`, KTV `ktv.mb2`, đủ chữ ký hiện trường): dùng cho ca ngân hàng trả lại rồi KTV gửi lại.
    - `B_APPROVAL` (Ngân hàng B, `APPROVAL`, KTV `ktv.mb1`, đủ chữ ký hiện trường): ca điều phối viên duyệt.
    - `C_APPROVAL` (Ngân hàng C, `APPROVAL`, KTV `ktv.mb2`): không có người ký C nên ticket dừng ở chờ ký; điều phối viên vẫn nhận xét, trả lại được.
    - `REJECTED_1` (A, `ktv.mb2`, đủ ký hiện trường), `NEW_FROM_EMAIL` (A, từ thư). Các ca đã gửi đều đủ 4 trường, `submission_no = 1`. Dựng đúng các bước đã qua.
    - Mỗi KTV mẫu có ít nhất 1 việc ở `ASSIGN` … `SOLVING`; ít nhất 3 ticket quá hạn và 2 ticket mở chưa quá hạn có giờ gọi vào cùng ngày ở mốc kiểm thử cố định; ít nhất 6 ticket `SOLVED`; máy `VTM-001` có cả CM và PM trong kỳ, nằm trong 5 máy đầu của widget. Hai việc của `ktv.mb1` có hẹn khác nhau và hai việc của `ktv.mb2` không hẹn, khác giờ gọi vào.
    - Có ticket `SOLVING` của A và ticket chưa đến nơi có `tms_closed_at`. Xếp mốc theo thời gian lùi từ `seeded_at`, không đặt giờ tương lai để đủ số liệu hôm nay. Tính "hôm nay" theo lúc đọc. Không tự xóa dữ liệu đã lưu khi qua ngày.

- [ ] **Bước 1: Viết kiểm thử thất bại:**
  - `seed.test.ts` (truyền `seeded_at` và đồng hồ cố định theo Task 1):
    - Cùng `seed` và `seeded_at` cho cùng dữ liệu. Dùng giờ cố định cho cả `created_at`, `updated_at` của người dùng mẫu. Không đưa token ngẫu nhiên hoặc mật khẩu vào seed.
    - Mọi `ticket_no` duy nhất, khớp `/^T\d{12}$/`.
    - Mọi trường số điện thoại khớp `/^09xx xxx \d{3}$/`; mọi chuỗi chứa `@` đều là email đuôi `@example.com`.
    - Đủ 10 trạng thái ngoài `DISCARD`, có thể thêm `DISCARD`. Đủ các ca "Bảo đảm ở Miền Bắc".
  - `org.test.ts`: `admin` thấy 3 trạm, 18 người dùng, 60 máy, 3 khách có kiểu ký, 4 mức SLA. `dieuphoi.mb` thấy 1 trạm, 20 máy, 3 khách không có cột kiểu ký, ứng viên sau lọc có 5 KTV. Hỏi ứng viên trạm Nam → 404. `nganhang.a` đọc trạm → 403, đọc danh mục hợp lệ → 200, nhóm lạ → 404.
  - `tickets.test.ts`:
    - Luồng `BOTH` đi `NEW → ASSIGN → RECEIVING → STARTOFF → ARRIVED → SOLVING → SOLVED → APPROVAL → SUCCESS` bằng đúng vai trò; `steps` có đúng 9 dòng.
    - Hoàn tất khi thiếu trường → `422 MISSING_FIELDS`, `details.fields` đúng `PROCESS_FIELDS` nếu chưa nhập gì. Gửi duyệt khi thiếu chữ ký → `422 MISSING_SIGNATURES`, `details.missing = ['FIELD_ENG','FIELD_CUSTOMER']` khi chưa ký `BOTH`.
    - `COORD` gọi `approve` trên ticket `BOTH` → `403 FORBIDDEN` (`details.reason = 'ROLE_NOT_ALLOWED'`). `COORD` ghi nhận xét nội bộ → vẫn `APPROVAL`.
    - `ENG` gọi `assign` trên ticket đang giao cho chính mình → `403 FORBIDDEN`. Với người có quyền, `ASSIGN → SOLVED` → `409 CONFLICT`, `details.status = 'ASSIGN'`. `REJECTED → ASSIGN` qua API mẫu → 409 dù gói quy tắc cho phép.
    - Tạo tay: thiếu liên hệ → `400`; VTM sửa chữa thiếu `tower` → `400`; đủ → `source = 'MANUAL'`, trạm lấy từ thiết bị.
    - Tạo `PHONE` hai lần cùng khóa → một ticket, một bước, cùng id. Chuyển đồng hồ qua 00:00 ngày 15/12 giờ Việt Nam → mã đầu ngày `T202612150001`. Mô tả chứa chuỗi 10 chữ số hoặc email sai miền (ghép chuỗi trong kiểm thử) → 400, không ghi.
    - TAT 4 giờ, CM `SOLVING`, nhận 08:00, hẹn SLM 09:00 → hạn 13:00 cùng ngày. Đúng hạn → false, sau 1 giây → true. Bỏ hẹn → 12:00. Bỏ cả hai giờ hoặc đổi sang PM → `null`, false. `APPROVAL` sau hạn → false.
    - Thêm rồi xóa một linh kiện → đủ hai dòng log. Ký hiện trường và lưu nhận xét không thêm bước. Các lệnh bị chặn giữ nguyên dữ liệu.
    - Gắn `anh-1` và `anh-2` → `files` có 2 ảnh khác nhau; xóa `anh-1` → còn 1. KTV sửa trường xử lý khi ticket ở `APPROVAL` → `409 CONFLICT`.
    - `GET /tickets?overtime=false&status=…` chỉ trả ticket chưa quá hạn; lọc `equipment_id` + `ticket_type` của máy có cả CM và PM chỉ trả ticket CM.
    - `GET /me/tickets` trả đúng hai cặp việc theo thứ tự W-Q4. `GET /tickets?page_size=201` → 400. Kiểm trang 2 cỡ 5 của `SOLVED` còn ít nhất 1 dòng ở Bắc.
  - `signs.test.ts`:
    - Ngân hàng ký `A_APPROVAL_1` → `SUCCESS`, trả `BankTicketView` trạng thái `SUCCESS`; `COORD` đọc ticket đó thấy `steps` có dòng `SUCCESS`.
    - `COORD` ghi nhận xét nội bộ trên `A_APPROVAL_2`, ngân hàng trả lại kèm nhận xét → `REJECTED`, chữ ký hiện trường còn hiệu lực. KTV sửa, hoàn tất lại, gửi lại **không ký lại** → `APPROVAL`, `submission_no` tăng. Ngân hàng đọc lại: không có `review_comment` hay nhận xét nội bộ ở đâu trong phản hồi. Ngân hàng ký → `SUCCESS`.
    - KTV ký lại hiện trường ở `REJECTED` → chữ ký cũ cùng loại bị vô hiệu.
    - Chữ ký `path_d` chứa `<script>` → `400`, không lưu gì. Chuỗi rỗng, chỉ có `M` hoặc dài 20.001 ký tự → 400. Bỏ chữ ký hiện trường `ENG` của `A_APPROVAL_1` trong ca riêng rồi cho ngân hàng ký → 422, không thêm chữ ký hay bước.
    - Ngân hàng B: `COORD` duyệt kèm `satisfaction = 4` → `SUCCESS`, lưu mức hài lòng.
    - `COORD` trả lại `C_APPROVAL` không có lý do → `REJECTED`, `steps` cuối có `note = null`. Ngân hàng ký `A_APPROVAL_1` không gửi mức hài lòng → `SUCCESS`, `satisfaction = null`.
  - `scope.test.ts`: điều phối viên Miền Bắc gọi ticket Miền Nam → `404`; `ktv.mb1` gọi ticket giao cho `ktv.mb2` → `404`; `nganhang.a` gọi `B_APPROVAL` → `404`; trong kiểm thử đổi cấu hình Ngân hàng A sang `BEFORE_SUBMIT` rồi `nganhang.a` gọi `reject` trên `A_APPROVAL_1` (đúng ngân hàng, đúng chi nhánh) → `404`; `nganhang.a` gọi ticket Ngân hàng A đang `SOLVING` → `404`; một người ký Ngân hàng A chỉ được một chi nhánh (tạo ngay trong kiểm thử) gọi ticket chi nhánh khác → `404`; `GET /tickets` của `COORD` có `total` chỉ đếm Miền Bắc; `COORD` gọi `GET /users` → `403`, gọi `GET /teams/candidates?station_id=<Miền Bắc>` → `200`.
    - Với cùng ticket của A, kiểm danh sách `/approvals` và `/tickets`, chi tiết, phản hồi trả lại và ký theo đúng tập khóa cho phép. Sau ký hoặc trả lại, `GET /tickets/{id}` của người ký → 404. KTV khác trạm không đọc được chi tiết. `ENG` gọi `assign` trên `NEW` chưa giao → 404 trước khi xét quyền.
  - `emails.test.ts`: `simulate` tạo đúng 1 ticket `NEW`, hai chiều liên kết thư ↔ ticket đúng; `reset` đưa về dữ liệu ban đầu và giữ người đang đăng nhập.
  - `dashboard.test.ts`: cố định đồng hồ, với mỗi số của cả 5 widget, gọi endpoint ứng với `target.path` (`/ticket` → `GET /tickets`, `/hop-thu` → `GET /emails`) bằng đủ `target.query` → `total` bằng số hiển thị.
    - Tự đếm trên seed để so cả trường hợp sai bộ lọc nhưng cùng tổng. Ô quá hạn có ít nhất 3 ticket. Kiểm `overtime=false`, biên ngày `+07:00`, loại PM của máy có cả hai loại và thư ngoài trạm đều lọc đúng.
  - `StatusBadge.test.tsx`: 11 trạng thái hiện đúng tên tiếng Việt; `OvertimeBadge` có biểu tượng và chữ.
  - `e2e/helpers.ts` thêm `prepareAssignedTicket(page, { engineer: 'ktv.mb1' | 'ktv.mb2' }): Promise<string>`: đăng nhập `dieuphoi.mb`, gọi `resetDemo(page)` rồi gửi lệnh mô phỏng và giao việc bằng `fetch` trong `page.evaluate` trên trang đã chạy MSW, trả `ticket_no`. Task 5 dùng hàm này để không phụ thuộc màn của Task 4.
    - Lấy token như Task 1. Dùng `GET /teams/candidates?station_id=1` tìm `id` theo `username`. Kiểm mã HTTP từng bước. Thêm `demoTicketNo(page, key: keyof typeof DEMO_TICKETS): Promise<string>` tra `ticket_no` theo id cố định (`DEMO_TICKETS`) qua `GET /tickets/{id}` trong trang có quyền. Tệp e2e chỉ dùng các hằng thuần hoặc truyền id, không nhập module khởi động web.
    - Để chụp ảnh rỗng và lỗi, trong ca riêng dùng `page.evaluate` sau đăng nhập, sửa bản sao dữ liệu mẫu W8 rồi tải lại. Cho `tickets = []` để chụp danh sách rỗng. Để chụp lỗi chi tiết mở id không tồn tại. Không thêm handler thử nghiệm vào bản build.
- [ ] **Bước 2: Chạy** → FAIL.
- [ ] **Bước 3: Viết mã** theo Interfaces.
- [ ] **Bước 4: Chạy** lệnh kiểm tra xong → PASS.
- [ ] **Bước 5: Commit**: "Bản mẫu: dữ liệu tự dựng, API giả lập ticket, thư, trang chủ, thành phần dùng chung".

**Xong khi:** CI xanh. PR liệt kê các endpoint giả lập cùng chỗ trong đặc tả 9.2 mà mỗi endpoint căn cứ.

---

### Task 4: Màn điều phối: trang chủ, hộp thư, danh sách, chi tiết, tạo và giao việc

Độ khó: **phức tạp** (nhiều màn, nối nhiều phần).

**Files:**
- Create:
  - Trang chủ: `apps/web/src/pages/home/HomePage.tsx`, widget ở `pages/home/widgets/{Today,Todo,ByStationStatus,EmailQueue,TopFaultyEquipment}.tsx`.
  - Hộp thư: `pages/emails/EmailListPage.tsx`.
  - Ticket: `pages/tickets/{TicketListPage.tsx,TicketDetailPage.tsx,TicketCreatePage.tsx,AssignDialog.tsx}`, các khối chi tiết ở `pages/tickets/detail/{Header,BasicInfo,Processing,Pauses,Parts,Attachments,Review,SlaResult}.tsx` (mỗi khối xuất component cùng tên, nhận `{ ticket: TicketDetail }`, để nút thao tác ở trang ngoài), khối 8–9 dùng `TicketHistory` và `TicketLogs` của Task 3.
  - `pages/tickets/filters.ts` xuất `parseTicketQuery(search: URLSearchParams): TicketQuery` và `toSearchParams(query)` (mảng thành khóa lặp).
  - Chữ hiển thị: `i18n/vi/{coord.json,email.json,dashboard.json}`.
- Modify: `routes/coord.tsx`, `mock/ui/{HomeReset.tsx,EmailSimulate.tsx,NextStepNotice.tsx,vi.json}` (thay ba component tạm của Task 1, thêm chữ riêng bản mẫu).
- Test: `apps/web/e2e/dieu-phoi.spec.ts`.

**Yêu cầu theo màn** (thiết kế B4, đặc tả mục 8):
- **HOME-01:** 5 widget Task 3, tự làm mới sau 60 giây và sau thao tác liên quan, dùng `@mantine/charts`, màu theo `DESIGN.md`. Bấm số liệu mở `target.path` với đủ `target.query` (FR-M8-03). `<DemoSlot name="home-reset" />` ("Làm lại từ đầu", có hộp xác nhận).
- **EM-01:** bảng thư gồm giờ nhận, người gửi, tiêu đề, trạng thái, ticket đã tạo (link). `<DemoSlot name="email-simulate" />`: gọi `simulateEmail`, cập nhật hộp thư, phát `EMAIL_SIMULATED` và hiện link tới ticket mới. Đọc `state` trên URL cả khi phân trang. Không mở màn chi tiết thư.
- **TK-01:**
  - Ở 1280px mặc định hiện các cột: mã, trạng thái, máy, chi nhánh, KTV, giờ gọi vào, hạn, thao tác. Ghim dòng tiêu đề khi cuộn; cho chọn cột.
  - Lọc trạng thái (chọn nhiều), trạm, khách hàng, ô tìm, công tắc "Quá hạn"; phân trang máy chủ. Bật công tắc ghi `overtime=true`, tắt bằng tay bỏ khóa. URL có `false` giữ nguyên tới khi người dùng đổi lọc. Đổi lọc về trang 1, xóa lọc bỏ cả các khóa ẩn. Cho chọn cỡ 5, 20, 50, 100, 200.
  - Mọi khóa lọc của `GET /tickets` (kể cả `overtime=false`, `equipment_id`, `ticket_type`, `call_in_from`, `call_in_to`), trang và cỡ trang giữ trên URL, giữ nguyên khi phân trang. Từ chi tiết quay lại giữ bộ lọc, trang và vị trí cuộn.
- **TK-02:** biểu mẫu theo 5.5.3 và FR-M5-22: chọn máy trong `listEquipment` theo S/N hoặc Terminal, giữ số 0 đầu (tự điền trạm, khách hàng, chi nhánh, địa chỉ, loại máy và bảo hành), loại dịch vụ CM hoặc PM, mô tả lỗi, liên hệ (điền sẵn số mẫu đã che), ô "Chi nhánh gọi điện báo", `tower` hiện và bắt buộc khi sửa chữa VTM/CDM/CRS. Kiểm hợp lệ khi gõ và khi lưu; lỗi `400` hiện tại đúng ô.
  - Biểu mẫu ngắn B4 chỉ gửi `CreateTicketInput` Task 3. Lấy trạm, loại máy từ máy đã chọn để gọi `missingCreateFields`. Bỏ `tower` khi đổi sang máy hoặc loại không cần. Chỉ tạo khi bấm Lưu, thành công mở `/ticket/<id>`. Đọc `details.issues[].path[0]` để gắn lỗi.
- **TK-03:** đủ 10 khối 5.5.12, đúng thứ tự đặc tả. Khối chưa có dữ liệu hiện trạng thái rỗng. Nhật ký trạng thái dạng dòng thời gian. Thanh trên cùng có trạng thái, nhãn quá hạn, nút thao tác hợp lệ cho vai trò hiện tại. `NEW` có nút "Giao việc" mở TK-04. `REJECTED` có nút "Giao lại" chỉ báo "Có ở bản chính thức". Nút "Điều phối lại" hiện ở `ASSIGN`…`SOLVED`, `REJECTED`, bấm thì báo "Có ở bản chính thức".
- **TK-04:** hộp thoại lấy ứng viên từ `GET /teams/candidates?station_id=<trạm ticket>`, tìm theo tên hoặc username, chưa chọn báo "Chưa chọn kỹ sư". Chỉ giữ người có vai trò `ENG` hoặc `TEAM_LEAD`; số việc đang làm của từng người đếm từ `GET /tickets?station_id=…&status=<OVERDUE_STATUSES>&page_size=200` lặp khóa trạng thái, cộng đủ các trang theo `engineer_id`, không thêm lọc `overtime` (TẠM, ghi chú ở mã: GĐ3 chốt endpoint riêng). Giao xong cập nhật ngay danh sách, chi tiết và gọi `notifyDemoAction({ kind: 'ASSIGNED', … })`.
- **`NextStepNotice`** (chỉ bản mẫu, hiện ở chỗ chung trong cả `AppLayout` lẫn `KtvLayout`): nhận `DemoActionEvent`, xác định người tiếp theo **chỉ từ dữ liệu trong sự kiện**, không gọi lại chi tiết ticket (người ký ngân hàng không còn thấy ticket sau khi trả lại hay ký), hiện mã ticket và người làm bước tiếp theo:

  | Sự kiện | Người tiếp theo |
  |---|---|
  | `EMAIL_SIMULATED` | Điều phối viên (giao việc) |
  | `ASSIGNED`, `REJECTED` | KTV của ticket |
  | `SUBMITTED` | Điều phối viên (kiểm biên bản) |
  | `REVIEW_COMMENT_SAVED` | Người ký ngân hàng (`AT_APPROVAL`/`BOTH`) |
  | `APPROVED`, `SIGNED` | Không ai, hiện "Đã hoàn thành" |

  Đối chiếu `MOCK_ACCOUNTS` bằng id KTV, trạm của điều phối viên hoặc khách hàng và chi nhánh của người ký. `EMAIL_SIMULATED` luôn ở Bắc. Đích theo thứ tự bốn dòng đầu của bảng. Nếu đang đúng người thì dùng link mở chi tiết. Nếu cần đổi và có tài khoản mẫu thì có nút "Chuyển sang <tên>": gọi `switchRole(username, target)` lấy từ `useDemoSession()` rồi mở thẳng trang chi tiết đúng vai (`/ticket/:id`, `/viec-cua-toi/:id`, `/cho-duyet/:id`, `/ky-xac-nhan/:id`) nếu người đó được xem, không thì về trang mặc định. Không có tài khoản mẫu (KTV khác, người ký Ngân hàng C, điều phối viên ngoài Bắc) thì chỉ ghi tên người hoặc vai trò và đơn vị, không có nút. Task 5 và 6 gọi `notifyDemoAction` ở thao tác của mình.

- [ ] **Bước 1: Viết kiểm thử thất bại** `dieu-phoi.spec.ts` (1280×800, giờ cố định bằng `page.clock`):
  - Đăng nhập điều phối viên Miền Bắc.
  - Trang chủ có 5 widget. Bấm ô "Quá hạn" → `/ticket?overtime=true`; số dòng tổng bằng số trên ô; mọi dòng có nhãn quá hạn.
  - Bấm "Đang mở chưa quá hạn" → có `overtime=false`, đủ trạng thái mở và hai biên giờ. Bấm một máy hay hỏng → giữ máy, CM, hai biên giờ. Bấm ô thư chờ → `/hop-thu?state=…` đúng nhóm. So tổng ở từng đích.
  - Hộp thư → "Mô phỏng thư mới đến" → mở ticket mới, trạng thái "Mới tạo".
  - Giao cho `ktv.mb1` → "Đã giao", nhật ký thêm 1 dòng; thông báo bước tiếp theo có nút "Chuyển sang" KTV đó, bấm → URL là `/viec-cua-toi/<id>` và tài khoản hiện tại có username `ktv.mb1` (không kiểm nội dung màn KTV, Task 5 làm). Chuyển lại `dieuphoi.mb` trước ca tiếp theo.
  - Tạo ticket tay thiếu liên hệ → báo lỗi tại ô; chọn máy `VTM-001`, loại sửa chữa mà không chọn `tower` → báo lỗi tại ô; đủ → vào chi tiết ticket mới.
  - Mở `/ticket?status=SOLVED&page_size=5`, sang trang 2, mở một ticket, bấm Back → bộ lọc, cỡ trang và trang 2 còn nguyên. Kiểm thêm khi cuộn danh sách đông rồi quay lại, dòng đã mở vẫn trong vùng nhìn thấy.
  - Bộ lọc không có kết quả → trạng thái rỗng có nút "Xóa bộ lọc".
  - Không cuộn ngang ở 1280×800 và 1440×900.
- [ ] **Bước 2: Chạy** → FAIL.
- [ ] **Bước 3: Viết mã.** Chép khối từ `ui.mantine.dev` được thì ghi nguồn.
- [ ] **Bước 4: Chạy** lệnh kiểm tra xong và e2e → PASS.
- [ ] **Bước 5:** chụp ở 1440×900, đính vào PR: 6 màn, danh sách đông dữ liệu, danh sách rỗng do lọc, một màn lỗi (id không tồn tại theo Task 3).
- [ ] **Bước 6: Commit.**

**Xong khi:** CI xanh, đủ ảnh chụp.

---

### Task 5: Màn KTV: việc của tôi, xử lý, chụp ảnh, ký, gửi duyệt (khổ điện thoại trước)

Độ khó: **vừa** (ít màn, quy tắc đã ở Task 2). Chạy song song với Task 4.

**Files:**
- Create: `apps/web/src/pages/ktv/{MyTicketsPage.tsx,MyTicketDetailPage.tsx,ProcessForm.tsx,PartsEditor.tsx,PhotoPicker.tsx,SignaturePad.tsx,SignStatusList.tsx,SubmitBar.tsx}`, `apps/web/public-demo/mau/anh-1.webp` … `anh-4.webp` (W14), `i18n/vi/ktv.json`, `mock/ui/photo.vi.json`. `PhotoPicker` là thành phần thật (danh sách ảnh đã gắn, xóa ảnh), nguồn ảnh lấy qua `<DemoSlot name="photo-source" onPick={…} />`.
- Modify (thay tệp tạm của Task 1): `mock/ui/PhotoSource.tsx` (bảng chọn 1 trong 4 ảnh mẫu, chữ ở `mock/ui/photo.vi.json` nạp trong component); `apps/web/test/build-no-mock.test.ts` (bản mẫu có đủ 4 ảnh `mau/anh-*.webp`, bản thường không có).
- Modify: `src/routes/ktv.tsx`.
- Test: `apps/web/src/pages/ktv/{SignaturePad.test.tsx,SignStatusList.test.tsx}`, `apps/web/e2e/ktv.spec.ts`.

**Yêu cầu** (thiết kế B4, đặc tả 10.2 APP-02–APP-09, bảng nút Task 2):
- Dùng `KtvLayout`.
- **Việc của tôi:** thẻ việc giữ thứ tự của `useListMyTickets` (Task 3); mỗi thẻ có giờ hẹn, chi nhánh, máy, trạng thái, nhãn quá hạn và tên bước tiếp theo.
- **Chi tiết việc:** nút chính cho bước tiếp theo ghim ở đáy màn hình (trên thanh điều hướng đáy, chừa vùng an toàn), các nút khác của `buttonsFor` xếp dưới nội dung. Nút chưa làm trong bản mẫu (`PAUSE`, `EDIT_APPOINTMENT`, `EDIT_TIMES`, `CALL_BRANCH`) vẫn hiện, bấm thì báo "Có ở bản chính thức". Khi bàn phím mở vẫn cuộn được tới ô cuối.
  - Dùng `useGetTicket`. Hiện máy, địa chỉ, liên hệ, mô tả lỗi, lý do trả lại ở bước gần nhất (nếu có), `TicketHistory` và `TicketLogs`. Lắp `RuleTicket` từ chi tiết và `missingProcessFields`. Dựng `RuleActor` KTV từ `me`, dùng trạm trong phiên, không cần dữ liệu nhóm để thao tác ticket của mình.
  - `RECEIVE, SET_OFF, ARRIVE, START, COMPLETE, SUBMIT, RECOMPLETE` lần lượt gửi `RECEIVING, STARTOFF, ARRIVED, SOLVING, SOLVED, APPROVAL, SOLVED`. Đây là nút chính ở từng trạng thái tương ứng. `EDIT` mở lại biểu mẫu, `SIGN` và `RESIGN` mở phần ký. Ở `REJECTED` sửa linh kiện ngay trong biểu mẫu. Mỗi thao tác chỉ hiện một lần. Trong bản mẫu `AT_APPROVAL` không hiện `SIGN` hoặc `RESIGN` theo B5, vẫn giữ bảng nút thuần của Task 2.
- **Xử lý (`SOLVING`, `REJECTED`):** nhập mô tả vấn đề, chi tiết xử lý, nguyên nhân, trạng thái giải pháp; linh kiện hỏng/thay (`sparepart_code`, mô tả, số lượng); "Chụp ảnh" mở bảng chọn 1 trong 4 ảnh mẫu; xóa được ảnh đã gắn. Ở trạng thái khác các ô chỉ đọc.
  - Chọn nguyên nhân từ `FAULT_CAUSES`, giải pháp `SUSP` (có thay) hoặc `SWUP` (không thay). Không tự suy từ linh kiện. Trước hoàn tất hoặc hoàn tất lại kiểm `missingProcessFields`, lưu thay đổi bằng `updateTicket` rồi mới `transitionTicket`. Lưu lỗi thì giữ biểu mẫu và không chuyển. Thêm, xóa linh kiện, ảnh lưu riêng, không làm mất bốn ô đang nhập. `PhotoSource` trả mã qua `onPick`, `PhotoPicker` chỉ gửi mã và hiển thị `files[].url`.
- **Ký (`SOLVED`, `REJECTED`):**
  - `SignStatusList` hiện từng dòng theo kiểu ký của ngân hàng: "KTV đã ký/chưa ký", "Cán bộ chi nhánh đã ký/chưa ký", và với `BOTH`/`AT_APPROVAL` dòng "Ngân hàng ký sau khi gửi duyệt". Chỉ hai dòng hiện trường có nút đi tới ô ký hoặc ký lại. Với `AT_APPROVAL` chỉ hiện dòng ký sau, không mở ô ký hiện trường (B5).
  - Ký trên khung toàn màn hình; chữ ký cán bộ chi nhánh kèm tên, chức danh, số điện thoại nếu có (điền sẵn giá trị mẫu đã che). Dòng chú thích "Dữ liệu mẫu, chỉ vẽ nét thử".
  - "Xóa nét" chỉ xóa nét đang vẽ. Lưu chữ ký mới khi đã có chữ ký cùng loại là ký lại (D42), giữ nguyên các mốc giờ.
  - Xuất `SignaturePad({ onDone, onCancel })` cho Task 6 dùng lại. `onDone(path_d: string): void`, `onCancel(): void`. Dùng Pointer Events, đổi tọa độ về cùng `viewBox` với `SignatureView` (0 0 600 240). Mỗi nét bắt đầu `M` rồi các đoạn `L`. Kiểm W14 trước khi lưu. Ca jsdom giả lập ngữ cảnh canvas và kích thước khung.
- **Gửi duyệt:** kiểm trường và chữ ký bằng Task 2. Bị chặn thì hiện rõ thiếu gì theo mã lỗi; gửi được thì gọi `notifyDemoAction({ kind: 'SUBMITTED', … })`.

- [ ] **Bước 1: Viết kiểm thử thất bại:**
  - `SignaturePad.test.tsx`: vẽ 2 nét giả lập → giá trị là chuỗi `d` khớp mẫu W14; "Xóa nét" → rỗng; khung rỗng thì nút "Xong" bị khóa.
  - `SignStatusList.test.tsx`: `BOTH` thiếu chữ ký chi nhánh → dòng đó "chưa ký" có nút; `AT_APPROVAL` → có dòng "Ngân hàng ký sau khi gửi duyệt", không bắt ký hiện trường.
  - `ktv.spec.ts` (390×844). Chuẩn bị: `prepareAssignedTicket(page, { engineer: 'ktv.mb1' })` (Task 3), rồi `switchRole(page, 'ktv.mb1')`. Mở thẻ theo `ticket_no` vừa trả về. Không kiểm nội dung `NextStepNotice` của Task 4:
    - Nhận việc → Khởi hành → Đã đến → Bắt đầu xử lý → trạng thái "Đang xử lý".
    - Bấm "Tạm dừng" → thấy "Có ở bản chính thức", trạng thái giữ nguyên.
    - Bấm "Hoàn tất" khi chưa nhập → báo thiếu trường.
    - Nhập hai mô tả, chọn `THF` và `SUSP`, thêm 1 dòng `REPLACE` số lượng 1, gắn 3 ảnh rồi xóa 1 → còn 2 ảnh → Hoàn tất → "Đã xử lý".
    - Gửi duyệt khi chưa ký → báo thiếu chữ ký, nút dẫn tới ô ký.
    - Ký KTV và ký cán bộ chi nhánh → Gửi duyệt → "Chờ duyệt", vẫn ở chi tiết chỉ đọc, không còn nút thao tác ticket. Quay về danh sách không còn việc này.
    - Nút chính cao ít nhất 48px và nằm trọn trong vùng nhìn thấy, không bị thanh đáy che. Không cuộn ngang ở 360×740 và 390×844.
- [ ] **Bước 2–4:** chạy FAIL → viết mã → chạy lệnh kiểm tra xong và e2e PASS.
- [ ] **Bước 5:** chụp mỗi bước ở 390×844, kèm khung ký và danh sách việc rỗng, đính vào PR.
- [ ] **Bước 6: Commit.**

**Xong khi:** CI xanh, đủ ảnh chụp.

---

### Task 6: Duyệt, ngân hàng ký, trang mẫu, luồng trọn vẹn và chuẩn bị đưa lên mạng

Độ khó: **vừa**.

**Files:**
- Create: `apps/web/src/pages/approvals/{ApprovalListPage.tsx,ApprovalDetailPage.tsx}`, `pages/bank/{BankSignListPage.tsx,BankSignDetailPage.tsx}`, `pages/samples/{CustomersPage.tsx,EquipmentPage.tsx,ReportsPage.tsx,UsersPage.tsx,SlaPage.tsx}`, `i18n/vi/{approval.json,bank.json,samples.json}`.
- Modify: `src/routes/{approvals.tsx,samples.tsx}`, `apps/web/README.md` (mục "Đưa bản mẫu lên Cloudflare Pages": tạo project, thư mục gốc kho, `pnpm --filter @vpm/web build:demo`, thư mục xuất `apps/web/dist`, bật Access, kiểm `noindex`).
- Test: `apps/web/e2e/{duyet-ky.spec.ts,luong-tron-ven.spec.ts,trang-mau.spec.ts}`.

**Yêu cầu:**
- **TK-08/09:**
  - Dùng `useListApprovals` và `useGetTicket`. Dùng lại các khối chỉ đọc của Task 4 và nhật ký Task 3. Danh sách chờ duyệt; chi tiết chỉ đọc gồm các khối FR-M5-90 (thông tin cơ bản, xử lý, tạm dừng, linh kiện, đính kèm, chữ ký, lịch sử cùng máy, nhật ký thao tác, nhật ký hẹn giờ; khối không có dữ liệu hiện trạng thái rỗng); nút "Trả lại" (lý do không bắt buộc, D2).
  - Khách hàng `BEFORE_SUBMIT`: thêm nút "Duyệt", hộp thoại ghi mức hài lòng 1–5, nhận xét của khách, nhận xét duyệt → "Hoàn thành".
  - Khách hàng `AT_APPROVAL`/`BOTH`: không có nút "Duyệt"; có ô "Nhận xét nội bộ" (lưu xong gọi `notifyDemoAction({ kind: 'REVIEW_COMMENT_SAVED', … })`) và dòng "Chờ ngân hàng ký xác nhận" (FR-M5-91).
- **TK-10:** khổ điện thoại trước như màn KTV. Dùng `useListBankApprovals`, `useGetBankTicket` và `SignaturePad` của Task 5. Chỉ hiển thị trường từ kiểu ngân hàng. Xem biên bản, ảnh, chữ ký hiện trường; nhập tên, chức vụ, số điện thoại (điền sẵn giá trị mẫu đã che), mức hài lòng và nhận xét tùy chọn, ký; hoặc "Trả lại". Ký hoặc trả lại xong dùng `BankTicketView` trả về để hiện kết quả rồi về danh sách, không gọi lại chi tiết.
- **Trang mẫu:** `CU-01` (3 dòng, đủ 3 ngân hàng, cột kiểu ký chỉ hiện với `customer.manage`), `EQ-01` (phân trang, 60 máy), `RP-01` (từ `GET /reports/tickets`), `AD-01` (từ `GET /users`), `SLA-01` (từ `GET /sla/levels`). Mỗi trang có dòng chú thích nhỏ "Bản mẫu – chỉ xem".
- **Tiêu đề tab:** kiểm tiêu đề Task 1 đã khai cho từng trang. Không sửa `router.tsx`.
- Sau khi ghi thành công, gọi `notifyDemoAction` theo bảng Task 4. Duyệt B → `APPROVED`, ngân hàng ký → `SIGNED`, cả hai nơi trả lại → `REJECTED` kèm id và tên KTV. Không yêu cầu đã lưu nhận xét nội bộ mới cho ngân hàng ký.

- [ ] **Bước 1: Viết kiểm thử thất bại:**
  - `duyet-ky.spec.ts`: mỗi ca bắt đầu `loginAs(page, 'dieuphoi.mb')`, lấy mã theo `demoTicketNo` trước khi đổi người. Kiểm màn duyệt ở hai khổ máy tính, màn ký ở hai khổ điện thoại.
    - Điều phối viên duyệt `B_APPROVAL` với mức hài lòng 4 → "Hoàn thành".
    - Mở `A_APPROVAL_1` → không có nút "Duyệt"; ghi nhận xét nội bộ được, ticket vẫn "Chờ duyệt"; thông báo bước tiếp theo có nút chuyển sang `nganhang.a`.
    - Bấm nút chuyển, `nganhang.a` thấy ticket đó, không thấy nhận xét nội bộ; ký → "Hoàn thành". Không có nút chuyển. Theo dõi yêu cầu trang, không có GET chi tiết sau khi ký hoặc trả lại.
    - Đổi sang `nganhang.a`, trả lại `A_APPROVAL_2` không nhập lý do → "Bị trả lại". Bấm nút chuyển thẳng tới chi tiết của `ktv.mb2`. KTV thấy lại trong "Việc của tôi", sửa, hoàn tất lại, gửi lại **không phải ký lại** → "Chờ duyệt".
    - `C_APPROVAL`: không có nút "Duyệt"; thông báo sau nhận xét chỉ ghi người ký Ngân hàng C, không có nút chuyển.
    - `COORD` trả lại `B_APPROVAL` từ TK-09 → `REJECTED`, thông báo có nút chuyển sang `ktv.mb1`.
  - `luong-tron-ven.spec.ts` (thiết kế B7), dùng nút "Chuyển sang" của thông báo bước tiếp theo để đổi người: `loginAs(page, 'dieuphoi.mb')` → `resetDemo(page)` → thư mới đến (Ngân hàng A) → giao `ktv.mb1` → KTV xử lý, ký, gửi duyệt → điều phối viên ghi nhận xét nội bộ → ngân hàng ký → "Hoàn thành". Cuối cùng dùng "Đổi vai trò" trên thanh đầu trang để chuyển sang `dieuphoi.mb`, mở ticket: nhật ký trạng thái đủ 9 dòng.
  - `trang-mau.spec.ts`: mỗi trang mẫu mở được bằng `admin`, có tiêu đề tab đúng, không cuộn ngang ở 1280×800; `CU-01` có đúng 3 dòng; `EQ-01` tổng 60. Đổi sang `dieuphoi.mb` → 20 máy, CU-01 không hiện kiểu ký, không có mục AD-01 và SLA-01.
- [ ] **Bước 2–4:** chạy FAIL → viết mã → chạy lệnh kiểm tra xong và e2e PASS.
- [ ] **Bước 5:** chạy `pnpm --filter @vpm/web build:demo`, mở bằng `vite preview`, đi luồng trọn vẹn bằng tay một lần. Ghi kết quả vào PR kèm ảnh chụp (màn duyệt, màn ký ở 390×844, màn sau khi trả lại).
- [ ] **Bước 6: Commit.**

**Xong khi:** CI xanh; bản `build:demo` chạy được từ `dist/` tĩnh (không cần máy chủ); README có hướng dẫn đưa lên mạng.

---

**Xong đợt 1.3 khi:**
- CI xanh trên `dev` với đủ Task 0–6.
- Luồng trọn vẹn Playwright qua.
- Bản build thường không chứa mã giả lập (Điểm 1).
- Trưởng nhóm đã đi luồng bằng tay ở 1440×900 và 390×844, gửi ảnh cho chủ dự án.
- ~~Sau khi chủ dự án đồng ý và đưa danh sách email (W-Q1): bản mẫu lên Cloudflare Pages có khóa Access.~~ Đổi theo W-Q1 (15/12/2026): bản mẫu đã lên https://vpm-service.pages.dev, để công khai, không bật Access. Build từ `main` sau PR #70, đưa lên bằng wrangler.

## Để lại cho đợt sau

- **Đợt 1.4, giao diện quản trị GĐ1 nối API thật** (trước đây ghi là nội dung đợt 1.3 trong kế hoạch đợt 1.2):
  - Nối `AUTH-01` với API thật; làm `AUTH-02`, `AD-01` … `AD-06`, `CU-01`, `CU-02`, `EQ-01` … `EQ-03`, `SLA-01`, `SLA-02` trên khung của đợt này.
  - Tệp ngôn ngữ `en` (FR-M1-07).
  - Đổi kiểu tạm khách hàng, thiết bị, SLA sang schema thật khi đợt 1.2 Task 5–7 gộp.
- **Sau góp ý của ban giám đốc:** sửa giao diện và quy trình theo góp ý, trên chính mã này.
- **GĐ3:** nối màn ticket và KTV vào API thật; máy chủ dùng `@vpm/ticket-rules`; làm đủ các phần bản mẫu làm gọn (thiết kế B10); camera, hàng chờ mất sóng, Capacitor.

## Giao việc

| Task | Độ khó | `--model` agy | Người soát | Lý do chọn effort | Phụ thuộc |
|---|---|---|---|---|---|
| 0 | – | trưởng nhóm | Codex Astra high (chỉ đọc) | Tài liệu chuẩn giao diện | Chủ dự án duyệt kế hoạch |
| 1 | phức tạp | `gemini-4-neon-high` | Codex Astra high; `reviewer` Opus lượt 1; bảo mật Codex Sol (Cloudflare + vbsec) cho lớp gọi API, phiên, `next` | Ghép nhiều công cụ; lỗi phiên, CSRF, rò mã giả lập vào bản thật dễ lọt | 0 |
| 2 | vừa | `gemini-4-neon-medium` | Codex Sol medium | Kết quả ghi sẵn theo bảng, sai là kiểm thử đỏ | – (song song Task 1) |
| 3 | phức tạp | `gemini-4-neon-high` | Codex Astra high; `reviewer` Opus lượt 1 | Phạm vi giả lập sai là lộ dữ liệu âm thầm; nhiều endpoint | 1, 2 |
| 4 | phức tạp | `gemini-4-neon-high` | Codex Sol medium (mã) + Codex `gpt-6.1-terra` medium (giao diện, ảnh chụp); trưởng nhóm tự chụp kiểm | Nhiều màn; lỗi giao diện kiểm thử khó bắt | 3 |
| 5 | vừa | `gemini-4-neon-high` | như Task 4 | Khổ điện thoại, ô ký tay; lỗi hiển thị dễ lọt | 3 (song song Task 4) |
| 6 | vừa | `gemini-4-neon-medium` | Codex Sol medium + Codex `gpt-6.1-terra` medium | Màn đơn giản hơn, có e2e luồng trọn vẹn | 4, 5 |

- Không dùng Carbon nếu chủ dự án chưa đồng ý (theo cập nhật 13/12/2026 ở kế hoạch đợt 1.2).
- Đợt này chạy song song được với đợt 1.2 Task 5–8: các tệp có thể cùng sửa gồm `packages/shared/src/index.ts`, `package.json` gốc, `pnpm-lock.yaml`, `eslint.config.js`, `.github/workflows/ci.yml`. Task gộp sau giải xung đột các tệp đó: hợp nhất `dev` mới nhất, giữ đủ các export và đúng một `SIGNATURE_STAGES` cùng kiểu `SignatureStage` (Task 2), chạy lại `pnpm install`, không sửa tay `pnpm-lock.yaml`.
- Task 4 và 5 chạy song song: mỗi task chỉ sửa các tệp liệt kê trong task của mình; thành phần dùng chung đã có từ Task 3. `mock/ui/slots.tsx` do Task 1 chốt, không task nào sửa.
- PR Task 0 và Task 1 (`docs/thiet-ke/**`, `.github/**`) do chủ dự án gộp; các task khác trưởng nhóm gộp theo điều kiện ở `AGENTS.md` mục 6.

Mỗi issue chép nguyên task tương ứng, kèm lệnh kiểm tra xong và prompt giao việc:

> Đọc `AGENTS.md`, rồi làm issue #<số> theo `docs/plans/gd1/1-3-khung-web-ban-mau.md` Task <N>. Đọc cả các mục Quyết định kỹ thuật, bảng route, Ràng buộc chung, Điểm cần soát, thiết kế `docs/thiet-ke/giao-dien/ung-dung-web.md` (nhất là B10) và `docs/thiet-ke/giao-dien/DESIGN.md`. Dùng skill `ui-ux-pro-max` nếu có trong danh sách skill của phiên; chỗ nào khác `DESIGN.md` thì theo `DESIGN.md`. Tra tài liệu thư viện đúng bản đang ghim trước khi dùng API của nó. Tạo nhánh `gd1/<số>-<mô-tả>` từ `dev`, viết kiểm thử trước, chạy lệnh kiểm tra xong và dán kết quả. Mở PR vào `dev` theo mẫu, ghi `Closes #<số>`, đính ảnh chụp màn hình nếu task yêu cầu. Lỗi môi trường hoặc công cụ quá 15 phút thì commit, push và báo cáo hiện tượng. Chỗ đặc tả hoặc kế hoạch không rõ: dừng và hỏi trong issue. Báo cáo cuối: `ĐẠT` hoặc `CHƯA ĐẠT` + lý do, và `TIẾP THEO`.
