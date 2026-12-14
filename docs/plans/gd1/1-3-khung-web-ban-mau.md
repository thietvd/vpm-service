# GĐ1 đợt 1.3 – Khung web và bản mẫu luồng ticket: kế hoạch thực hiện

> **Cách thực hiện:**
> - Mỗi task là một issue GitHub (nhãn `gđ1` + độ khó), giao worker agy qua Orca theo bảng ở mục [Giao việc](#giao-việc) cuối file.
> - Worker đọc `AGENTS.md`, rồi làm đúng task trong issue. Đọc cả các mục Quyết định kỹ thuật, Ràng buộc chung, Điểm cần soát, và đọc [thiết kế ứng dụng web](../../thiet-ke/giao-dien/ung-dung-web.md) cùng `docs/thiet-ke/giao-dien/DESIGN.md`.
> - Viết kiểm thử trước.
> - Tiến độ theo dõi trên issue, không đánh dấu trong file này.

**Mục tiêu:** dựng ứng dụng web `apps/web` dùng chung cho mọi giai đoạn (phần A của thiết kế). Trên khung đó dựng bản mẫu luồng ticket chạy bằng API giả lập, dữ liệu tự dựng (phần B), để ban giám đốc mở link dùng thử và chốt quy trình, giao diện.

**Kiến trúc:**
- Một ứng dụng React (Vite) cho máy tính và điện thoại.
- Mọi màn hình gọi `/api/v1/...` qua một lớp gọi API chung. Khi bật `VITE_MOCK_API`, MSW (Mock Service Worker) chặn các yêu cầu đó và trả dữ liệu giả lưu trong `localStorage`.
- Quy tắc trạng thái ticket là gói TypeScript thuần `packages/ticket-rules`, dùng chung cho màn hình và giả lập, GĐ3 máy chủ dùng lại.

**Công nghệ** (bản mới nhất ngày 14/12/2026; ghim `^` theo bản này, lệch bản chính thì dừng và hỏi):

| Nhóm | Thư viện |
|---|---|
| Nền | Vite 8, `@vitejs/plugin-react` 6, React 19.3 |
| Giao diện | Mantine 9.9 (`@mantine/core`, `hooks`, `form`, `dates`, `notifications`, `charts` kèm `recharts` 3), `postcss-preset-mantine`, `@tabler/icons-react` 3, `dayjs` |
| Điều hướng, dữ liệu | `react-router` 8, `@tanstack/react-query` 5 |
| Ngôn ngữ | `i18next` 27, `react-i18next` 18 |
| Giả lập API | `msw` 3 |
| Đọc token `DESIGN.md` | `yaml` 2 |
| Kiểm thử | Vitest 5, `@testing-library/react` 16, `jsdom`, `@playwright/test` 1.66 |
| Kiểm `DESIGN.md` | `@google/design.md` 0.5 (CLI `designmd`) |
| Lint | `eslint-plugin-react-hooks` 7 |

**Căn cứ:**
- [Thiết kế ứng dụng web](../../thiet-ke/giao-dien/ung-dung-web.md): phần A cho mọi task, phần B cho Task 3–6.
- [Đặc tả](../../dac-ta-he-thong-vpm.md):
  - mục 3.2–3.3: vai trò, phạm vi;
  - 5.5.1: trạng thái và bảng chuyển;
  - 5.5.3–5.5.12: tạo, danh sách, giao việc, xử lý, chữ ký, duyệt, chi tiết;
  - 5.8: dashboard;
  - 6.5–6.6: dữ liệu ticket, email;
  - 8 và 10.2–10.3: màn hình, nút theo trạng thái;
  - 9.1–9.2: API;
  - quyết định D1, D2, D7, D11, D13, D14, D42.
- [Kế hoạch đợt 1.2](1-2-nen-tang-api.md): K3, K4 (phiên, CSRF), bảng Lỗi, Quy ước API.

## Quyết định kỹ thuật của đợt

| # | Quyết định |
|---|---|
| W1 | **Cấu hình TypeScript của `apps/web`:** `tsconfig.json` kế thừa `tsconfig.base.json` nhưng đặt `module: "ESNext"`, `moduleResolution: "Bundler"`, `jsx: "react-jsx"`, `lib: ["ES2024", "DOM", "DOM.Iterable"]`, `types: ["vite/client"]`, `customConditions: ["@vpm/source"]`. Vite đặt `resolve.conditions` gồm `@vpm/source` để đọc thẳng `src/` của `@vpm/shared` và `@vpm/ticket-rules`, không cần build trước. Gói `apps/web` tên `@vpm/web`, `private: true`. |
| W2 | **Lớp gọi API** (`apps/web/src/api/client.ts`) là chỗ duy nhất gọi `fetch`. Mọi yêu cầu dùng `credentials: 'include'`, tiền tố `/api/v1`. Yêu cầu ghi (`POST/PUT/PATCH/DELETE`) gửi header `X-CSRF-Token` lấy từ phiên hiện tại (`MeDto.csrf_token`). Thân lỗi theo `ApiErrorBody` của `@vpm/shared` được ném thành `class ApiRequestError extends Error { status; code; details? }`. Nhận `401` thì xóa phiên trong bộ nhớ và chuyển về `/dang-nhap?next=<đường dẫn hiện tại>`. Màn hình chỉ gọi hàm trong `src/api/*.ts` qua TanStack Query, không tự `fetch`. |
| W3 | **Giả lập:** chỉ bật khi `import.meta.env.VITE_MOCK_API === '1'`. `main.tsx` nạp `src/mock/browser.ts` bằng `import()` động bên trong điều kiện đó, nên bản build không bật biến này không chứa mã giả lập (Điểm cần soát 1). Handler MSW đặt ở `src/mock/handlers/*.ts`, kho dữ liệu ở `src/mock/db/*.ts`. Không tệp nào ngoài `src/mock/` nhập từ `src/mock/`, trừ dòng `import()` trong `main.tsx`; quy tắc ESLint `no-restricted-imports` chặn điều này. |
| W4 | **Hợp đồng giả lập:** endpoint đã có ở `apps/api` (`/auth/login`, `/auth/logout`, `/me`, `/stations`, `/users`, `/teams`, `/roles`, `/catalog/{group}`, `/settings`, `/audit`) trả đúng hình dạng của máy chủ (kiểu `*Dto` trong `@vpm/shared`), cùng mã lỗi và mã HTTP. Thân yêu cầu ghi được kiểm bằng schema zod của `@vpm/shared`, lỗi trả `400 VALIDATION_FAILED`. Endpoint chưa có máy chủ đặt tên theo đặc tả 9.2 (`/customers`, `/equipment`, `/sla/levels`, `/tickets…`, `/me/tickets`, `/approvals`, `/emails…`, `/dashboard/widgets/{name}`), kiểu dữ liệu tạm ở `apps/web/src/api/tam/`. Endpoint chỉ phục vụ bản mẫu có tiền tố `/__mock/` (`POST /__mock/reset`, `POST /__mock/emails/simulate`, `POST /__mock/switch-role`) và chỉ tồn tại trong giả lập. |
| W5 | **Kiểu tạm:** mỗi tệp trong `apps/web/src/api/tam/` mở đầu bằng chú thích `// TẠM: chốt lại khi máy chủ có <module> (<giai đoạn/task>). Không dùng ở packages/ hoặc apps/api.` Tên trường theo đặc tả mục 6.5–6.6 (snake_case). Thời gian là chuỗi ISO `+07:00` như máy chủ thật (`toVnIso` của `@vpm/shared`). |
| W6 | **Lưu dữ liệu giả:** một khóa `localStorage` `vpm-mock-db`, giá trị `{ version: number; seeded_at: string; data: … }`. Đọc thấy `version` khác hằng `MOCK_DB_VERSION` thì tạo lại từ đầu. Ghi vượt 4 MB thì báo lỗi rõ và gợi ý "Làm lại từ đầu", không ghi một phần. Dữ liệu mẫu sinh bằng bộ số giả ngẫu nhiên có hạt cố định (`seed = 20261214`), nên mọi người xem có cùng dữ liệu ban đầu. Mốc thời gian tính lùi từ lúc tạo (`seeded_at`). |
| W7 | **Theme từ `DESIGN.md`:** `apps/web/scripts/gen-theme.ts` đọc khối YAML đầu tệp `docs/thiet-ke/giao-dien/DESIGN.md`, xuất `apps/web/src/theme/tokens.gen.ts` (đối tượng `as const`, đầu tệp ghi "Tệp sinh tự động, không sửa tay"). `src/theme/theme.ts` dựng `createTheme` của Mantine chỉ từ `tokens.gen.ts`. Script chạy trong `predev`, `prebuild`, `pretypecheck`; CI kiểm tệp sinh ra khớp với tệp đã commit (`git diff --exit-code`). Không ghi mã màu, cỡ chữ, bo góc trực tiếp trong component, trừ `0` và `100%`. |
| W8 | **Ngôn ngữ:** `src/i18n/vi/*.json` chia theo khu vực (`common`, `auth`, `nav`, `ticket`, `email`, `dashboard`, `errors`). Mã lỗi API dịch qua `errors.<code>`, thiếu thì hiện `errors.UNKNOWN`. Tên trạng thái ticket qua `ticket.status.<CODE>`. Không có chuỗi hiển thị viết cứng trong `.tsx` (Điểm cần soát 3). |
| W9 | **Định tuyến:** đường dẫn tiếng Việt không dấu: `/dang-nhap`, `/`, `/hop-thu`, `/ticket`, `/ticket/moi`, `/ticket/:id`, `/viec-cua-toi`, `/viec-cua-toi/:id`, `/cho-duyet`, `/cho-duyet/:id`, `/ky-xac-nhan`, `/ky-xac-nhan/:id`, `/khach-hang`, `/thiet-bi`, `/bao-cao`, `/nguoi-dung`, `/sla`. Mỗi route khai quyền cần có (danh sách vai trò). Không đủ quyền thì hiện trang "Không có quyền", không chuyển hướng im lặng. Sau đăng nhập, `ENG` vào `/viec-cua-toi`, `CUSTOMER_SIGNER` vào `/ky-xac-nhan`, còn lại vào `/`. |
| W10 | **Khung trang:** `AppShell` của Mantine. Thanh đầu trang nền trắng có logo, tên "VPM Service", ô "Đổi vai trò" (chỉ khi giả lập), tên người dùng, đăng xuất. Menu trái nền sáng, mục hiện theo vai trò. Dưới 768px menu trái thành ngăn kéo; vai trò `ENG` dùng thanh điều hướng đáy màn hình (Việc của tôi, Lịch sử, Tài khoản) như maloivpm. Khung KTV (`KtvLayout`) là một cột rộng tối đa 720px, căn giữa. |
| W11 | **Ảnh và chữ ký:** ảnh mẫu ở `apps/web/public/mau/anh-*.webp`, tự vẽ hoặc tự chụp vật thể chung (không có logo ngân hàng, biển số, người); tổng dưới 1 MB. Ô ký tay là `<canvas>` thuần, xuất đường nét thành chuỗi SVG path; không thêm thư viện chữ ký. |
| W12 | **Đưa lên mạng:** `apps/web/public/_headers` cho Cloudflare Pages: `X-Robots-Tag: noindex, nofollow`, `X-Frame-Options: DENY`, `Referrer-Policy: same-origin`. `index.html` có `<meta name="robots" content="noindex, nofollow">`. Lệnh build bản mẫu: `pnpm --filter @vpm/web build:demo` (bật `VITE_MOCK_API=1`). Hướng dẫn tạo project Pages và Access ghi ở `apps/web/README.md`. Không task nào tự triển khai. |

## Ràng buộc chung

- **Dữ liệu:**
  - Chỉ dữ liệu tự dựng: ngân hàng "Ngân hàng A/B/C", tên người là tên Việt phổ biến tự đặt.
  - Số điện thoại hiển thị dạng che `09xx xxx 123`, dữ liệu lưu cũng ở dạng che (không lưu số đầy đủ rồi che lúc hiển thị).
  - Email chỉ đuôi `@example.com`.
  - 3 trạm: Miền Bắc, Miền Trung, Miền Nam.
  - Thư mẫu chép dạng từ `docs/test-emails/` (đã ẩn danh) và đổi tên cho khớp. Không đọc `reference/`.
- **Thiết kế:**
  - Màu, chữ, khoảng cách, bo góc, màu trạng thái lấy từ theme (W7).
  - Dùng thành phần Mantine trước, tự viết thành phần chỉ khi Mantine không có.
  - Chép mã từ `ui.mantine.dev` (MIT) thì ghi nguồn ở đầu tệp và trong PR. Không chép mã AGPL (xem thiết kế, A4).
- **Khổ màn hình:**
  - Màn điều phối, duyệt, quản trị kiểm ở 1280×800 và 1440×900.
  - Màn KTV và ký xác nhận kiểm ở 360×740 và 390×844.
  - Không cuộn ngang, không có chữ hay khung bị cắt mép (Điểm cần soát 4).
- **Trạng thái màn hình:** mọi danh sách có đủ 3 trạng thái đang tải (skeleton), rỗng (chữ hướng dẫn) và lỗi (thông điệp dịch từ mã lỗi kèm nút "Thử lại").
- **Truy cập:**
  - Mọi nút, ô nhập có nhãn đọc được (chữ hoặc `aria-label`).
  - Điều khiển được bằng bàn phím.
  - Vùng bấm trên khổ điện thoại tối thiểu 48×48px.
- **Lệnh kiểm tra xong:** `pnpm lint && pnpm typecheck && pnpm build && pnpm test`. Task có Playwright thêm `pnpm --filter @vpm/web e2e`.
- **Người gộp:** PR sửa `.github/**` hoặc `docs/thiet-ke/**` do **chủ dự án gộp**. PR khác trưởng nhóm gộp khi CI xanh và người soát đạt.

## Câu hỏi chờ chủ dự án chốt

| # | Câu hỏi | Ảnh hưởng |
|---|---|---|
| W-Q1 | Danh sách email được mở link bản mẫu (Cloudflare Access) | Chỉ ảnh hưởng bước triển khai sau Task 6, không chặn task nào |

## Điểm cần soát (đã giao vào task sở hữu)

1. Bản build thường (không `VITE_MOCK_API`) không chứa chuỗi `msw`, `__mock`, `vpm-mock-db` (Task 1: kiểm thử đọc thư mục `dist/`).
2. Yêu cầu ghi luôn có `X-CSRF-Token`. `401` đưa về trang đăng nhập và giữ `next` an toàn: chỉ nhận đường dẫn bắt đầu bằng `/` và không bắt đầu bằng `//`, chặn chuyển hướng ra ngoài (Task 1).
3. Không có chuỗi hiển thị viết cứng trong `.tsx`: quy tắc ESLint `react/jsx-no-literals` hoặc kiểm thử quét JSX (Task 1 dựng, Task 3–6 giữ).
4. Không cuộn ngang ở các khổ đã nêu: Playwright đo `document.documentElement.scrollWidth <= clientWidth` (Task 1 dựng hàm kiểm, Task 4–6 dùng).
5. Phạm vi theo trạm thực thi trong giả lập: `COORD` Miền Bắc gọi `GET /tickets/{id}` của ticket Miền Nam → `404 NOT_FOUND`, không phải `403` (Task 3).
6. Chuyển trạng thái trong giả lập đi qua `@vpm/ticket-rules`: giả lập không tự viết điều kiện riêng (Task 3: kiểm thử gọi transition sai → đúng mã lỗi của gói quy tắc).

---

### Task 0 (trưởng nhóm, trước khi giao Task 1): `DESIGN.md`

Trưởng nhóm viết `docs/thiet-ke/giao-dien/DESIGN.md` theo thiết kế mục A3, dùng skill `ui-ux-pro-max` và `dataviz`, rồi chạy `designmd lint` không lỗi.

- **Token bắt buộc:**
  - `colors`: `primary` `#2563eb` và các bậc nhạt/đậm; `surface`, `background`, `text`, `muted`, `border`; `danger`, `warning`, `success`, `info`; mỗi trạng thái ticket một màu nhãn, đủ 11 mã.
  - `typography`: thang cỡ chữ.
  - `rounded`: 14px và 10px.
  - `spacing`: thang khoảng cách.
  - `components`: nút, ô nhập, thẻ, huy hiệu, bảng.
- **Màu biểu đồ:** chốt luôn trong tệp (thiết kế A3), vì worker agy không có `dataviz`.

PR riêng, chủ dự án gộp. Task 1 bắt đầu khi PR này đã gộp.

---

### Task 1: Dựng `apps/web`: khung trang, theme, lớp gọi API, giả lập, đăng nhập, CI

Độ khó: **phức tạp** (nhiều công cụ ghép với nhau, có phần bảo mật phiên).

**Files:**
- Create:
  - Cấu hình `apps/web`: `package.json`, `tsconfig.json`, `vite.config.ts`, `vitest.config.ts`, `playwright.config.ts`, `postcss.config.cjs`, `index.html`, `README.md`.
  - Tệp tĩnh: `public/_headers`, `public/logo-vpm.png` cùng bộ biểu tượng PWA chép từ `F:\AI\maloivpm\web\public\` (chủ dự án đồng ý 14/12/2026). Không chép thư mục `data/` của maloivpm.
  - `apps/web/scripts/gen-theme.ts`.
  - `apps/web/src/`:
    - Khởi động: `main.tsx`, `App.tsx`, `router.tsx`.
    - Theme: `theme/{theme.ts,tokens.gen.ts}`.
    - Ngôn ngữ: `i18n/{index.ts,vi/common.json,vi/auth.json,vi/nav.json,vi/errors.json}`.
    - Gọi API: `api/{client.ts,auth.ts,me.ts,query-client.ts}`.
    - Phiên: `session/{SessionProvider.tsx,useSession.ts,safe-next.ts}`.
    - Khung trang: `layout/{AppLayout.tsx,KtvLayout.tsx,NavMenu.tsx,RoleSwitcher.tsx,nav-items.ts}`.
    - Trang: `pages/{LoginPage.tsx,NoAccessPage.tsx,NotFoundPage.tsx,PlaceholderPage.tsx}`.
    - Giả lập: `mock/{browser.ts,handlers/index.ts,handlers/auth.ts,db/store.ts,db/accounts.ts}`.
  - Kiểm thử: `apps/web/e2e/{helpers.ts,login.spec.ts}`.
- Modify:
  - `eslint.config.js`: khối cho `apps/web/**/*.{ts,tsx}` gồm `react-hooks`, `no-restricted-imports` (W3) và chặn chuỗi JSX (Điểm 3).
  - `.github/workflows/ci.yml`: job mới `web` (dưới đây).
  - `package.json` gốc nếu cần script.
- Test: `apps/web/src/api/client.test.ts`, `session/safe-next.test.ts`, `theme/gen-theme.test.ts`, `mock/db/store.test.ts`, `apps/web/test/build-no-mock.test.ts`, `e2e/login.spec.ts`.

**Interfaces (Produces):**
- `apiRequest<T>(method: 'GET'|'POST'|'PUT'|'PATCH'|'DELETE', path: string, opts?: { query?: Record<string, string|number|boolean|undefined>; body?: unknown }): Promise<T>`, theo W2. `204` trả `undefined`.
- `class ApiRequestError extends Error { readonly status: number; readonly code: string; readonly details?: Record<string, unknown> }`.
- `setCsrfToken(t: string | null): void` (do `SessionProvider` gọi). `onUnauthorized(cb: () => void): () => void`.
- `login(input: LoginInput): Promise<{ user: MeDto }>`, `logout(): Promise<void>`, `getMe(): Promise<MeDto>`.
- `useSession(): { me: MeDto | null; status: 'loading'|'authenticated'|'anonymous'; hasRole(r: RoleCode): boolean; signIn(input): Promise<void>; signOut(): Promise<void> }`.
- `safeNext(raw: string | null): string`: trả `raw` nếu bắt đầu bằng `/`, không bắt đầu bằng `//` và không chứa `\`; ngược lại trả `/`.
- `nav-items.ts`: `NAV_ITEMS: { key: string; path: string; labelKey: string; icon: …; roles: RoleCode[] }[]`.
- Giả lập: `MOCK_ACCOUNTS` (username `admin`, `dieuphoi.mb`, `ktv.mb1`, `ktv.mb2`, `nganhang.a`; mật khẩu chung hiện trên trang đăng nhập khi giả lập); `POST /__mock/switch-role { username }` đổi phiên sang tài khoản đó.
- `mockDb` (`db/store.ts`): `load(): MockData`, `save(d: MockData): void` (W6), `reset(): void`, hằng `MOCK_DB_VERSION`.
- Hàm kiểm Playwright trong `e2e/helpers.ts`: `expectNoHorizontalScroll(page)` và `loginAs(page, username)`.

- [ ] **Bước 1: Viết kiểm thử thất bại:**
  - `client.test.ts` (mock `fetch`):
    - `apiRequest('POST','/x',{body:{a:1}})` gửi `X-CSRF-Token` đúng giá trị đã `setCsrfToken`; `GET` không gửi header này.
    - Thân `{code:'NOT_FOUND',message:'m'}` với 404 → ném `ApiRequestError` `status 404`, `code 'NOT_FOUND'`.
    - 401 → gọi callback `onUnauthorized` đúng 1 lần.
    - Thân không phải JSON với 500 → `code 'INTERNAL_ERROR'`.
    - `query` bỏ khóa `undefined`, mã hóa đúng tiếng Việt.
  - `safe-next.test.ts`: `'/ticket/5'` → giữ nguyên; `'//evil.example.com'`, `'https://evil.example.com'`, `'/\\evil'`, `null`, `''` → `'/'`.
  - `gen-theme.test.ts`: chạy hàm sinh trên một `DESIGN.md` mẫu nhỏ → đối tượng có `colors.primary === '#2563eb'`. YAML thiếu `colors` → ném lỗi nêu tên khóa.
  - `store.test.ts`: `save` rồi `load` trả lại đúng dữ liệu; `version` cũ → `load` tạo lại từ đầu; dữ liệu giả lập vượt 4 MB → ném lỗi có mã `MOCK_STORAGE_FULL`, `localStorage` không đổi.
  - `build-no-mock.test.ts`: chạy `vite build` không bật `VITE_MOCK_API` vào thư mục tạm, rồi quét mọi tệp `.js`: không chứa `msw`, `__mock`, `vpm-mock-db` (Điểm 1). Bật `VITE_MOCK_API=1` thì có `__mock`.
  - `login.spec.ts`, chạy với `VITE_MOCK_API=1`:
    - Bấm "Đăng nhập nhanh: Điều phối viên Miền Bắc" → vào `/`, thấy tên người dùng.
    - Đăng nhập `ktv.mb1` → vào `/viec-cua-toi`.
    - Sai mật khẩu → thấy thông điệp dịch từ `INVALID_CREDENTIALS`.
    - Mở `/ticket` khi chưa đăng nhập → về `/dang-nhap?next=%2Fticket`, đăng nhập xong quay lại `/ticket`.
    - `ktv.mb1` mở `/nguoi-dung` → trang "Không có quyền".
    - Không cuộn ngang ở 390×844 và 1280×800.
- [ ] **Bước 2: Chạy** `pnpm install && pnpm --filter @vpm/web test` → FAIL.
- [ ] **Bước 3: Viết mã** theo Interfaces và W1–W4, W6–W10, W12:
  - Route nào chưa có màn thì dùng `PlaceholderPage` (tiêu đề và dòng "Đang dựng").
  - Handler `auth.ts` theo đúng `apps/api`:
    - `POST /auth/login` → `200 { user: MeDto }`; sai → `401 INVALID_CREDENTIALS`.
    - `POST /auth/logout` → `204`.
    - `GET /me` → `MeDto`, chưa đăng nhập → `401 UNAUTHENTICATED`.
    - Yêu cầu ghi thiếu hoặc sai `X-CSRF-Token` → `403 CSRF_INVALID`. Phiên giữ trong `mockDb`.
- [ ] **Bước 4: Viết CI.** Job `web`:
  - Cài và build: `pnpm install --frozen-lockfile`, `pnpm --filter @vpm/web exec playwright install --with-deps chromium`.
  - Kiểm `DESIGN.md` và theme: `pnpm --filter @vpm/web exec designmd lint ../../docs/thiet-ke/giao-dien/DESIGN.md`, `pnpm --filter @vpm/web gen-theme && git diff --exit-code apps/web/src/theme/tokens.gen.ts`.
  - Kiểm thử: `pnpm --filter @vpm/web build`, `pnpm --filter @vpm/web e2e`.
  - Job `check` sẵn có vẫn chạy `lint`, `typecheck`, `test` cho mọi gói.
- [ ] **Bước 5: Chạy** lệnh kiểm tra xong và `pnpm --filter @vpm/web e2e` → PASS. Dán kết quả.
- [ ] **Bước 6:** chụp màn hình trang đăng nhập và khung trang (1280×800, 390×844), đính vào PR.
- [ ] **Bước 7: Commit**: "Dựng apps/web: khung trang, theme từ DESIGN.md, lớp gọi API, giả lập đăng nhập".

**Xong khi:** CI xanh cả job `web`. Nếu Vite 8 hoặc MSW 3 không chạy cùng Vitest 5 của kho thì dừng và hỏi, không hạ hay đổi công nghệ.

---

### Task 2: `packages/ticket-rules`: bảng chuyển trạng thái và nút theo trạng thái

Độ khó: **vừa**. Logic nhiều quy tắc nhưng thuần, kiểm thử theo bảng. Chạy song song với Task 1.

**Files:**
- Create: `packages/ticket-rules/{package.json,tsconfig.json,tsconfig.build.json,vitest.config.ts}`, `src/{index.ts,statuses.ts,actor.ts,transitions.ts,buttons.ts,signatures.ts}`. Cấu hình theo K7 đợt 1.2: `exports` có điều kiện `@vpm/source`. Phụ thuộc duy nhất là `@vpm/shared` (lấy `RoleCode`).
- Test: `packages/ticket-rules/test/{transitions.test.ts,buttons.test.ts,signatures.test.ts}`.

**Interfaces (Produces):**
- `TICKET_STATUSES` (11 mã đúng thứ tự 5.5.1), `type TicketStatus`, `OPEN_STATUSES`, `CLOSED_STATUSES` (`SUCCESS`, `DISCARD`), `statusGroup(s): 'OPEN'|'APPROVAL'|'CLOSED'` theo cột Loại của 5.5.1.
- `SIGNATURE_STAGES = ['BEFORE_SUBMIT','AT_APPROVAL','BOTH'] as const`.
- `interface RuleSign { stage: 'SOLVED'|'APPROVAL'; signer_type: 'ENG'|'CUSTOMER'; submission_no: number; invalidated_at: string | null }`.
- `interface RuleTicket { status: TicketStatus; signature_stage: SignatureStage; engineer_id: number | null; station_id: number; submission_no: number; signs: RuleSign[]; tms_closed_at: string | null; required_fields_filled: boolean }`. Trường `required_fields_filled` do bên gọi tính theo điều kiện `SOLVING → SOLVED` của 5.5.1.
- `interface RuleActor { user_id: number; roles: RoleCode[]; station_ids: number[] | 'ALL'; led_team_engineer_ids: number[] }`.
- `canTransition(t: RuleTicket, actor: RuleActor, to: TicketStatus): { ok: true } | { ok: false; reason: TransitionBlockReason }`.
  - `TransitionBlockReason`: `'NOT_ALLOWED_FROM_STATUS' | 'ROLE_NOT_ALLOWED' | 'NOT_ASSIGNEE' | 'MISSING_FIELDS' | 'MISSING_SIGNATURES' | 'OUT_OF_SCOPE'`, xét đúng thứ tự này.
- `allowedTransitions(t, actor): TicketStatus[]`.
- `buttonsFor(t, actor): TicketButton[]` theo bảng 10.3 và đoạn D13 ngay dưới bảng.
  - `TicketButton`: `'RECEIVE'|'SET_OFF'|'ARRIVE'|'START'|'COMPLETE'|'PAUSE'|'EDIT_APPOINTMENT'|'ADD_PART'|'TAKE_PHOTO'|'SIGN'|'EDIT_TIMES'|'SUBMIT'|'EDIT'|'RESIGN'|'RECOMPLETE'|'CALL_BRANCH'`.
  - Chỉ áp cho người là KTV của ticket. Người khác nhận `[]`.
- `hasRequiredSigns(t, stage: 'SOLVED'|'APPROVAL'): boolean`: chỉ tính chữ ký `invalidated_at === null` của `submission_no` hiện tại, đủ `ENG` và `CUSTOMER` cho `SOLVED`.

- [ ] **Bước 1: Viết kiểm thử thất bại.** Kiểm thử dạng bảng `it.each`:
  - **Mỗi dòng của bảng chuyển trạng thái 5.5.1 có ít nhất một ca được và một ca bị chặn.** Các ca bắt buộc có:
    - `NEW → ASSIGN` bởi `COORD` cùng trạm: được; `COORD` khác trạm: `OUT_OF_SCOPE`.
    - `ASSIGN → RECEIVING` bởi `ENG` không phải KTV của ticket: `NOT_ASSIGNEE`.
    - `SOLVING → SOLVED` khi `required_fields_filled = false`: `MISSING_FIELDS`.
    - `SOLVED → APPROVAL` với `BOTH` khi thiếu chữ ký `CUSTOMER`: `MISSING_SIGNATURES`. Với `AT_APPROVAL` thì không cần chữ ký hiện trường: được.
    - `APPROVAL → SUCCESS` bởi `COORD` khi `BEFORE_SUBMIT`: được. Bởi `COORD` khi `BOTH`: `ROLE_NOT_ALLOWED`. Với `AT_APPROVAL`/`BOTH`, `COORD` chỉ kiểm biên bản, ghi nhận xét nội bộ hoặc trả lại (FR-M5-91). Bởi `CUSTOMER_SIGNER` khi `BOTH`: được.
    - `APPROVAL → REJECTED` bởi `CUSTOMER_SIGNER` khi `BEFORE_SUBMIT`: `ROLE_NOT_ALLOWED`.
    - `SUCCESS → ASSIGN`: `NOT_ALLOWED_FROM_STATUS`.
  - `buttons.test.ts`: một ca cho mỗi dòng bảng 10.3, so đúng tập nút (không thừa, không thiếu). `ASSIGN` có `tms_closed_at` khác `null` → thêm `CALL_BRANCH`. Người không phải KTV của ticket → `[]`.
  - `signatures.test.ts`: chữ ký đã `invalidated_at` không được tính; chữ ký của `submission_no` cũ không được tính.
- [ ] **Bước 2: Chạy** `pnpm --filter @vpm/ticket-rules test` → FAIL.
- [ ] **Bước 3: Viết mã.** Bảng chuyển trạng thái khai dưới dạng mảng dữ liệu (`from`, `to`, `roles`, `guard`), không dùng chuỗi `if` rải rác, để đối chiếu từng dòng với 5.5.1.
  - Ô nào của 5.5.1 ghi "[Giả định]" thì làm theo giả định đó và ghi chú `// Đặc tả 5.5.1 [Giả định]`.
  - Ô nào không rõ thì dừng và hỏi trong issue.
- [ ] **Bước 4: Chạy** lệnh kiểm tra xong → PASS.
- [ ] **Bước 5: Commit**: "ticket-rules: bảng chuyển trạng thái 5.5.1 và nút theo trạng thái 10.3".

**Xong khi:** CI xanh; PR có bảng đối chiếu "dòng 5.5.1 / dòng 10.3 → tên ca kiểm thử".

---

### Task 3: Dữ liệu tự dựng và API giả lập cho bản mẫu

Độ khó: **phức tạp**. Phần lớn logic của bản mẫu nằm ở đây, và sai phạm vi thì lộ dữ liệu âm thầm.

**Files:**
- Create:
  - Kiểu tạm (W5): `apps/web/src/api/tam/{customer.ts,equipment.ts,sla.ts,ticket.ts,email.ts,dashboard.ts}`.
  - Hàm gọi API: `apps/web/src/api/{tickets.ts,emails.ts,customers.ts,equipment.ts,dashboard.ts,org.ts}`. `org.ts` gồm stations, users, teams.
  - Dữ liệu mẫu: `apps/web/src/mock/db/{seed.ts,rng.ts,names.ts,emails-sample.ts}`.
  - Handler: `apps/web/src/mock/handlers/{org.ts,customers.ts,equipment.ts,tickets.ts,approvals.ts,emails.ts,dashboard.ts,mock-only.ts}`.
- Test: `apps/web/src/mock/db/seed.test.ts`, `apps/web/src/mock/handlers/{tickets.test.ts,scope.test.ts,emails.test.ts}`. Chạy MSW ở chế độ Node (`setupServer`) trong Vitest.

**Interfaces:**
- Consumes: Task 1 (`mockDb`, `apiRequest`), Task 2 (`@vpm/ticket-rules`).
- Produces (endpoint giả lập, theo W4):
  - **Tổ chức:** `GET /stations`, `GET /users`, `GET /teams`, `GET /catalog/{group}` theo hình dạng `apps/api`.
  - **Khách hàng, thiết bị:** `GET /customers`, `GET /customers/{id}/branches`, `GET /equipment`, `GET /sla/levels`. Trả danh sách đọc, phân trang theo Quy ước API.
  - **Ticket, đọc:**
    - `GET /tickets`: lọc `status` (nhiều giá trị), `station_id`, `customer_id`, `q` (mã ticket, terminal, serial), `overtime=true`; `page`, `page_size`; sắp `call_in_time` giảm dần.
    - `GET /tickets/{id}`: đủ dữ liệu cho 10 khối 5.5.12.
    - `GET /tickets/{id}/steps`, `/signs`, `/files`, `/history`.
  - **Ticket, ghi:**
    - `POST /tickets`: tạo tay, `source = 'WEB'`, `ticket_no` theo dạng `TyyyymmddNNNN`.
    - `POST /tickets/{id}/assign` (`engineer_id`).
    - `POST /tickets/{id}/transition` (`to`, `note?`).
    - `PUT /tickets/{id}` cho các trường xử lý.
    - `POST/DELETE /tickets/{id}/parts`, `POST /tickets/{id}/files` (chỉ nhận `{ kind: 'PHOTO', sample: 'anh-1' }`), `POST /tickets/{id}/signs`.
    - `POST /tickets/{id}/approve`: chỉ khi `BEFORE_SUBMIT`. `PUT /tickets/{id}/review-comment`: nhận xét nội bộ của `COORD`. `POST /tickets/{id}/reject` (`comment?`): bởi `COORD`, hoặc `CUSTOMER_SIGNER` khi `AT_APPROVAL`/`BOTH`.
    - Ngân hàng ký hoàn tất: `POST /tickets/{id}/signs` với `stage = 'APPROVAL'` bởi `CUSTOMER_SIGNER`. Ghi chữ ký và chuyển `SUCCESS` trong cùng một thao tác (D7). Bị chặn thì không ghi chữ ký.
  - **Việc và duyệt:** `GET /me/tickets` cho KTV; `GET /approvals` (`COORD`: chờ duyệt; `CUSTOMER_SIGNER`: chờ ký của ngân hàng mình).
  - **Email:** `GET /emails?state=`, `GET /emails/{id}`.
  - **Trang chủ:** `GET /dashboard/widgets/{name}` cho `today`, `todo`, `by_station_status`, `email_queue`, `top_faulty_equipment`.
  - **Chỉ cho bản mẫu:** `POST /__mock/reset`, `POST /__mock/emails/simulate` (tạo 1 thư và 1 ticket `NEW` của Ngân hàng A, Miền Bắc, rồi trả `{ email_id, ticket_id }`).
- Quy tắc giả lập:
  - Mọi chuyển trạng thái, kể cả `assign`, `approve`, `reject` và ký hoàn tất của ngân hàng, gọi `canTransition` của `@vpm/ticket-rules`. Bị chặn thì trả `409` với `code` = lý do của gói quy tắc (Điểm 6). Dịch các mã này ở `errors.json`.
  - Mỗi lần đổi trạng thái thêm một dòng `steps` (`status`, `at`, `user_id`, `source: 'WEB'`, `note`). Đổi trường thì thêm dòng `history` dạng `<Trường> FROM '<cũ>' CHANGE_TO '<mới>'`.
  - Phạm vi (Điểm 5): `COORD` chỉ thấy trạm mình; `ENG` chỉ thấy ticket được giao cho mình; `CUSTOMER_SIGNER` chỉ thấy ticket `APPROVAL` của ngân hàng mình. Ngoài phạm vi → `404`.
- Dữ liệu mẫu (W6, theo thiết kế B6):
  - 3 trạm; 3 ngân hàng A/B/C, mỗi ngân hàng 20–30 chi nhánh.
  - 60 máy ATM, CDM, VTM, CRS với model tự đặt, không dùng tên model thật của hãng.
  - 15 KTV. 40–50 ticket rải mọi trạng thái trong 30 ngày, có ít nhất 3 ticket quá hạn và 1 ticket `REJECTED`.
  - 20 thư. Ngân hàng A cấu hình `signature_stage = 'BOTH'`, B là `BEFORE_SUBMIT`, C là `AT_APPROVAL`.

- [ ] **Bước 1: Viết kiểm thử thất bại:**
  - `seed.test.ts`:
    - Cùng `seed` cho cùng dữ liệu.
    - Mọi `ticket_no` duy nhất và khớp `/^T\d{12}$/`.
    - Không chuỗi nào khớp email khác `@example.com`, hay số điện thoại 10 chữ số không che.
    - Đủ 11 trạng thái xuất hiện ít nhất một lần, trừ `DISCARD` có thể 0.
  - `tickets.test.ts`: luồng `BOTH` đi hết `NEW → ASSIGN → RECEIVING → STARTOFF → ARRIVED → SOLVING → SOLVED → APPROVAL → SUCCESS` bằng đúng các vai trò.
    - Gửi duyệt khi thiếu chữ ký → `409 MISSING_SIGNATURES`.
    - `COORD` gọi `approve` trên ticket `BOTH` → `409 ROLE_NOT_ALLOWED`. `COORD` ghi nhận xét nội bộ → ticket vẫn `APPROVAL`.
    - Ngân hàng ký → `SUCCESS`.
    - `steps` có đúng 9 dòng.
  - `scope.test.ts`: điều phối viên Miền Bắc gọi ticket Miền Nam → `404`; `ktv.mb1` gọi ticket giao cho `ktv.mb2` → `404`; `nganhang.a` gọi ticket Ngân hàng B → `404`.
  - `emails.test.ts`: `simulate` tạo đúng 1 ticket `NEW`, ticket có `email_id` trỏ ngược. `reset` đưa về đúng dữ liệu ban đầu.
- [ ] **Bước 2: Chạy** → FAIL.
- [ ] **Bước 3: Viết mã** theo Interfaces.
- [ ] **Bước 4: Chạy** lệnh kiểm tra xong → PASS.
- [ ] **Bước 5: Commit**: "Bản mẫu: dữ liệu tự dựng và API giả lập ticket, thư, trang chủ".

**Xong khi:** CI xanh. PR liệt kê các endpoint giả lập cùng chỗ trong đặc tả 9.2 mà mỗi endpoint căn cứ.

---

### Task 4: Màn điều phối: trang chủ, hộp thư, danh sách, chi tiết, tạo và giao việc

Độ khó: **phức tạp** (nhiều màn, nối nhiều phần).

**Files:**
- Create:
  - Trang chủ: `apps/web/src/pages/home/HomePage.tsx` và các widget ở `pages/home/widgets/*.tsx`.
  - Hộp thư: `pages/emails/EmailListPage.tsx`.
  - Ticket: `pages/tickets/{TicketListPage.tsx,TicketDetailPage.tsx,TicketCreatePage.tsx,AssignDialog.tsx}`, các khối chi tiết ở `pages/tickets/detail/*.tsx`.
  - Dùng chung: `components/{StatusBadge.tsx,SlaBadge.tsx,DataTableShell.tsx,EmptyState.tsx,ErrorState.tsx}`.
  - Chữ hiển thị: `i18n/vi/{ticket.json,email.json,dashboard.json}`.
- Test: `apps/web/e2e/dieu-phoi.spec.ts`, kiểm thử thành phần `components/*.test.tsx`.

**Yêu cầu theo màn** (căn cứ thiết kế B4, đặc tả mục 8):
- **HOME-01:** 5 widget của Task 3 dùng `@mantine/charts`, màu theo `DESIGN.md`. Bấm số liệu mở `/ticket` đã lọc đúng (FR-M8-03). Nút "Làm lại từ đầu" chỉ hiện khi giả lập, có hộp xác nhận.
- **EM-01:**
  - Bảng thư gồm giờ nhận, người gửi, tiêu đề, trạng thái, ticket đã tạo (link).
  - Nút "Mô phỏng thư mới đến" chỉ hiện khi giả lập. Bấm xong hiện thông báo kèm link tới ticket mới, ticket mới có nhãn "Mới tạo".
- **TK-01:** bảng có lọc trạng thái (chọn nhiều), trạm, khách hàng, ô tìm, công tắc "Quá hạn", phân trang máy chủ, chọn cột hiển thị. Bộ lọc giữ trên URL để mở lại link vẫn đúng.
- **TK-02:** biểu mẫu theo 5.5.3 (thiết bị chọn từ danh sách, loại dịch vụ, mô tả lỗi, liên hệ bắt buộc), kiểm hợp lệ khi gõ và khi lưu.
- **TK-03:** đủ 10 khối 5.5.12, theo thứ tự đặc tả. Khối chưa có dữ liệu hiện trạng thái rỗng. Nhật ký trạng thái dạng dòng thời gian. Thanh trên cùng có trạng thái, cờ, nút thao tác hợp lệ cho vai trò hiện tại.
- **TK-04:** hộp thoại chọn KTV trong trạm của ticket, hiện số việc đang làm của từng KTV, giao xong cập nhật ngay danh sách và chi tiết.

- [ ] **Bước 1: Viết kiểm thử thất bại** `dieu-phoi.spec.ts` (giả lập, 1280×800):
  - Đăng nhập điều phối viên Miền Bắc.
  - Trang chủ có 5 widget. Bấm ô "Quá hạn" → `/ticket?overtime=true`, mọi dòng có huy hiệu quá hạn.
  - Hộp thư → "Mô phỏng thư mới đến" → mở ticket mới, trạng thái `Mới`.
  - Giao cho `ktv.mb1` → trạng thái `Đã giao`, nhật ký thêm 1 dòng.
  - Tạo ticket tay thiếu liên hệ → báo lỗi tại ô. Đủ thì vào chi tiết ticket mới.
  - Lọc `status=SOLVED` rồi tải lại trang → bộ lọc còn nguyên.
  - Không cuộn ngang ở 1280×800 và 1440×900.
- [ ] **Bước 2: Chạy** → FAIL.
- [ ] **Bước 3: Viết mã.** Chép khối từ `ui.mantine.dev` được thì ghi nguồn.
- [ ] **Bước 4: Chạy** lệnh kiểm tra xong và e2e → PASS.
- [ ] **Bước 5:** chụp màn hình từng màn ở 1440×900, đính vào PR.
- [ ] **Bước 6: Commit.**

**Xong khi:** CI xanh, ảnh chụp đủ 6 màn.

---

### Task 5: Màn KTV: việc của tôi, xử lý, chụp ảnh, ký, gửi duyệt (khổ điện thoại trước)

Độ khó: **vừa** (ít màn, quy tắc đã ở Task 2).

**Files:**
- Create: `apps/web/src/pages/ktv/{MyTicketsPage.tsx,MyTicketDetailPage.tsx,ProcessForm.tsx,PhotoPicker.tsx,SignaturePad.tsx,SubmitBar.tsx}`, `apps/web/public/mau/anh-*.webp` (W11), `i18n/vi/ktv.json`.
- Test: `apps/web/src/pages/ktv/SignaturePad.test.tsx`, `apps/web/e2e/ktv.spec.ts`.

**Yêu cầu** (thiết kế B4, đặc tả 10.2 APP-02–APP-09, bảng 10.3):
- Dùng `KtvLayout`.
- **"Việc của tôi"**: thẻ việc sắp theo giờ hẹn rồi giờ gọi vào, có huy hiệu trạng thái và cờ quá hạn.
- **Chi tiết việc** có một nút lớn cho bước tiếp theo (theo `buttonsFor`). Nút chưa có trong bản mẫu (`PAUSE`, `EDIT_APPOINTMENT`, `CALL_BRANCH`, `EDIT_TIMES`) vẫn hiện, bấm thì báo "Có ở bản chính thức".
- **Xử lý:** nhập mô tả vấn đề, nguyên nhân, cách xử lý, linh kiện. Nút "Chụp ảnh" mở bảng chọn 1 trong 4 ảnh mẫu.
- **Ký:** ký KTV và ký cán bộ chi nhánh trên khung toàn màn hình (nhập tên, chức danh của người ký ngân hàng). Nút "Ký lại" xóa nét cũ.
- **Gửi duyệt:** bị chặn thì hiện rõ thiếu gì, theo mã lỗi của gói quy tắc.

- [ ] **Bước 1: Viết kiểm thử thất bại:**
  - `SignaturePad.test.tsx`: vẽ 2 nét giả lập → giá trị là chuỗi SVG path khác rỗng; "Ký lại" → rỗng; khung rỗng thì nút "Xong" bị khóa.
  - `ktv.spec.ts` (giả lập, 390×844), với một ticket đã giao cho `ktv.mb1` (dùng `__mock/reset` rồi giao bằng API giả lập trong bước chuẩn bị):
    - Đi đủ các bước Nhận việc → Khởi hành → Đã đến → Bắt đầu xử lý.
    - Gửi duyệt khi chưa ký → thấy thông báo thiếu chữ ký.
    - Nhập đủ, gắn 2 ảnh, ký 2 chữ ký → Hoàn tất → Gửi duyệt → trạng thái `Chờ duyệt`.
    - Bấm "Tạm dừng" → thấy "Có ở bản chính thức".
    - Không cuộn ngang ở 360×740 và 390×844. Vùng bấm của nút chính cao ít nhất 48px.
- [ ] **Bước 2–4:** chạy FAIL → viết mã → chạy lệnh kiểm tra xong và e2e PASS.
- [ ] **Bước 5:** chụp màn hình mỗi bước ở 390×844, đính vào PR.
- [ ] **Bước 6: Commit.**

**Xong khi:** CI xanh, ảnh chụp đủ các bước.

---

### Task 6: Duyệt, ngân hàng ký, trang mẫu, luồng trọn vẹn và chuẩn bị đưa lên mạng

Độ khó: **vừa**.

**Files:**
- Create: `apps/web/src/pages/approvals/{ApprovalListPage.tsx,ApprovalDetailPage.tsx}`, `pages/bank/{BankSignListPage.tsx,BankSignDetailPage.tsx}`, `pages/samples/{CustomersPage.tsx,EquipmentPage.tsx,ReportsPage.tsx,UsersPage.tsx,SlaPage.tsx}`, `i18n/vi/{approval.json,bank.json,samples.json}`.
- Modify: `apps/web/README.md` (mục "Đưa bản mẫu lên Cloudflare Pages": tạo project, lệnh build `build:demo`, thư mục xuất, bật Access, kiểm `noindex`).
- Test: `apps/web/e2e/{duyet-ky.spec.ts,luong-tron-ven.spec.ts}`.

**Yêu cầu:**
- **TK-08/09:**
  - Danh sách chờ duyệt; chi tiết gồm biên bản, ảnh, chữ ký; nút "Trả lại" (lý do không bắt buộc, D2).
  - Khách hàng `BEFORE_SUBMIT` có thêm nút "Duyệt" (ghi mức hài lòng, nhận xét → `Hoàn thành`).
  - Khách hàng `AT_APPROVAL`/`BOTH` không có nút "Duyệt", chỉ có ô "Nhận xét nội bộ" và dòng "Chờ ngân hàng ký xác nhận" (FR-M5-91).
- **TK-10:** khổ điện thoại trước như màn KTV. Xem biên bản, ảnh, chữ ký hiện trường, chọn mức hài lòng, ký, hoặc "Trả lại".
- **Trang mẫu:** `CU-01`, `EQ-01`, `RP-01`, `AD-01`, `SLA-01`, mỗi trang một bảng dữ liệu giả đọc từ API giả lập. Có dòng chú thích nhỏ "Bản mẫu – chỉ xem".
- **Tiêu đề trang:** mỗi trang có tiêu đề tab trình duyệt dạng `<Tên màn> – VPM Service`.

- [ ] **Bước 1: Viết kiểm thử thất bại:**
  - `duyet-ky.spec.ts`:
    - Điều phối viên duyệt một ticket Ngân hàng B (`BEFORE_SUBMIT`) → `Hoàn thành`.
    - Mở ticket Ngân hàng A (`BOTH`) → không có nút "Duyệt", ghi nhận xét nội bộ được. Ticket xuất hiện ở `nganhang.a`; `nganhang.a` ký → `Hoàn thành`.
    - `nganhang.a` trả lại một ticket khác → `Bị từ chối`, KTV thấy lại trong "Việc của tôi".
  - `luong-tron-ven.spec.ts` (thiết kế B7): `__mock/reset` → thư mới đến (Ngân hàng A) → giao việc → KTV xử lý, ký, gửi duyệt → điều phối viên ghi nhận xét nội bộ → ngân hàng ký → `Hoàn thành`. Dùng nút "Đổi vai trò" để chuyển người. Nhật ký trạng thái đủ dòng.
  - Mỗi trang mẫu mở được bằng `admin` và có ít nhất 10 dòng.
- [ ] **Bước 2–4:** chạy FAIL → viết mã → chạy lệnh kiểm tra xong và e2e PASS.
- [ ] **Bước 5:** chạy `pnpm --filter @vpm/web build:demo`, mở `dist/` bằng `vite preview` và đi luồng trọn vẹn bằng tay một lần. Ghi kết quả vào PR kèm ảnh chụp.
- [ ] **Bước 6: Commit.**

**Xong khi:** CI xanh; `build:demo` chạy được từ `dist/` tĩnh (không cần máy chủ); README có hướng dẫn đưa lên mạng.

---

**Xong đợt 1.3 khi:**
- CI xanh trên `dev` với đủ Task 0–6.
- Luồng trọn vẹn Playwright qua.
- Bản build thường không chứa mã giả lập.
- Trưởng nhóm đã đi luồng bằng tay ở 1440×900 và 390×844, gửi ảnh cho chủ dự án.
- Sau khi chủ dự án đồng ý và đưa danh sách email (W-Q1): bản mẫu lên Cloudflare Pages có khóa Access. Việc này không chặn việc gộp các task.

## Để lại cho đợt sau

- **Đợt 1.4, giao diện quản trị GĐ1 nối API thật** (trước đây ghi là nội dung đợt 1.3 trong kế hoạch đợt 1.2):
  - `AUTH-02`, `AD-01` … `AD-06`, `CU-01`, `CU-02`, `EQ-01` … `EQ-03`, `SLA-01`, `SLA-02`, chạy trên khung của đợt này.
  - Tệp ngôn ngữ `en` (FR-M1-07).
  - Đổi kiểu tạm khách hàng, thiết bị, SLA sang schema thật khi đợt 1.2 Task 5–7 gộp.
- **Sau góp ý của ban giám đốc:** sửa giao diện và quy trình theo góp ý, trên chính mã này.
- **GĐ3:** nối màn ticket và KTV vào API thật; máy chủ dùng `@vpm/ticket-rules`; camera, hàng chờ mất sóng, Capacitor.

## Giao việc

| Task | Độ khó | `--model` agy | Người soát | Lý do chọn effort | Phụ thuộc |
|---|---|---|---|---|---|
| 0 | – | trưởng nhóm | agy Carbon soát chéo cùng kế hoạch | Tài liệu chuẩn giao diện | Chủ dự án duyệt kế hoạch |
| 1 | phức tạp | `gemini-4-neon-high` | Codex Astra high; `reviewer` Opus lượt 1; bảo mật Codex Sol (Cloudflare + vbsec) cho lớp gọi API, phiên, `next` | Ghép nhiều công cụ; lỗi phiên, CSRF, rò mã giả lập vào bản thật dễ lọt | 0 |
| 2 | vừa | `gemini-4-neon-medium` | Codex Sol medium | Kết quả ghi sẵn theo bảng, sai là kiểm thử đỏ | – (song song Task 1) |
| 3 | phức tạp | `gemini-4-neon-high` | Codex Astra high; `reviewer` Opus lượt 1 | Phạm vi giả lập sai là lộ dữ liệu âm thầm; nhiều endpoint | 1, 2 |
| 4 | phức tạp | `gemini-4-neon-high` | Codex Sol medium (mã) + Codex `gpt-6.1-terra` medium (giao diện, ảnh chụp); trưởng nhóm tự chụp kiểm | Nhiều màn; lỗi giao diện kiểm thử khó bắt | 3 |
| 5 | vừa | `gemini-4-neon-high` | như Task 4 | Khổ điện thoại, ô ký tay; lỗi hiển thị dễ lọt | 3 (song song Task 4) |
| 6 | vừa | `gemini-4-neon-medium` | Codex Sol medium + Codex `gpt-6.1-terra` medium | Màn đơn giản hơn, có e2e luồng trọn vẹn | 4, 5 |

- Không dùng Carbon nếu chủ dự án chưa đồng ý (theo cập nhật 13/12/2026 ở kế hoạch đợt 1.2).
- Đợt này chạy song song được với đợt 1.2 Task 5–8: hai bên sửa khác thư mục, chỉ chung `pnpm-lock.yaml`, `eslint.config.js`, `.github/workflows/ci.yml`. Task gộp sau giải xung đột các tệp đó: hợp nhất `dev` mới nhất, chạy lại `pnpm install`, không sửa tay `pnpm-lock.yaml`.
- Task 4 và 5 chạy song song được; xung đột chỉ ở `i18n/vi/*.json` và `nav-items.ts`.
- PR Task 0 và Task 1 (`docs/thiet-ke/**`, `.github/**`) do chủ dự án gộp; các task khác trưởng nhóm gộp.

Mỗi issue chép nguyên task tương ứng, kèm lệnh kiểm tra xong và prompt giao việc:

> Đọc `AGENTS.md`, rồi làm issue #<số> theo `docs/plans/gd1/1-3-khung-web-ban-mau.md` Task <N>. Đọc cả các mục Quyết định kỹ thuật, Ràng buộc chung, Điểm cần soát, thiết kế `docs/thiet-ke/giao-dien/ung-dung-web.md` và `docs/thiet-ke/giao-dien/DESIGN.md`. Được dùng skill `ui-ux-pro-max`; chỗ nào khác `DESIGN.md` thì theo `DESIGN.md`. Tạo nhánh `gd1/<số>-<mô-tả>` từ `dev`, viết kiểm thử trước, chạy lệnh kiểm tra xong và dán kết quả. Mở PR vào `dev` theo mẫu, ghi `Closes #<số>`, đính ảnh chụp màn hình nếu task yêu cầu. Lỗi môi trường hoặc công cụ quá 15 phút thì commit, push và báo cáo hiện tượng. Chỗ đặc tả hoặc kế hoạch không rõ: dừng và hỏi trong issue. Báo cáo cuối: `ĐẠT` hoặc `CHƯA ĐẠT` + lý do, và `TIẾP THEO`.
