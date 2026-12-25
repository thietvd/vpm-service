# GĐ1 đợt 1.4 – Giao diện quản trị GĐ1 nối API thật

> Mỗi task là một issue GitHub, nhãn `gđ1` và độ khó. Trưởng nhóm giao sau khi chủ dự án duyệt kế hoạch. Worker đọc `AGENTS.md`, task, các quyết định và điểm cần soát bên dưới. Viết kiểm thử trước. Theo dõi tiến độ trên issue.

## Mục tiêu

Người quản trị đăng nhập, cấp tài khoản, lập cây trạm và nhóm KTV, khai báo khách hàng, lịch, SLA, nhập máy và kiểm tra nhật ký ngay trên web. Điều phối viên quản lý nhóm trong phạm vi trạm, sửa liên hệ, tra máy và xem nhật ký theo quyền. Nghiệm thu **15 màn hình** bằng trình duyệt gọi NestJS thật, cả tiếng Việt và tiếng Anh.

Dùng lại khung [đợt 1.3](1-3-khung-web-ban-mau.md) và API [đợt 1.2](1-2-nen-tang-api.md). Bản mẫu vẫn đi trọn luồng ticket bằng MSW. Ba thay đổi máy chủ của đợt này là gắn loại client vào phiên (việc 35), che tên đăng nhập dạng email trên nhật ký (#53 mục 6) và kiểm phiên bản khi sửa sáu loại bản ghi (#153).

**Căn cứ**

- [Đặc tả](../../dac-ta-he-thong-vpm.md) tại `a8dc084`, mục 3, 4.2 (D3, D9, D10, D12, D35–D54), 5.1–5.4, 6.2–6.4, 7–9, 11, 16.1 việc 33–35 và 16.2 dòng 2–3.
- [Kiến trúc](../../thiet-ke/kien-truc.md) mục 3.1, 4–5, [ứng dụng web](../../thiet-ke/giao-dien/ung-dung-web.md) phần A và B7–B10, [DESIGN.md](../../thiet-ke/giao-dien/DESIGN.md).
- Controller M1–M4, `packages/shared/src/{api.ts,permissions.ts,catalog.ts,settings.ts,schemas/}`, #53, #61, #81 và [REVIEW.md](../../../REVIEW.md). Đối chiếu các kết luận đã chốt bên dưới trước khi giao.

## Quyết định kỹ thuật của đợt

| # | Quyết định |
|---|---|
| K1 | Dùng React, Mantine, React Router, TanStack Query, i18next, Vitest và Playwright đã có. Không thêm thư viện. Giữ TypeScript strict. `@vpm/shared` cung cấp schema, kiểu và mã. Hàm HTTP thuần ở `@vpm/api-client`. Hook ở `apps/web/src/queries/`. Component chỉ dựng màn và nhận thao tác. |
| K2 | Web gọi cùng origin, tiền tố `/api/v1` (bỏ trong các bảng). Vite dev và preview bản thường chuyển tiếp `/api` tới NestJS. Giữ nguyên `Origin`, cookie `vpm_session` và đường dẫn. Đặt `APP_ORIGIN` trùng origin của **web**, kể cả cổng. Bản mẫu dùng origin riêng, không chuyển tiếp. |
| K3 | Việc 35 dùng `X-VPM-Client: app` **chỉ ở POST /auth/login**. Giữ cách đọc hiện có (bỏ khoảng trắng hai đầu, không phân biệt hoa thường, đúng `app` là `APP`, còn lại kể cả thiếu là `WEB`). Web không cần gửi. Dùng lại header để kiểm được hai loại phiên qua cùng luồng đăng nhập, giữ nguyên `loginSchema` và cookie. Cách khai này chưa xác minh được thiết bị ở lần đăng nhập. GĐ3 chốt cách app khai chính thức. Không suy loại client từ kích thước màn hình. |
| K4 | `createHttp` là nơi duy nhất gọi fetch trong ứng dụng. Giữ `credentials: 'include'`. Lấy CSRF từ `user.csrf_token` khi đăng nhập, từ `MeDto.csrf_token` khi đọc lại phiên. Mọi yêu cầu ghi trừ login gửi `X-CSRF-Token`, kể cả multipart. Không tự gửi lại lệnh ghi khi gặp lỗi. Phân biệt 204, JSON, tệp Excel. |
| K5 | Tách route theo giá trị lúc build `import.meta.env.VITE_MOCK_API === '1'`. Giữ hai điểm nhập động MSW ở `main.tsx`, `demo-bridge.tsx` và lệnh cấm nhập của 1.3 W4. Bản mẫu giữ menu, trang mặc định, `routes/samples.tsx`, ticket và KTV. Bản thường chỉ đăng ký các màn ở bảng dưới. Không gọi dashboard, thư, báo cáo, API M5 hay `/__mock` khi chạy thật. |
| K6 | Dùng `me.permissions` cho menu, route, nút và truy vấn phụ. Dùng `me.stations.all` hoặc `ids` đã mở rộng, giữ riêng trạm gán trực tiếp trong `UserDto.station_ids`. Không suy quyền từ tên vai trò. Kiểm cả tài khoản kiêm nhiệm và vai trò tự tạo. Máy chủ kiểm lại từng yêu cầu, kể cả khi gọi thẳng bằng id. |
| K7 | Dùng khóa và quy tắc làm mới bên dưới. Truyền `signal` qua client. Task 5 quản lý thay đổi phiên, quyền và trạm tập trung qua `scopeSeq`. Mọi màn bỏ phản hồi cũ, kể cả khi cùng id người dùng. |
| K8 | Dùng `Page<T>` cho người dùng, nhật ký, khách hàng, liên hệ khách hàng, thiết bị, lịch sử ticket và nhật ký máy. Gửi `page` từ 1, `page_size` mặc định 50, tối đa 200. Hiện đúng `total`. Đổi lọc về trang 1. Tra cứu tham chiếu phải tìm được cả trang sau. Danh sách nhỏ trả mảng như controller. Không tự thêm phân trang vào hợp đồng mảng. |
| K9 | Trường gửi theo schema đầu vào, tách khỏi DTO đọc. Giữ `false`, `0`, `null` và trường bỏ qua đúng nghĩa. Thời điểm hiện `dd/MM/yyyy HH:mm` theo `+07:00`. Ngày thuần giữ `YYYY-MM-DD` khi gửi, không đổi ngày qua UTC. Mã nghiệp vụ giữ nguyên khi truyền. |
| K10 | Hai bộ chữ `i18n/{vi,en}/<khu-vực>.json`. Dịch lỗi theo `code`, mã lạ dùng `errors:UNKNOWN`. Dùng đường dẫn trường đã kiểm để đặt lỗi dưới ô. Không in `message`, JSON lỗi, token hay nội dung trường bí mật. Không đưa mật khẩu, BIOS vào Query cache, kể cả biến và kết quả mutation. Giữ trong bộ nhớ cục bộ tối thiểu, xóa khi đóng, đổi bản ghi hay kết thúc phiên. |

### Khóa truy vấn và làm mới dữ liệu (K7)

- Bản thật dùng `[nhóm, tênHàmĐọc, userId, ...thamSố]`, nối id cha, id bản ghi rồi query gồm cả trang nếu có. Giữ `query ?? null` của các hook list. Chỉ bật khi có phiên hợp lệ, đã đổi mật khẩu và đủ quyền. Không đưa token vào khóa. Sau ghi thành công dùng `queryClient.invalidateQueries({ queryKey: [nhóm] })` theo tiền tố, kể cả nhật ký `['audit']`. Không ghép các nhóm vào một khóa. Kiểm cả truy vấn đang mở và lần trở lại màn đã lưu cache.
- Giữ nguyên bốn nhánh `['org', 'listStations']`, `['org', 'listCandidates']`, `['org', 'listUsers']`, `['org', 'listCatalog']` trong `queries/org.ts`. Chi tiết người dùng dùng `['org', 'getUser', userId, id]`. Các nhóm còn lại là `customers`, `sla`, `equipment`, `audit`, `preferences`, `teams`, `roles`, `settings`. Tất cả truy vấn EQ-01 và EQ-02 dùng chung `equipment`, kể cả tra nhanh, chi tiết, module, liên hệ, ticket và nhật ký máy. Tên bộ tệp `equipment-detail` không phải khóa cache.
- Khi đổi `scopeSeq`, dựng lại cây màn được bảo vệ và đóng cả hộp thoại, ngăn kéo, xóa dữ liệu tạm. Hủy công việc đang chờ, bỏ qua kết quả đọc hoặc ghi từ phạm vi cũ trước khi cập nhật cache, mở hộp thoại hay điều hướng. Không tự gửi lại lệnh ghi. Mỗi task kiểm bằng cache có sẵn và phản hồi đến muộn, dùng đúng tiền tố của bên đọc kể cả khi bên đọc được giao sau.

### Bảng route bản thường

Giữ các đường dẫn đã có. Trang con dùng id nguyên dương 32-bit theo Task 5. Cột `nav` ghi khóa tiêu đề ở cả hai ngôn ngữ. Menu trái dùng cùng khóa, xếp theo `order` tăng dần sau khi lọc quyền. Dấu – là màn không có mục riêng trên menu. Các thao tác bên trong còn kiểm theo task.

| Màn | Đường dẫn web | Quyền | `nav` | `order` | Task |
|---|---|---|---|---|---|
| AUTH-01 | `/dang-nhap` | Công khai | `nav:login` | – | 5 |
| AUTH-02 | `/tai-khoan` | Đã đăng nhập. Khi buộc đổi mật khẩu chỉ mở phần đổi mật khẩu và đăng xuất | `nav:account` | 120 | 5 |
| AD-01 | `/nguoi-dung` | `user.manage` hoặc `role.manage`, tách hai thẻ | `nav:users` | 40 | 8A, 8B |
| AD-02 | `/tram` | `station.manage` | `nav:stations` | 50 | 7A |
| AD-03 | `/danh-muc` | `catalog.manage` | `nav:catalog` | 70 | 9 |
| AD-04 | `/cau-hinh` | `settings.manage` | `nav:settings` | 80 | 9 |
| AD-05 | `/nhat-ky` | `audit.view` | `nav:audit` | 110 | 6 |
| AD-06 | `/nhom-ktv` | `team.manage` theo mục 8. `team.view` riêng chỉ cho phép đọc API nhóm theo phạm vi | `nav:teams` | 55 | 7B |
| CU-01 | `/khach-hang` | `customer.view`, COORD chỉ xem | `nav:customers` | 10 | 10 |
| CU-02 | `/khach-hang/:id` | `customer.view`, COORD chỉ thêm, sửa liên hệ và không xem cấu hình | `nav:customerDetail` | – | 10 |
| EQ-01 | `/thiet-bi` | `equipment.view` | `nav:equipment` | 20 | 12 |
| EQ-02 | `/thiet-bi/:id` | `equipment.view` | `nav:equipmentDetail` | – | 13 |
| EQ-03 | `/thiet-bi/nhap` | `equipment.manage` | `nav:equipmentImport` | 30 | 14 |
| SLA-01 | `/sla` | `sla.manage` | `nav:sla` | 90 | 11 |
| SLA-02 | `/lich-lam-viec` | `sla.manage` | `nav:calendars` | 100 | 11 |

## Câu hỏi đã chốt với chủ dự án

Trưởng nhóm chép kết luận liên quan vào từng issue. Giữ số câu hỏi của bản soát lượt 1.

| # | Kết luận | Task bị ảnh hưởng |
|---|---|---|
| Q1 | **✔ Đã chốt 18/12/2026:** Migration 0013 thu hồi một lần mọi phiên cũ đang mở, gán `client_type = 'WEB'` cho mọi dòng cũ rồi áp `NOT NULL` và `CHECK`. Người dùng phải đăng nhập lại vì không thể nhận diện phiên APP cũ. | 1 |
| Q3 | **✔ Đã chốt 18/12/2026:** Theo mục 8 tại `a8dc084`, COORD mở CU-01 chỉ xem bằng `customer.view`. Tại CU-02 chỉ được thêm, sửa liên hệ bằng `contact.manage`, không xem cấu hình khách hàng. | 5, 10, 15 |
| Q4 | **✔ Đã chốt 18/12/2026:** Giữ quyền API, không thêm endpoint tra cứu. Chỉ tải tham chiếu khi đủ quyền theo `me.permissions`. Khi thiếu, khóa ô chọn, giữ giá trị hiện có và dùng tệp ngôn ngữ để nêu rõ quyền cần cấp thêm. | 7A, 7B, 8A, 8B, 10–13, 15 |
| Q5 | **✔ Đã chốt 18/12/2026:** Giao diện chỉ lưu mã liệt kê và cờ boolean trong danh sách trắng của Task 6 vào `filters_json`. Loại tìm tự do, mọi ID và khoảng ngày. | 6–14 (các danh sách), 15 |
| #53 mục 6 | **✔ Đã chốt 18/12/2026:** Trong `GET /audit`, chỉ che `username` dạng email khi thiếu `user.manage`, cùng điều kiện quyền như `email` và `phone`. Xét riêng từng giá trị cũ và mới. | 1, 6, 15 |
| #153 | **✔ Đã chốt 23/12/2026:** Kiểm phiên bản ở máy chủ bằng cột `version` và `base_version`, làm trước 8B và 10. Đổi vai trò, trạm của người dùng và đổi quyền của vai trò cũng tăng phiên bản, đăng nhập thì không. | 8V, 8B, 10 |

Đợt 1.2 đã bỏ phân biệt kiểu ký A/B/C trong cấu hình khách hàng (15/12/2026). D38, D45 và cách xác định loại client sau đăng nhập đã chốt. Việc 34 đã có ở `equipment-audit-scope.service.ts` qua #83. Không giao lại việc 34 hay phần đã gộp của #81.

## Ràng buộc chung

- Đường dẫn rút gọn trong task tính từ `apps/web/src/`. `e2e/`, `test/` của web tính từ `apps/web/`. `client/` là `packages/api-client/src/`. `M1/` là `apps/api/src/modules/m1-platform/`. Tệp ghi trong task được tạo nếu chưa có. Không sửa ngoài danh sách. Không sửa migration đã gộp.
- **Kiểm thử trước**. Viết các ca dưới từng task. Chạy riêng tệp mới, ghi ca đỏ và lý do. Lỗi thiếu công cụ không tính. Viết mã, chạy lại và kiểm rằng bỏ riêng phần sửa thì ca tương ứng đỏ. Với hành vi đã có, ghi là kiểm thử hồi quy. Không hạ điều kiện kiểm.
- **Lệnh A** chạy từ gốc, từng lệnh phải xanh. `pnpm lint`, `pnpm typecheck`, `pnpm build`, `pnpm test`, `pnpm design:lint`, `pnpm --filter @vpm/web test:build`, `pnpm --filter @vpm/web e2e`. Lệnh cuối chạy bản mẫu. Kiểm thử API trong `pnpm test` dùng PGlite, CI `api-postgres` chạy lại trên PostgreSQL 17.
- **Lệnh B** gồm toàn bộ A rồi `pnpm --filter @vpm/web e2e:real` (Task 4). Kể cả khi chạy riêng một spec để kiểm đỏ trên worktree mới, script này tự build `@vpm/shared`, `@vpm/email-parser`, biên dịch máy chủ kiểm thử rồi build lại web bản thường vì `e2e` ghi bản mẫu vào `dist/`. Task 4 và mọi PR sau khi Task 4 gộp chạy B. Chạy Playwright một worker như #61. Dán kết quả từng lệnh vào PR.
- **Màn hình** dùng token từ `DESIGN.md`, `AppLayout`, bảng có tiêu đề ghim trên máy tính, thẻ hoặc khối xếp dọc trên điện thoại. Có `LoadingState`, `EmptyState` hướng dẫn bước tiếp hoặc xóa bộ lọc, `ErrorState` cho thử tải lại. Khóa nút khi đang lưu. Giữ dữ liệu nhập an toàn khi lỗi. Có nhãn, tiêu điểm và thao tác bàn phím.
- **Bẫy chữ viết cứng** Chép vào mọi issue giao diện, gồm Task 5–14. ESLint chỉ bắt chữ trực tiếp trong JSX và literal ở `label`, `placeholder`, `title`, `aria-label`, `description`. Soát cả biến, tiêu đề cột, mảng `data` của Mantine, nhãn `Select`, `SegmentedControl`, `Tabs`, chuỗi nội suy và thông báo. Đổi vi ↔ en và đối chiếu chữ thực tế trên màn, kể cả lỗi và nhãn trợ năng.
- **Ảnh** đính vào PR, không đưa vào kho. Mỗi cảnh ghi trong task chụp ở **1440×900 và 390×844**. Từ Task 3, mỗi PR giao diện có ví dụ cả vi và en. Kiểm thêm 1280×800, 360×740 bằng Playwright. Ở cả bốn khổ, kiểm tràn và khung nhìn trên trang, thẻ, hộp thoại và ngăn kéo. Không cuộn ngang, không cắt chữ, ô cuối và nút lưu không bị che. Chỉ ở hai khổ điện thoại (390×844, 360×740), kiểm cỡ chữ ô nhập từ 16px và vùng bấm ít nhất 48×48px.
- Chỉ dữ liệu tự dựng. Không đọc `reference/`. Không lưu thông tin cá nhân hoặc bí mật trong URL trang, `next`, log, ảnh, trace, video, báo cáo lỗi hay tệp kèm PR. Chỉ áp quy tắc dữ liệu mẫu của #61 trong MSW. Không thêm dữ liệu thật để kiểm thử.

---

### Task 1 – Gắn loại client vào phiên và che tên đăng nhập dạng email trong GET /audit

**Phức tạp.** Mục 3.3, 16.1 việc 35, FR-M1-01, 05, D3, Q1 và #53 mục 6. **Chủ dự án gộp** vì có migration và mã kiểm quyền.

**Tệp được sửa**

- `apps/api/src/common/request-context.ts`, `M1/{schema.ts,auth.controller.ts,auth.service.ts,audit.controller.ts,core/session.service.ts,core/auth.guard.ts}`.
- `apps/api/src/migrations/0013_*.sql` và metadata Drizzle phát sinh (`meta/_journal.json`, snapshot mới). Số tiếp theo tính từ `0012_m2_branch_type_nullable` trên nhánh hiện tại.
- `apps/api/test/{audit.test.ts,helpers/rbac.ts,m1/auth.e2e.test.ts,m1/caller-verification.test.ts,m1/audit.e2e.test.ts,m1/session-migration.test.ts,m3/sensitive.e2e.test.ts,m3/export.e2e.test.ts,m3/import-equipment.e2e.test.ts}`.

**Kiểm thử viết trước**

1. Cùng tài khoản có `equipment.view_sensitive`, hai bộ cookie độc lập. Tạo máy có đủ bốn giá và BIOS tự sinh. Đổi giá để có cả giá trị cũ và mới. Kiểm từng dòng dưới cả khi gửi header ngược và khi bỏ header.

| Lúc login | Header ở yêu cầu sau | Nguồn ghi nhật ký | Đọc danh sách, chi tiết và BIOS | Giá ở `/equipment/:id/log` và `/audit` |
|---|---|---|---|---|
| Không khai hoặc `web` | `app` | WEB | Có bốn giá, đọc BIOS riêng được | Thấy giá |
| `app` | `web` | APP | Không có khóa giá, BIOS 403 | `***`, giữ null |
| WEB thiếu quyền nhạy cảm | `app` hoặc `web` | WEB | Không có khóa giá, BIOS 403 | `***`, giữ null |

2. Kiểm trực tiếp `user_session.client_type`, nguồn `LOGIN_OK`, ghi hồ sơ và đăng xuất. Qua lần cập nhật `last_seen_at` và đổi mật khẩu, loại phiên giữ nguyên. Đăng nhập lại kèm cookie cũ tạo phiên mới, cookie cũ trả 401. Thử cả header `APP` lúc login.
3. Lặp hai chiều trên POST/PUT máy, tải mẫu, nhập thử, nhập thật, xuất Excel. APP gửi giá hoặc BIOS, kể cả trường nhạy cảm có giá trị null trong JSON, bị 403. Không gửi thì giữ giá và BIOS khi sửa. Tệp xuất APP không có cột giá. Không tệp xuất nào có BIOS. Kiểm cả nguồn nhật ký ghi thành công và không phát sinh ghi khi bị chặn.
4. Chạy migration trên CSDL mới và CSDL trước 0013 có cả phiên mở và phiên đã thu hồi. Mọi dòng cũ có loại WEB, phiên mở bị thu hồi, mốc thu hồi cũ không đổi. Cookie cũ trả 401. Đăng nhập lại tạo phiên đúng loại. Kiểm cột không có mặc định, từ chối thiếu giá trị, null và loại khác. Giữ các ca CSRF, hết hạn, thu hồi và chạy đua trên PostgreSQL.
5. Gọi `AuditController.list` với người dùng hợp lệ nhưng thiếu `req.authSession` → 401, như khi thiếu `req.user`.
6. Dựng các dòng `entity='user'`, `field='username'`. Lần lượt email → tên thường, tên thường → email có dấu cộng và chữ hoa, null → email, email → null, hai tên thường. Kiểm cả trang 2, có và không lọc thực thể.
7. COORD và vai trò chỉ có `audit.view` thấy `***` ở riêng vế dạng email. ADMIN và vai trò tự tạo có cả `audit.view`, `user.manage` thấy giá trị thật. Giữ tên thường và null. Tạo người dùng qua API, đối chiếu với `email`, `phone` trên DTO và kiểm dữ liệu gốc không đổi. Giữ số dòng, thứ tự, nguồn, các điều kiện che `email`, `phone`, cấu hình, giá và phạm vi trạm. Kiểm trường khác tên tương tự không bị che theo quy tắc này.

**Làm**

- Khai báo `user_session.client_type` kiểu text với `.notNull()`, không `.default()`, và CHECK có tên như dưới đây trong `M1/schema.ts`. Chạy `pnpm --filter @vpm/api db:generate`. Giữ nguyên `meta/` vừa sinh, sửa riêng SQL `0013_*.sql` thành ba bước theo Q1. Không thêm cột bắt buộc ngay trên bảng có dữ liệu.

```sql
ALTER TABLE "user_session" ADD COLUMN "client_type" text;
--> statement-breakpoint
UPDATE "user_session"
SET "revoked_at" = COALESCE("revoked_at", CURRENT_TIMESTAMP), "client_type" = 'WEB'
WHERE "client_type" IS NULL;
--> statement-breakpoint
ALTER TABLE "user_session"
  ALTER COLUMN "client_type" SET NOT NULL,
  ADD CONSTRAINT "user_session_client_type_check" CHECK ("client_type" IN ('WEB', 'APP'));
```

- Ghi tác động buộc đăng nhập lại, cách nâng cấp và hoàn tác trong PR. Không phục hồi phiên đã thu hồi. Không suy loại từ log, IP hay user-agent.
- Trong `request-context.ts` xuất `type ClientType = 'WEB' | 'APP'` và `loginClientType(req: RequestWithActor): ClientType` theo K3. Chỉ controller login gọi hàm này, thu hẹp `LoginRequestMeta.source` thành `ClientType`. Dùng cùng `meta.source` cho audit và `SessionService.create(userId: number, ip: string | null, userAgent: string | null, clientType: ClientType, tx: Db = this.db)`. Sửa cả các lời gọi trực tiếp trong kiểm thử. `validate` đọc cột mới, trả `AuthSessionContext.clientType: ClientType`, guard đặt `req.authSession`. `actorFrom` và `callerFrom` dùng loại phiên. Thiếu ngữ cảnh phiên trên đường cần đăng nhập thì từ chối. Giữ nguồn `SYSTEM` và `EMAIL`.
- M3 đã dùng `caller.actor.source`. Trong `AuditController.list`, trả 401 `UNAUTHENTICATED` nếu thiếu `req.user` hoặc `req.authSession`. Chỉ cho thấy giá khi có `equipment.view_sensitive` và phiên WEB, kể cả ADMIN. Không thay bộ lọc trạm. Không cần thêm loại client vào `MeDto`.
- Trong SELECT SQL tham số hóa, chỉ thêm nhánh che khi `!canManageUser` và `entity = 'user' AND field = 'username'`. Kiểm riêng mẫu email trên `old_value` ở `oldValueSelect` và `new_value` ở `newValueSelect`. Giữ điều kiện che `email`, `phone` hiện có. Dùng mẫu nhận diện email đang có ở `apps/api/src/common/mask-pii.ts` làm căn cứ, kiểm tương thích PostgreSQL. Giữ giao dịch đọc và `whereClause` chung.

**Bẫy** Các ca cũ đặt `app` trên yêu cầu nghiệp vụ. Trong `apps/api/test/helpers/rbac.ts` mở rộng chữ ký thành `createAndLoginUser(db: Db, server: Server, opts: InsertTestUserOptions & { roleCodes?: string[]; stationIds?: number[]; clientType?: 'WEB' | 'APP' }): Promise<LoggedInTestUser>`. Chỉ khi có `opts.clientType` mới đặt `X-VPM-Client` tương ứng trên POST login, mặc định bỏ header (WEB). Chuyển khâu dựng phiên sang login APP, giữ toàn bộ kiểm tra cũ. Ca WEB gửi `app` và APP gửi `web` phải cùng đỏ trên cách đọc header cũ. Không in cookie, mật khẩu hay thân phản hồi khi kiểm thất bại (#86). Dùng chung một điều kiện nhận diện cho hai vế sẽ che cả tên thường. Không sửa tên tài khoản ở API khác, không sửa dữ liệu ghi, không đổi `filters_json`.

**Kiểm tra xong** Chạy riêng `pnpm --filter @vpm/api test m1/session-migration.test.ts m1/audit.e2e.test.ts m1/auth.e2e.test.ts m3/sensitive.e2e.test.ts`, sau đó chạy A và kiểm job `api-postgres`. Soát cả SQL mới.

### Task 2 – Thay kiểu tạm M2, M3, M4 và giữ luồng bản mẫu

**Phức tạp.** Thiết kế A2, B7, B10 và 1.3 W4–W8.

**Tệp được sửa**

- `client/{index.ts,endpoints/customers.ts,endpoints/equipment.ts,endpoints/sla.ts}`. Bỏ `client/tam/{customer,equipment,sla}.ts` khi chuyển hết nơi dùng. Thêm `packages/api-client/test/lists.test.ts`.
- `queries/{customers,equipment,sla}.ts`, `pages/samples/{CustomersPage,EquipmentPage,SlaPage}.tsx`, `pages/tickets/{TicketCreatePage,TicketCreatePage.test}.tsx`, `i18n/vi/samples.json` (và `i18n/en/samples.json` nếu Task 3 đã gộp).
- `mock/db/{seed,seed.test,selectors,store,store.test}.ts`, `mock/handlers/{customers,equipment,sla,tickets,org.test,scope.test,tickets.test}.ts`, `e2e/trang-mau.spec.ts`.

**Kiểm thử viết trước**

1. Từ `fetchImpl` kiểm đường dẫn, query, cả `active=false`, `has_sla=false`, `has_modules=false`, mã có số 0 đầu và `signal`. Kiểm cùng kiểu khi gọi MSW. Khách hàng có `alias=null`, máy không có chi nhánh, model hoặc SLA, mức chưa có cam kết vẫn hiện được.
2. Bản mẫu giữ 3 khách hàng, 60 máy với ADMIN, 20 máy với điều phối viên một trạm, 4 mức SLA. Kiểm `mock/handlers/org.test.ts` trả đúng `CustomerDto` với `level` có thể null, không có trường ký cho cả ADMIN và COORD. Trong `e2e/trang-mau.spec.ts`, cả hai thấy cột mức khách hàng, không còn cột kiểu ký.
3. Tạo ticket tay, mô phỏng thư, giao, xử lý, ký và trả lại như #61. Kiểm bộ dữ liệu lưu theo phiên bản cũ không làm hỏng lần mở tiếp theo.

**Làm**

| Hàm xuất từ `@vpm/api-client` | Hook xuất từ `queries/{customers,equipment,sla}.ts` | Dữ liệu `T` từ `@vpm/shared` |
|---|---|---|
| `listCustomers(http, query?: Partial<ListCustomersQuery>, signal?)` | `useListCustomers(query?: Partial<ListCustomersQuery>, enabled?)` | `Page<CustomerDto>` |
| `listBranches(http, customerId: number, signal?)` | `useListBranches(customerId: number \| null \| undefined, enabled?)` | `BranchDto[]` |
| `listEquipment(http, query?: Partial<ListEquipmentQuery>, signal?)` | `useListEquipment(query?: Partial<ListEquipmentQuery>, enabled?)` | `Page<EquipmentListItemDto>`, đủ bộ lọc Task 12 |
| `listSlaLevels(http, signal?)` | `useListSlaLevels(enabled?)` | `SlaLevelDto[]`, hai nhánh cam kết đều có thể null |

Ở đây và các task sau, `http: Http`, `signal?: AbortSignal`, `enabled?: boolean` mặc định true. Hàm HTTP trả `Promise<T>`, hook đọc trả `UseQueryResult<T, Error>` của TanStack Query. Giữ named export và khóa K7 khi mở rộng tệp. Theo thứ tự bảng trên, giữ nguyên `['customers', 'listCustomers', userId, query ?? null]`, `['customers', 'listBranches', userId, customerId ?? null]`, `['equipment', 'listEquipment', userId, query ?? null]`, `['sla', 'listSlaLevels', userId]`. `useListBranches` chỉ chạy khi có id hợp lệ. Task 8A, 11 gọi trực tiếp các hook này. Màn thật truyền `enabled` theo Q4, giữ hành vi bản mẫu.

- Đổi cả query schema trong handler sang shared. Dựng đủ DTO và thời điểm từ `seeded_at`. Đổi nơi đọc tên phẳng sang `customer.name`, `station.name`, `branch?.name`, `branch?.address`. Khi tạo bản sao ticket mẫu, giữ tên trường của ticket và kiểm giá trị có thể null trước khi chuyển. Tăng `MOCK_DB_VERSION` khi đổi cấu trúc lưu.
- Chỉ giữ `signature_stage` nội bộ trong `mock/db` cho luồng ticket mẫu M5. Handler khách hàng dựng đúng các trường DTO. Trong `pages/samples/CustomersPage.tsx` thay cột “Kiểu ký” bằng `level`, thay khóa `samples:customers.columns.signatureStage` bằng `samples:customers.columns.level` cho cả ADMIN lẫn COORD. Dùng `samples:customers.levels.VIP`, `samples:customers.levels.MEDIUM`, `samples:customers.levels.NORMAL` theo `CUSTOMER_LEVELS`, null dùng `ticket:emptyValue`. Kiểm đủ ba giá trị và null. PR gộp sau giữa Task 2 và 3 đồng bộ cả tiêu đề và ba nhãn vi/en.

**Bẫy** Không ép kiểu để giấu thiếu trường. Không đổi quy tắc ticket hay thêm giá vào dữ liệu mẫu.

**Kiểm tra xong** Chạy riêng `pnpm --filter @vpm/web e2e trang-mau.spec.ts luong-tron-ven.spec.ts`, sau đó chạy A. **Ảnh** Ba trang mẫu, cột mức khách hàng và tạo ticket chọn máy ở 1440×900 và 390×844.

### Task 3 – Tệp tiếng Anh và dịch lỗi dùng chung

**Vừa.** FR-M1-07, #61, thiết kế A2–A3.

**Tệp được sửa** `i18n/{index.ts,api-error.ts,resources.test.ts,api-error.test.ts,vi/errors.json,vi/auth.json,en/*.json}`, `components/{ErrorState,LanguagePicker,TicketHistory,TicketHistory.test}.tsx`, `pages/LoginPage.tsx`, `mock/browser.ts`, `mock/ui/{en.json,photo.en.json,PhotoSource.tsx,PhotoSource.test.tsx}`, `e2e/ngon-ngu-mau.spec.ts`. Chỉ tạo tệp en đối ứng các namespace hiện có. Task sau tự thêm cặp tệp của mình.

**Kiểm thử viết trước**

- So cây khóa, số lượng biến nội suy và chuỗi không rỗng giữa hai bộ, kể cả tệp mẫu riêng. Kiểm trực tiếp JSON để fallback vi không che khóa thiếu. Xóa thử một khóa en hoặc đổi tên biến phải đỏ.
- Duyệt `API_ERROR_CODES`, mọi mảng `M1_*_ERROR_CODES`, M2, M3, lỗi và cảnh báo Excel trong `packages/shared/src/api.ts` ở cả hai ngôn ngữ. Thử 422 D45, `AUDIT_RANGE_INVALID`, `PASSWORD_POLICY`, 429 có và không có `details.reason='LOCK_TIMEOUT'`, mã lạ, lỗi mạng và lỗi có dữ liệu nhạy cảm giả trong message. Kiểm riêng `details.field`, `issues` có chỉ số mảng, đường dẫn lạ, lý do mật khẩu lạ, cảnh báo và `EQUIPMENT_HAS_ERRORS` không có cột.
- Đổi ngôn ngữ khi đang hiện lỗi, nhãn thay ngay. Kiểm `TicketHistory` cả bảng và thẻ với `LEFT`, `RIGHT`, null. Trong `mock/ui/PhotoSource.test.tsx` tự đăng ký bundle `demo` vi/en cho i18n của kiểm thử, kiểm bản dịch và nhãn ảnh khi đổi ngôn ngữ. Playwright chuyển vi → en ở `/dang-nhap`, kiểm lỗi đăng nhập sai, đăng nhập KTV, mở lịch sử và bộ chọn ảnh ở `/viec-cua-toi/:id`. Đăng xuất về `/dang-nhap` rồi chuyển lại vi và kiểm nhãn.

**Làm** Nạp hai glob riêng theo namespace, mặc định và dự phòng vi. Dùng `coord:towers.LEFT` và `coord:towers.RIGHT` cho lịch sử. Dịch nhãn, tiêu đề tab, trợ năng và gợi ý. Chỉ đăng ký hai bundle `demo` trong `mock/browser.ts` khi chạy mẫu. `PhotoSource.tsx` chọn `photo.vi.json` hoặc `photo.en.json` theo `i18n.language`, kể cả tiêu đề, nhãn và alt. Đặt bộ chọn ngôn ngữ ở trang đăng nhập. Giữ lựa chọn trong tab khi chạy demo. Task 5 gắn lựa chọn vào phiên thật.

**Hợp đồng cho Task 5–14** Dùng named export. Trong `i18n/api-error.ts`, `t` có kiểu `TFunction` từ i18next. Dịch lại khi render, giữ mã và dữ kiện cần thiết thay vì lưu chuỗi đã dịch.

- `translateApiError(t: TFunction, error: unknown): string` đọc `ApiRequestError`. Tạo `errors:<code>` cho các mảng mã ở trên, giữ khóa demo cũ. Với 429 `RATE_LIMITED`, dùng `errors:LOCK_TIMEOUT` khi `details.reason === 'LOCK_TIMEOUT'`, còn lại `errors:RATE_LIMITED`. Với `PASSWORD_POLICY` dùng `errors:passwordPolicy.<reason>` cho từng `PASSWORD_POLICY_REASONS`, còn lại `errors:PASSWORD_POLICY`. Lỗi mạng dùng `errors:NETWORK`, mã lạ dùng `errors:UNKNOWN`. Giữ `ErrorState({ error, onRetry }: ErrorStateProps)` dùng cùng hàm.
- `extractFieldErrors(t: TFunction, error: unknown): Record<string, string>` lấy `details.field` dạng chuỗi và từng `details.issues[].path` dạng mảng tên trường hoặc chỉ số không âm, nối bằng dấu chấm. Bỏ đường dẫn rỗng, sai kiểu hoặc chứa `__proto__`, `prototype`, `constructor`. Mỗi đường dẫn lấy lỗi đầu tiên, dịch theo mã lỗi ngoài. Biểu mẫu chỉ gắn vào trường của chính nó, vẫn báo lỗi chung nếu không khớp. D45 không có `details.field`, Task 8A gắn `ADMIN_REQUIRES_ALL_STATIONS` vào `all_stations` theo mã.
- `translateImportIssue(t: TFunction, item: Pick<ImportErrorItem, 'row' | 'column' | 'code'>): string` nhận cả `ImportWarningItem`. Dịch mã đã biết như trên, dùng `errors:importCell` với `{{row}}, {{column}}, {{reason}}` hoặc `errors:importRow` chỉ có `{{row}}, {{reason}}` nếu `column === null`. Không dùng `message` hoặc nội suy dữ liệu ô.
- `components/LanguagePicker.tsx` xuất `LanguagePicker` và `LanguagePickerProps` gồm `value?: UserLocale`, `onChange?: (locale: UserLocale) => void`. Có callback thì chuyển giá trị cho biểu mẫu, chỉ áp locale tài khoản sau khi lưu thành công. Khi dùng độc lập lấy ngôn ngữ từ i18next, đổi ngay và nhớ trong `sessionStorage` khóa `vpm.locale` (chỉ `USER_LOCALES`). Dùng `auth:language.label`, `auth:language.vi`, `auth:language.en` ở cả hai nơi.

**Bẫy** Không dùng thông báo tiếng Anh từ API làm bản dịch. Không dịch mã khi gửi. Không đưa khóa có tên tài khoản mẫu vào glob thường.

**Kiểm tra xong** Chạy riêng `pnpm --filter @vpm/web e2e ngon-ngu-mau.spec.ts`, sau đó chạy A. **Ảnh** Lỗi, lịch sử và bảng chọn ảnh vi/en ở 1440×900 và 390×844 trên bản mẫu.

### Task 4 – Playwright gọi API thật và chạy trong CI

**Phức tạp.** K2, K4, #61, #86. **Chủ dự án gộp** do sửa CI.

**Tệp được sửa** `apps/web/{package.json,vite.config.ts,playwright.config.ts,playwright.real.config.ts,README.md}`, `e2e/{helpers.ts,real/fixture.ts,real/smoke.spec.ts}`, `apps/api/{tsconfig.web-test.json,test/helpers/web-server.ts,test/helpers/test-app.ts}`, `.github/workflows/ci.yml`.

**Kiểm thử viết trước**

1. Mở bản thường, đi qua proxy tới `GET /api/v1/health`, kiểm JSON có `db='ok'`. `GET /me` chưa đăng nhập trả 401. Đăng nhập qua HTTP cùng ngữ cảnh trình duyệt, tải lại đọc đúng người. Ghi sai Origin, thiếu hoặc sai CSRF → 403. Ghi hợp lệ → đọc lại thấy thay đổi. Chạy khi thiếu proxy phải đỏ.
2. Bản thường không có controller MSW trong trình duyệt, nút tài khoản mẫu hay yêu cầu `/__mock`. Hai ca liên tiếp trong cùng spec dùng cùng preview, tiến trình API và cổng, ca sau không thấy dữ liệu hay phiên ca trước, vẫn có đủ dữ liệu mặc định. Kiểm cổng proxy không đổi khi chuyển sang cấu hình riêng cho ca 429. Không dựa vào thứ tự tệp, không dùng `page.route` trả dữ liệu cho ca nghiệm thu. Đổi dữ liệu seed và tạo dòng audit có dấu nhận biết ở ca đầu. Ca sau đối chiếu seed, kiểm không có dấu đó và cookie cũ trả 401. Kiểm thêm một ca chạy độc lập. Phân biệt log do chính bước tạo ADMIN và đăng nhập sinh ra.
3. Tạo trang kiểm có hộp thoại tràn ngang nhưng tài liệu gốc không tràn. Hàm đo mới phải bắt được (#61). Chỉ kiểm vùng chạm ở hai khổ điện thoại sau khi hộp thoại mở xong, giữ sai số làm tròn 0,01px của helper cũ.

**Làm**

- Giữ `e2e` cho demo ở cổng 4173, loại thư mục `e2e/real/` khỏi lượt đó. Trong `apps/web/package.json`, script `e2e:real` tự chạy `pnpm --filter @vpm/shared build && pnpm --filter @vpm/email-parser build` trước `pnpm --filter @vpm/api exec tsc -p tsconfig.web-test.json`, rồi `pnpm --filter @vpm/web build` và cuối cùng `playwright test --config playwright.real.config.ts`. Nối bằng `&&`, chuyển đối số chọn spec cho Playwright. Chỉ thu `e2e/real/*.spec.ts`. Không chạy đồng thời hai build cùng `dist/`.
- `apps/api/tsconfig.web-test.json` kế thừa `tsconfig.build.json`, đặt `rootDir: "."`, `outDir: "dist/web-test"`, gồm `src` và `test/helpers/web-server.ts` cùng các phụ thuộc. Chạy `node dist/web-test/test/helpers/web-server.js` từ gốc gói API. Chọn `apps/api/dist/web-test` vì ESLint và Prettier đã bỏ qua `dist/`, tách khỏi `dist/main.js` và `findApiPackageRoot()` vẫn tìm được gốc API từ `dist/web-test/src/config` trong năm lượt.
- Đặt `workers: 1`. Fixture cấp worker khởi động một `vite preview` ở cổng web riêng và một tiến trình Node `web-server.js` qua IPC. Dùng cố định `http://127.0.0.1:4174` cho web và `127.0.0.1:4175` cho API trong lượt này. Dùng `--strictPort`, không dùng lại tiến trình lạ. Đặt `baseURL` của Playwright trùng origin web. Trong `vite.config.ts` dùng `process.env.VPM_API_TARGET` cho `server.proxy` và `preview.proxy` tại `/api`, mặc định `http://127.0.0.1:3000` khi phát triển bản thường. Fixture truyền `VPM_API_TARGET=http://127.0.0.1:4175` cho preview thật. Tắt proxy ở mode demo, thêm `--mode demo` cho lệnh preview của `playwright.config.ts`. Truyền `APP_ORIGIN` đúng K2. Đóng cả hai cuối worker, kể cả khi lỗi. Không đọc `.env`, không truyền `TEST_DATABASE_URL`, `DATABASE_URL`, `PGLITE_DIR` hay `MIGRATIONS_DIR`.
- Trong `web-server.ts`, khởi động một `basePglite = new PGlite()`, đợi `waitReady`, dùng `drizzle(basePglite, { schema })` với `src/db/schema.ts` và `migrate` của `drizzle-orm/pglite/migrator` với `migrationsFolder: defaultMigrationsDir()` như `src/db/client.ts`. Sau migration, trước tạo ADMIN, kiểm `audit_log` rỗng, giữ `const baseDump = await basePglite.dumpDataDir('none')` trong bộ nhớ và đóng bản mẫu trong `finally`. `apps/api/package.json` khai `^0.6.3`, lockfile chốt 0.6.3. Kiểu trả `Promise<File | Blob>` khớp tùy chọn `loadDataDir?: Blob | File`. Bản chụp có đủ seed 0004, 0006, 0009, 0011 và trigger 0001. Giữ nguyên trigger, không dùng `DELETE` hoặc `TRUNCATE` trên `audit_log`, không chép SQL seed.
- Thêm `port?: number` và `testDb?: TestDb` vào `CreateTestAppOptions` ở `test-app.ts`. Dùng `options?.testDb ?? await createTestDb()`, giữ `.overrideProvider(DB_HANDLE).useValue(fakeHandle)` hiện có. `DbModule` tạo `DB` từ `handle.db` khi khởi tạo Nest. Dựng lại Nest trong cùng tiến trình cho mỗi ca để gắn đúng DB và có `LoginRateLimiter` mới, không cần `Proxy`. Giữ mặc định cổng 0, loopback và cách đóng của bộ cũ.
- Fixture tự động cấp test gửi `reset` qua IPC trước mỗi ca. Xử lý tuần tự, đợi `TestApp.close()` cũ nếu còn, mở `new PGlite({ loadDataDir: baseDump })`, đợi `waitReady`, bọc Drizzle như trên thành `TestDb` có `close` đóng đúng client. Gọi `createTestApp({ port: 4175, testDb, env: { APP_ORIGIN: webOrigin, LOGIN_RATE_LIMIT_PER_MIN: '0' } })`, không chạy lại migration. Dùng `createAdminUser(testApp.db, testApp.app.get(AuditService), { username, fullName })` rồi mới trả `ready` kèm `username, tempPassword` qua IPC.
- Dọn context và đợi yêu cầu kết thúc trước khi đóng app rồi DB đúng một lần trong teardown, kể cả lỗi khởi tạo. Mỗi ca tốn thêm thời gian nạp bản chụp và khởi tạo Nest, tiết kiệm thời gian chạy lại migration và khởi động tiến trình. Ghi thời gian thực tế trên CI, không giả định số ms.
- Dựng dữ liệu còn lại qua API. Không thêm route chuẩn bị dữ liệu. `e2e/real/fixture.ts` xuất `test` mở rộng từ Playwright, `expect`, kiểu `RealSession = { context: BrowserContext; me: MeDto }` và các fixture dưới đây. Mỗi spec nhập `{ test, expect }` từ `./fixture`. Chỉ dùng dữ liệu trong bộ nhớ, không ghi `storageState`.

| Fixture Task 4 | Hợp đồng |
|---|---|
| `adminCredentials: LoginInput` | Đổi tên `tempPassword` thành `password` từ `ready`, chưa login, dùng cho UI buộc đổi ở Task 5. Không dùng cùng `adminSession` khi cần giữ mật khẩu tạm. |
| `adminSession: RealSession` | Chỉ khởi tạo khi được yêu cầu. Đăng nhập ADMIN trong `context` của `page`, đổi mật khẩu tự sinh qua POST, GET /me xác nhận `must_change_password=false` và lấy `me` mới. |
| `apiCall(session: RealSession, method: HttpMethod, path: string, options?: ApiCallOptions): Promise<APIResponse>` | Dùng `session.context.request.fetch` qua web với đường dẫn tương đối bắt đầu bằng `/` sau `/api/v1`. Chỉ nhận đường dẫn nội bộ. Lệnh ghi gửi Origin của web, trừ login còn gửi CSRF từ `session.me.csrf_token`. Trả nguyên phản hồi kể cả 4xx, 204 và tệp. |
| `setLoginRateLimit(limit: number): Promise<void>` | Gửi IPC `setLoginRateLimit`, đợi xác nhận sau khi đặt `testApp.app.get<Env>(ENV).loginRateLimitPerMin`. Gọi trước login trong ca 429, giữ nguyên cổng. `LoginRateLimiter.consume` đọc giá trị này mỗi lần. Ca kế tiếp mặc định 0. |

Xuất `ApiCallOptions` gồm `data?`, `multipart?` theo tùy chọn `APIRequestContext.fetch` của Playwright (chỉ truyền một), `origin?: string | null`, `csrf?: string | null`. Chuỗi ghi đè, null bỏ header để kiểm trường hợp thiếu header. Dùng `HttpMethod` từ `@vpm/api-client`. Trong `e2e/helpers.ts` xuất `expectNoOverflowInPageAndDialogs(page: Page): Promise<void>` đo cả trang, thẻ và phần nội dung từng dialog/drawer đang mở, giữ `expectNoHorizontalScroll` và `expectTouchTarget` cho demo.

- Job `web` đặt `timeout-minutes: 25`, giữ các bước hiện tại và chạy `pnpm --filter @vpm/web e2e:real` sau demo. Hướng dẫn dev, biến môi trường, hai lệnh e2e và cách lấy ảnh trong README.

**Bẫy** Tắt trace, video, ảnh tự động trên bộ thật. Không đính cookie, mật khẩu, body lỗi vào assertion hay output tiến trình con. Không bỏ kiểm Origin, không dùng đường dẫn mock để seed.

**Kiểm tra xong** Trên worktree mới đã cài phụ thuộc, chưa build, chạy riêng `pnpm --filter @vpm/web e2e:real smoke.spec.ts`, sau đó chạy B, đối chiếu hai danh sách ca Playwright trên CI. Task hạ tầng không đổi màn.

### Task 5 – AUTH-01, AUTH-02, phiên thật và điều hướng

**Phức tạp.** FR-M1-01, 03, 07, 13, D36, D43. Sau 1–4. Áp dụng Q3.

**Tệp được sửa**

- `client/{http.ts,endpoints/auth.ts,endpoints/me.ts,index.ts}`, `packages/api-client/test/{http,auth}.test.ts`.
- `router.tsx`, `routes/{account.tsx,auth.tsx,route-access.ts,route-access.test.ts,management.tsx}`, `layout/{nav-items.ts,NavMenu.tsx,AppLayout.tsx,KtvLayout.tsx}`, `session/{landing.ts,safe-next.ts,safe-next.test.ts,SessionProvider.tsx,SessionProvider.test.tsx,useSession.ts}`.
- `pages/{LoginPage,AccountPage,AccountPage.test,PasswordForm}.tsx`, `queries/auth.ts`, `i18n/{vi,en}/{auth,nav,common}.json`, `test/build-no-mock.test.ts`, `e2e/real/{auth,route}.spec.ts`, `e2e/real/fixture.ts`.

**Kiểm thử viết trước**

| Ca | Kết quả cần kiểm |
|---|---|
| Sai mật khẩu, khóa tạm, khóa tài khoản, 429 | Sai mật khẩu và khóa tạm hiện **cùng một thông báo** `INVALID_CREDENTIALS` (không lộ trạng thái khóa; #112/#113, 18/12/2026); khóa tài khoản (`ACCOUNT_DISABLED`) và 429 vẫn hiện thông báo riêng. Lỗi dịch tại AUTH-01, không lặp chuyển hướng. Đổi vi/en đổi cả lỗi. Có hướng dẫn liên hệ quản trị |
| Đăng nhập bằng mật khẩu tạm, có `next` hợp lệ, tải lại hoặc gõ URL quản trị | Chỉ hiện đổi mật khẩu và thoát. Không phát yêu cầu nghiệp vụ hay preferences. Gọi thẳng PUT hồ sơ với CSRF đúng → 403 `PASSWORD_CHANGE_REQUIRED` |
| Sai mật khẩu hiện tại, mật khẩu yếu hoặc trùng | Lần lượt `CURRENT_PASSWORD_INVALID`, `PASSWORD_POLICY`, `PASSWORD_REUSED`. Chưa mở menu |
| Đổi thành công ở một trong hai phiên độc lập | 204 rồi GET /me có cờ false. Phiên hiện tại dùng tiếp được. Phiên khác nhận 401. Mật khẩu cũ không đăng nhập được |
| Sửa hồ sơ, đổi locale, tải lại | Dữ liệu, ngôn ngữ và tiêu đề tab đúng. Không gửi lại roles, stations hay token trong body |
| Hai yêu cầu 401 cùng lúc, 401 cũ tới sau đăng nhập mới, đổi người ở tab khác, Back | Chuyển một lần khi hết phiên, bỏ phản hồi cũ, không hiện dữ liệu người trước. Đăng xuất chủ động không giữ `next` |
| 403 hiện tại, 403 cũ, 403 CSRF và hai lỗi quyền đồng thời | Chỉ làm mới phiên cho lỗi quyền hoặc buộc đổi mật khẩu còn hiệu lực, gộp yêu cầu đồng thời. Không lặp GET /me hay tự ghi lại |
| Cùng id, lần lượt đổi quyền, `stations.all`, `stations.ids`, `must_change_password` qua `refreshSession` và `replaceSession` | Gieo cache `org` và truy vấn chậm. Kiểm tăng `scopeSeq`, hủy trước khi xóa, đóng hộp thoại và không thấy dữ liệu cũ. Đảo thứ tự cùng tập quyền/trạm hoặc chỉ đổi locale thì giữ phạm vi |
| URL ngoài origin, đường dẫn của demo, id sai, route thiếu quyền | Không chuyển ra ngoài hay gọi API demo. Tách trang không tồn tại và không có quyền. Vai trò tự tạo vẫn vào đúng mục được cấp |

Kiểm riêng hai mẫu `:id` với `0`, `01`, `abc`, `-1`, `1.5`, `2147483648` và hai biên hợp lệ. Dùng mảng route giả ở Task 5, kiểm URL thật ở Task 10, 13 và 15. Sai id vào `NotFoundPage`, không gọi API chi tiết. `/thiet-bi/nhap` luôn được xét như đường dẫn tĩnh khi đã đăng ký.

**Làm**

- Dùng lại `login` với `LoginInput` → `{ user: MeDto }`, `getMe` → `MeDto`, `logout` → 204. Giữ `authProbe` cho login và dò phiên. Giữ `BroadcastChannel` và kiểm lại phiên khi trở lại tab. Cung cấp hàm đọc lại `/me` sau thay đổi quyền hoặc trạm và khi nhận 403 `FORBIDDEN`. Không lặp vô hạn nếu vẫn thiếu quyền. Không gọi song song hai nguồn quản lý phiên. Dùng bộ chọn ngôn ngữ trước đăng nhập, sau đăng nhập thật theo `me.locale`. Lưu lựa chọn tài khoản bằng `PUT /me` với `UpdateMeInput` gồm `full_name,email,phone,locale`. Gọi `replaceSession` với `MeDto` trả về nếu phiên vẫn còn hiệu lực.
- Xuất `updateMe(http: Http, input: UpdateMeInput): Promise<MeDto>` từ `client/endpoints/me.ts` và `changePassword(http: Http, input: ChangePasswordInput): Promise<void>` từ `client/endpoints/auth.ts`, xuất lại cả hai qua `client/index.ts`. Dùng `LanguagePicker` độc lập lúc login, có `value, onChange` ở hồ sơ. Dùng `translateApiError`, `extractFieldErrors` của Task 3. Không dùng `useLogin` lưu mật khẩu trong mutation hay `useMe` làm nguồn phiên thứ hai.
- Mở rộng `SessionContextValue` trả bởi `useSession()` với `refreshSession: () => Promise<MeDto | null>` và `scopeSeq: number` khởi đầu 0. Dùng chung cơ chế `revalidate` và kiểm thế hệ hiện có. Trả DTO đã áp dụng, null nếu hết phiên hoặc kết quả đã lỗi thời, reject khi lỗi mạng hoặc máy chủ để màn báo tải lại. Sau ghi thay đổi quyền/trạm, phải đọc kết quả của GET bắt đầu sau lệnh ghi. Không dùng kết quả dò cũ.
- Khi nhận `MeDto` từ login, đọc lại hoặc `replaceSession`, so với phiên trước. Đổi người, đổi phiên (kể cả cùng id nhưng đổi `csrf_token`), đổi tập `permissions`, `stations.all`, tập `stations.ids` hoặc `must_change_password` đều làm mất hiệu lực phạm vi cũ. Che màn ngay, vô hiệu phản hồi cũ, `await queryClient.cancelQueries()`, kiểm lại thế hệ, `queryClient.clear()`, tăng `scopeSeq` và áp phiên mới trước khi hiện lại. Dùng `key={scopeSeq}` trên cây giao diện được bảo vệ. Thu dọn tương tự khi kết thúc phiên. Giữ `replaceSession: (me: MeDto) => void` cho demo, chuyển việc bất đồng bộ qua cùng thủ tục nội bộ, xử lý lỗi trong provider.
- Thêm `Http.onForbidden(cb: (error: ApiRequestError) => void): () => void` trong `client/http.ts` theo mẫu `onUnauthorized`. Chỉ báo 403 `FORBIDDEN` hoặc `PASSWORD_CHANGE_REQUIRED` thuộc thế hệ hiện tại, bỏ qua `authProbe`, vẫn trả lỗi cho màn. `SessionProvider` đăng ký một lần, gộp các lần đọc lại đồng thời. 403 CSRF xử lý tại màn.
- Tạo trước `common:missingPermission` có biến `{{permission}}` cho Q4, dùng cùng `common:retry`, `common:clearFilters`, `common:close` trong các task sau.
- Dùng `changePassword` gọi `POST /auth/password` với `ChangePasswordInput` gồm `current_password,new_password`. Ô xác nhận chỉ kiểm trên web. Xử lý `must_change_password` trước khi dựng layout và trước `next`, kể cả khi khôi phục phiên. Nếu nhận 403 `PASSWORD_CHANGE_REQUIRED` thì đọc lại phiên, không phát lại lệnh ghi. Đổi xong chỉ mở quyền sau khi đọc lại `/me` thành công. Giữ guard Origin → phiên → CSRF → cờ mật khẩu → quyền của máy chủ.
- Bản thật dùng `/tai-khoan` làm đích an toàn cho `/` và khi thiếu `next` hợp lệ. Sau đăng nhập chỉ đi `next` đã qua `safeNext`, lọc query và kiểm quyền. Dùng `AppLayout` cho quản trị. Ở bản thường (`VITE_MOCK_API !== '1'`), `ProtectedShell` luôn dựng `AppLayout`, kể cả `/tai-khoan` của `ENG`/`TEAM_LEAD`; `KtvLayout` chỉ dùng ở bản mẫu, vì thanh đáy của nó trỏ `/viec-cua-toi` vốn chỉ có ở bản mẫu. Giữ cách vào trang theo vai trò và hồ sơ chỉ xem của demo. Không thêm PUT hồ sơ vào MSW.
- `routes/management.tsx` xuất kiểu `ManagementRoute` gồm `path: string`, `component: ComponentType` không cần props, `titleKey: string`, `access: { permission: Permission } | { anyOfPermissions: readonly Permission[] }`, `nav?: { order: number; labelKey: string; icon: NavItem['icon'] }`. Mỗi `routes/management/*.tsx` xuất mặc định một mảng `readonly ManagementRoute[]`. Thu bằng `import.meta.glob` với `eager: true`, `import: 'default'`. Xuất `managementRoutes: readonly ManagementRoute[]` đã ghép cho router và Task 15. Giữ `authRoutes`, `accountRoutes` riêng. AD-01 dùng `anyOfPermissions` với `user.manage`, `role.manage`, mỗi thẻ kiểm riêng. Bổ sung kiểu và phép kiểm tương ứng vào `NavItem` và `hasRouteAccess`.
- Dùng cùng danh sách cho router, menu, `isKnownRoute`, `canEnter`. Chỉ đăng ký route có component. Ghép hai route AUTH của Task 5 với các route quản trị. Dùng khóa và thứ tự ở bảng route, bỏ `nav` khi không có `order`. Tạo trước đủ khóa `nav.json` vi/en. Kiểm bằng mảng mẫu có hai route, đảo thứ tự tệp, thử từng quyền AD-01 và `customer.view` cho CU-01. Giữ các ca route 1.3 cho demo.
- Dùng cùng một bộ khớp cho `isKnownRoute(path: string)` và `canEnter(path: string, me: MeDto)`, ưu tiên route tĩnh, kiểm toàn bộ pathname. Đoạn `:id` phải khớp `/^[1-9]\d*$/`, sau đổi sang số thỏa `Number.isSafeInteger` và `1..2147483647` như `idParamSchema` tại `apps/api/src/db/pg-utils.ts`. Kiểm trước khi dựng component và khi duyệt `next`. Bản thật chỉ giữ pathname hợp lệ cho `next`.
- Trong `e2e/real/fixture.ts` giữ nguyên Task 4, thêm fixture `loginSession(context: BrowserContext, input: LoginInput, clientType?: 'WEB' | 'APP'): Promise<RealSession>`. Chỉ gửi header K3 ở login, giữ cờ đổi mật khẩu. Dùng hai `browser.newContext()` riêng với cùng thông tin đăng nhập để kiểm hai phiên, đóng sau ca.
- Thêm fixture `loginWithPermissions(options: LoginOptions): Promise<RealSession>`. Xuất `LoginOptions` gồm `permissions: readonly Permission[]`, `stationIds?: readonly number[]`, `allStations?: boolean`, `context?: BrowserContext`, `clientType?: 'WEB' | 'APP'`. Dùng ADMIN đã đổi mật khẩu tạo vai trò riêng đúng tập quyền qua POST /roles và tài khoản nội bộ qua POST /users. Không truyền trạm thì mặc định tất cả, có danh sách trạm thì mặc định `all_stations=false`. Tuân thủ `createUserSchema`. Đăng nhập vào context riêng được truyền hoặc context mới do fixture đóng, đều đặt `baseURL` theo Task 4, đổi mật khẩu, đọc lại `me`. Dùng `session.context.newPage()` cho đúng người. Kiểm ADMIN và người hạn quyền không chia sẻ cookie.
- Với vai trò có sẵn như COORD, dùng `apiCall` tạo người có `role_codes` rồi `loginSession`. Task 6–15 dùng nguyên các tên trên, chỉ Task 14 thêm helper Excel.

**Bẫy** 204 không có JSON. Không mở hồ sơ đầy đủ trong lúc buộc đổi. Khi CSRF sai, báo tải lại. Không biến mọi 403 thành hết phiên. Không đưa mật khẩu tạm vào cache, kể cả qua hook đăng nhập. Không để nhánh thật kích hoạt request M5.

**Kiểm tra xong** Chạy riêng `pnpm --filter @vpm/web e2e:real auth.spec.ts route.spec.ts`, sau đó chạy B. **Ảnh** Đăng nhập vi/en, lỗi đăng nhập, đổi bắt buộc, hồ sơ và menu thu gọn ở 1440×900 và 390×844. Các ô mật khẩu trống.

---

### Quy ước tệp cho Task 6–14

Để chép vào từng issue, thay `<k>` bằng tên bộ tệp ghi ở đầu task. Mỗi task được tạo hoặc mở rộng đúng bộ tệp sau, cộng tệp riêng liệt kê trong task. Mỗi `routes/management/<k>.tsx` xuất mảng theo Task 5, một phần tử cho mỗi màn của task, kể cả khi có hai màn.

| Phần | Tệp |
|---|---|
| Gọi API và kiểm thử | `client/endpoints/<k>.ts`, `packages/api-client/test/<k>.test.ts`, thêm export vào `client/index.ts` |
| Hook và giao diện | `queries/<k>.ts`, `routes/management/<k>.tsx`, `pages/<k>/*.tsx` gồm cả `*.test.tsx`, `i18n/{vi,en}/<k>.json` |
| Playwright | `e2e/real/<k>.spec.ts` và dữ liệu dựng riêng ở `e2e/real/<k>.fixture.ts` nếu cần |

Giữ các hàm list sẵn có. Với `customers`, `sla`, `equipment` thì mở rộng tệp đã có của Task 2. Mỗi task kiểm URL, query, body bằng Vitest, kiểm quyền bằng cả màn hình và gọi thẳng API có phiên hợp lệ, kiểm kết quả sau tải lại bằng Playwright. Mỗi danh sách dùng bộ cột và lọc của Task 6 theo Q5. Mọi task có ảnh theo quy ước chung. Mọi hàm HTTP và hàm dựng query dùng chéo đều là named export từ tệp endpoint và `client/index.ts`. Hook, component, kiểu props xuất theo tên từ tệp quy định. Chỉ mảng route dùng default export theo Task 5. Dùng `http` từ `api/http.ts`, `useSession` từ `session/useSession.ts` và `expectNoOverflowInPageAndDialogs` của Task 4.

**Tham chiếu theo Q4** Kiểm `me.permissions` trước khi bật truy vấn, kể cả tìm kiếm, phân trang và tải trước. `GET /roles` cần `role.manage`, `/teams` cần `team.view` hoặc `team.manage`, `/teams/candidates` cần `team.manage`, `/customers`, chi nhánh và liên hệ cần `customer.view`, `/sla/levels` cần `sla.manage`. Giữ ngoại lệ hiện có của API cho `GET /catalog/:group` (đã đăng nhập) và `GET /stations` (người nội bộ trong phạm vi trạm). Khi thiếu quyền, kiểm không phát GET, ô chọn bị khóa, thông báo vi/en nêu đúng quyền cần cấp và lưu trường khác không làm mất giá trị đang có. Không tự gán null, mảng rỗng hoặc giá trị thay thế.

**Bảng tiêu chí đạt** Viết kiểm thử trước theo từng dòng `Ca bắt buộc | Khẳng định bắt buộc | Tầng kiểm/helper | Đối chứng phải đỏ`. Ghi rõ đầu vào, kết quả quan sát được và phần sửa cần bỏ riêng để ca đỏ. Dán dòng `FAIL` thật khi chạy Vitest một tệp theo `AGENTS.md` mục 6. Ghi `[Hồi quy]` cho hành vi đã có, `[Bố cục]` cho kiểm kích thước, ảnh. Không sửa máy chủ để tạo ca đỏ cho web.

**Bảng trạng thái bất đồng bộ** Với mỗi thao tác ghi hoặc đọc có đua, ghi `Thao tác và điều kiện bắt đầu | Tình huống | Hành động bắt buộc`. Kiểm cả phản hồi muộn, đổi phạm vi (`scopeSeq`), rời màn, ghi đồng thời và lỗi sau ghi. Các dòng chung dưới đây áp dụng cho cả hai bảng 7A, 7B.

| Thao tác và điều kiện bắt đầu | Tình huống | Hành động bắt buộc |
|---|---|---|
| Đọc đúng quyền, phạm vi và khóa K7 | Đổi bản ghi, sửa bản nháp hoặc rời màn khi GET đang chờ | Hủy qua `signal` hoặc bỏ kết quả cũ. Không điền đè dữ liệu đang nhập, kể cả khi tải nền cùng khóa. |
| Đọc, ghi trong phiên hợp lệ | Đổi phạm vi, kể cả cùng người | Bỏ kết quả và lỗi cũ ngay khi đổi thế hệ. Không ghi cache, báo lỗi, điều hướng hay phát bước ghi tiếp theo sang phiên mới. |
| Ghi khi đủ dữ liệu | Bấm lặp hoặc gọi lại trong lúc ghi | Khóa ngay thao tác đang ghi, chỉ gửi một lần. Mở khóa khi kết thúc, kể cả khi lỗi. |
| Ghi đã gửi, cùng phạm vi | Rời màn rồi ghi thành công | Vẫn làm mới dữ liệu và phiên theo task. Không cập nhật giao diện đã đóng. |
| Ghi thành công | Đọc lại lỗi | Phân biệt “đã lưu” với “chưa tải lại được”, cho thử lại bước đọc. Không tự gửi lại lệnh ghi. |

**Mẫu ghi bất đồng bộ** Đối chiếu mã trên `dev` tại `fe03567`.

- Chụp `scopeSeq` và thế hệ lúc phát lệnh. So thế hệ của callback với `getScopeGeneration()` trước khi gửi và sau mỗi lần chờ. Đọc `queryClient.getQueryState` theo đúng khóa ngay trước khi ghi dựa trên dữ liệu đã tải. Không dựa vào trạng thái lần render cũ. Task 6 dùng `sourcesReady` và `PreferencesNotReadyError` để chặn khi nguồn chưa sẵn sàng (`queries/preferences.ts:218–227,278–304`).
- Nếu cập nhật cache bằng DTO, `await queryClient.cancelQueries` cho GET cạnh tranh, kiểm lại thế hệ rồi mới `setQueryData` (`queries/preferences.ts:326–339`). Giữ bản nháp từ thao tác đầu tiên như `pages/audit/AuditLogPage.tsx:163–180,319–329`.
- Đặt `invalidateQueries` theo K7 và `refreshSession` khi task yêu cầu ở tầng hàm gọi hoặc provider, độc lập với việc màn còn mở. Xem `session/SessionProvider.tsx:194–205,275–288,482–488,545–547` về đổi thế hệ, gộp yêu cầu và xử lý sau ghi. Thứ tự làm mới theo từng task.

**Giao thức mở sửa và lưu có `base_version`** Bắt buộc cho 8B, 10A, 10B, sau khi Task 8V gộp. Máy chủ là nơi duy nhất quyết định xung đột. Màn **không** đọc lại trước khi lưu và **không** tự so với cache. Ở ba task này, giao thức thay câu "Đọc `queryClient.getQueryState` theo đúng khóa ngay trước khi ghi" của Mẫu ghi bất đồng bộ và 08-S1a: không gọi `readSettledQuery` trước PUT.

| Bước | Quy định |
|---|---|
| Mở được hộp khi | Nguồn của khối `isSuccess`, không bị từ chối, khóa ghi của khối ở `idle`, không có lệnh đang gửi. Đang tải nền vẫn mở được |
| Mở | Tăng `openSeq`. Chốt bản gốc và nháp **một lần, ngay lúc mở**, từ bản ghi đang hiện. Không GET thêm. Bản đang hiện đã cũ thì máy chủ trả 409 lúc lưu |
| Đang sửa | GET nền thành công hay lỗi 5xx đều không đụng bản gốc, nháp, hộp, và không khóa Lưu. Hộp dựng **ngoài** `ListStates` để danh sách lỗi không gỡ hộp |
| Bấm Lưu | Kiểm biểu mẫu, `mountedRef`, `submittingRef`, thế hệ, `openSeq`, id. Gửi PUT với `base_version` của **bản gốc**, không lấy từ cache |
| 409 `STALE_VERSION` (`isStaleVersionError`) | Giữ nháp, khóa Lưu, hiện câu xung đột. Gọi `void queryClient.invalidateQueries({ queryKey, exact: true })` của nguồn **trước**, rồi đặt trạng thái xung đột ngay, không chờ GET. Không tự gửi lại, không hiện `current_version` |
| Trong lúc xung đột | Theo `useLatestRecord` dưới đây. `ready`: nút "Tải bản mới" mở. `loading`: nút khóa. `failed`: có nút Tải lại, chỉ gọi GET. `missing`: báo bản ghi không còn trong danh sách đang xem, chỉ có Đóng |
| "Tải bản mới" | Thay cả bản gốc lẫn nháp bằng `record`, bỏ câu xung đột, mở Lưu. Riêng khối cấu hình về `clean`, nút Lưu theo bảng vòng đời, tức phải sửa một ô mới lưu được. Không tự ghép, không tự gửi |
| Lỗi PUT khác, kể cả 404 và 409 `CONFLICT` | Giữ nháp, mở lại Lưu, hiện lỗi tại ô hoặc thông báo chung |
| Nguồn trả 403, 404 | `useDeniedQuery` đóng hộp, xóa nháp. Ưu tiên hơn mọi dòng trên |

8B tạo `pages/users/useLatestRecord.ts` cạnh `useSettledQuery.ts`, 10A và 10B dùng lại, không viết bản khác.

```ts
type LatestRecord<T> = { status: 'ready'; record: T } | { status: 'missing' } | { status: 'loading' } | { status: 'failed' };
useLatestRecord<S, T>(p: {
  queryKey: QueryKey;                                                  // đúng khóa của nguồn đang hiện
  query: Pick<UseQueryResult<S, Error>, 'fetchStatus' | 'refetch' | 'isEnabled'>;    // chính hook đọc đang dựng
  pick: (data: S) => T | undefined;                                    // tìm đúng id, hoặc trả thẳng chi tiết
}): LatestRecord<T> & { reload: () => void }
```

Thứ tự xét: (1) `!isEnabled` → `failed`. (2) `fetchStatus === 'fetching'` → `loading`. (3) `fetchStatus === 'paused'` (mất mạng) → `failed`. (4) `useSettledQuery(queryKey)` có dữ liệu → `ready` hoặc `missing` theo `pick`. (5) Còn lại → `failed`, gồm GET lỗi và GET bị hủy (bản quay về vẫn mang dấu cũ). Có mạng lại thì truy vấn tự chạy tiếp, trạng thái tự đổi. `reload` gọi `query.refetch()`, không làm gì khi `!isEnabled`, vì `refetch` vẫn chạy cả khi truy vấn bị tắt. Nguồn bị từ chối chỉ mở lại bằng `denied.retry()`.

Tạo mới không gửi `base_version`. Kiểm thử hai phiên: A mở hộp, B lưu, A bấm Lưu. **Không** làm mới hay sửa cache của A bằng tay. Máy chủ giả trong Vitest phải làm như thật: PUT lệch thì ném `ApiRequestError(409, 'STALE_VERSION', …)`, đúng thì lưu, chỉ tăng `version` khi có trường đổi thật.

**Helper bắt buộc từ #121 việc 2**

- Playwright nhập các helper từ `apps/web/e2e/helpers.ts`. Vitest nhập `expectSafe` và `expectExactIdSet` từ `apps/web/e2e/helpers-core.ts`, nhập `createDeferred` từ `apps/web/test/helpers/deferred.ts`. Dùng `createDeferred<T>()` để điều khiển thứ tự phản hồi, không chờ theo số mili giây.
- Dùng `expectSafe(condition, fixedMessage)` cho dữ liệu nhạy cảm, `expectExactIdSet` cho mảng (kiểm thiếu, thừa, trùng), `collectAllApiPages` và `expectUiIdsMatchApi` cho danh sách phân trang. Trạm, nhóm và ứng viên trả mảng theo K8.
- Ở cả bốn khổ (1440×900, 1280×800, 390×844, 360×740), dùng `expectNoOverflowInPageAndDialogs` và `expectInViewport` để kiểm tràn và khung nhìn trên trang và từng hộp thoại, ngăn kéo đang mở.
- Chỉ ở hai khổ điện thoại (390×844, 360×740), dùng `expectAllTouchTargets(container)` để kiểm vùng bấm tối thiểu 48×48px trong vùng nội dung chính (`main`) và từng hộp thoại, ngăn kéo đang mở.

### Task 6 – AD-05 và bộ cột, bộ lọc từng danh sách

**Phức tạp.** FR-M1-05, 08, #53, #81, việc 34. Sau 5. Áp dụng Q5.

**Tệp được sửa** Bộ `audit` ở bảng trên. Mở rộng `client/endpoints/me.ts` của Task 5. Thêm `packages/api-client/test/preferences.test.ts`, `queries/preferences.ts`, `components/{ListPreferences,ListPreferences.test,AuditTable}.tsx`, `i18n/{vi,en}/preferences.json`.

**Kiểm thử viết trước**

1. Dựng máy ở trạm con, máy ngoài trạm, ba thực thể `equipment`, `equipment_module`, `equipment_contact` và một dòng khách hàng. Với COORD đối chiếu tổng và từng trang với API, cả khi lọc thẳng `entity_id`. Chuyển máy sang trạm khác, tải lại, toàn bộ lịch sử đi theo trạm mới. COORD thuộc trạm không còn máy nào (sau khi chuyển hết máy đi) chỉ thấy thực thể khác. Không dựng người dùng nội bộ không trạm trên giao diện, vì `POST/PUT /users` từ chối (`enforceInternalUserHasStation`); ca tài khoản không có dòng `user_station` giữ ở kiểm thử API `apps/api/test/m1/audit.e2e.test.ts`. ADMIN thấy toàn bộ. Giữ ca API #83 cho máy đã mất và id sai dạng.
2. Mặc định 30 ngày lịch gồm hôm nay, từng biên đơn, đúng 366 ngày, 367 ngày, ngược biên và qua nửa đêm +07. Hai ca sai khoảng → 422 `AUDIT_RANGE_INVALID` tại `to`. Ngày không tồn tại → 400 nếu gửi thẳng. Kiểm thứ tự khi trùng thời điểm.
3. Giữ phân biệt null với `***`. Đối chiếu hai vế `username` dạng email với Task 1 khi có và thiếu `user.manage`. Không lộ giá, cấu hình hoặc thông tin người dùng bị che. Không gọi `/users` dưới quyền COORD. ENG gọi thẳng `/audit` → 403.
4. Hai người và hai mã màn có cấu hình khác nhau. Lưu, tải lại, đặt lại, thiếu cấu hình, cấu hình cũ chứa khóa lạ hay cột vừa mất quyền. Không hồi sinh cột cấm. Bộ lọc thao tác hiện tại ưu tiên hơn mặc định. Thử hai bảng cùng màn lưu lần lượt rồi đặt lại một bảng, kiểm thân PUT vẫn giữ cột hợp lệ của bảng kia. Mô phỏng mất quyền một thẻ. Kiểm `AuditTable` với dữ liệu truyền vào mà không gọi GET. Kiểm `useListView` với hai mục lịch sử khác nhau, Back và sau khi xóa cache.
5. Viết ca đỏ cho thao tác lưu có khóa ngoài danh sách trắng, ví dụ `{ entity: 'user', q: 'mau' }`. Bắt PUT và đòi `filters_json` chỉ có `entity`. Bỏ kiểm danh sách trắng ở giao diện phải làm ca này đỏ. Thử thêm khóa lạ, ID, ngày, mã tự gõ ở khóa hợp lệ, chuỗi thay boolean, dữ liệu cũ và cờ `false` hợp lệ.

**Làm**

- `GET /audit` nhận `Partial<ListAuditQuery>` gồm `entity,entity_id,user_id,from,to,page,page_size`, trả `Page<AuditLogDto>`. `entity_id` là chuỗi. Dùng `listAuditQuerySchema` và `resolveAuditDateRange`. Hiện ai (`user_id` có thể null), thời điểm, nguồn, thực thể, id, trường, cũ, mới. Giữ `at DESC, id DESC` và `total` của máy chủ. Chỉ đọc. Xuất `listAudit(http: Http, query?: Partial<ListAuditQuery>, signal?: AbortSignal): Promise<Page<AuditLogDto>>`. `queries/audit.ts` dùng `['audit', 'listAudit', userId, query ?? null]`.
- `client/endpoints/me.ts` xuất `getPreference(http: Http, query: PreferenceQuery, signal?: AbortSignal): Promise<UserPreferenceDto>` cho `GET /me/preferences?screen_code=AD-05` và `upsertPreference(http: Http, input: UpsertPreferenceInput): Promise<UserPreferenceDto>` cho `PUT /me/preferences`. Chưa lưu thì `columns_json` và `filters_json` đều null. PUT luôn gửi đủ `screen_code, columns_json, filters_json`. Kiểm `upsertPreferenceSchema` sau ghép, tối đa 100 cột, 100 ký tự mỗi tên và 10 KB cho lọc.
- **Danh sách trắng Q5 tại giao diện** Chỉ nhận cờ boolean `active`, `locked`, `has_sla`, `has_modules` và mã liệt kê `role`, `equipment_status`, `service_status`, `equipment_type`, `equipment_line`, `entity`. Khi đọc cấu hình và trước PUT, chỉ lấy phần giao với bộ lọc của màn. Kiểm kiểu và mã thuộc tập lựa chọn hợp lệ, kể cả khi API nhận chuỗi tùy ý. Giữ `false`. Không lưu ô tìm tự do (`q`, `serial_no`, `terminal_no`, `contract_no`), bất kỳ ID nào (gồm `entity_id`, `user_id`, `customer_id`, `branch_id`, `station_id`, `sla_level_id`) hay khoảng ngày (`from`, `to`). AD-05 chỉ lưu `entity` chọn từ danh sách.

**Hợp đồng Task 6 cho các màn sau**

- `queries/preferences.ts` xuất `useListPreferences({ screenCode, tableKey, allowedColumns, allowedFilters }: ListPreferenceOptions): ListPreferenceState` và các kiểu dưới đây. Dùng một khóa `['preferences', 'getPreference', userId, screenCode]` cho toàn màn, kể cả khi có nhiều bảng. Khi PUT, lấy DTO mới nhất trong cache, thay riêng phần bảng đang lưu, giữ phần hợp lệ của các bảng còn lại. Khóa lưu theo màn khi đang ghi, cập nhật cache bằng DTO trả về. Không ghi khi GET chưa xong hoặc lỗi, nguồn mã chưa tải xong hoặc chưa có thao tác lưu/đặt lại.

```ts
type ListFilters = Record<string, string | boolean>
type ListPreferenceOptions = {
  screenCode: string
  tableKey?: string
  allowedColumns: readonly string[]
  allowedFilters: Readonly<Record<string, 'boolean' | readonly string[]>>
}
type ListPreferenceState = {
  columns: readonly string[]
  filters: ListFilters
  isPending: boolean
  isSaving: boolean
  error: unknown
  retry: () => void
  save: (columns: readonly string[], filters: Record<string, unknown>) => Promise<void>
  reset: () => Promise<void>
}
```

- Màn một bảng bỏ `tableKey`, dùng tên cột trần. Với nhiều bảng, `allowedColumns` là danh sách **toàn màn** sau kiểm quyền, có tiền tố `<tableKey>.<col>` như `users.username`. `columns_json` lưu đúng dạng này. Hook trả `columns` và nhận `save` bằng tên trần của bảng đang thao tác.
- Dùng `users`, `roles` cho AD-01, `branches`, `contacts` cho CU-02, `calendars` cho SLA-02 (ngày lễ sửa trong hộp, không có tùy chọn cột, xem Task 11), `contacts`, `modules`, `tickets`, `log` cho các bảng tương ứng ở EQ-02. Không ghép hậu tố vào `screen_code` vì `SCREEN_CODE_RE` chỉ nhận `^[A-Z]+-\d{2}$`. Bảng chưa lưu hoặc hết cột hợp lệ hiện tất cả cột được phép. Đặt lại trả về các cột được phép và lọc mặc định rỗng của bảng đó.
- `allowedFilters` liệt kê quy tắc **toàn màn** theo Q5. Chỉ AD-01 bảng `users` sở hữu `locked,role`, bảng `roles` không thay hai khóa này. CU-01 có `active`, AD-05 có `entity`, EQ-01 có sáu khóa Task 12. Ví dụ CU-01 truyền `{ active: 'boolean' }`. Màn không có bộ lọc thuộc Q5 truyền `{}`. Không thêm tiền tố vào `filters_json`. `filters` là mặc định đã lọc, chỉ dùng khởi tạo nếu chưa có thao tác hoặc trạng thái Back.
- `components/ListPreferences.tsx` xuất `ListPreferences` với `ListPreferencesProps` gồm `state: ListPreferenceState`, `options: readonly { value: string; label: string }[]` (tên cột trần, nhãn đã dịch), `filters: Record<string, unknown>` đang áp dụng, `onReset: () => void` để màn xóa lọc và về trang 1 sau reset thành công. Chọn cột trong bản nháp, lưu qua `state.save`, đặt lại qua `state.reset`. Task 6 tạo `preferences:columns`, `preferences:save`, `preferences:reset`.
- `components/AuditTable.tsx` xuất `AuditTable` với `AuditTableProps` gồm `data: Page<AuditLogDto>`, `page: number`, `pageSize: number`, `onPageChange: (page: number) => void`, `columns: readonly string[]`. Xuất `AUDIT_COLUMNS` theo thứ tự `at,user_id,source,entity,entity_id,field,old_value,new_value`. Nhãn `audit:columns.<tên cột>`, `audit:empty` và `ticket:emptyValue` cho null. Component chỉ hiển thị dữ liệu, tổng và phân trang. Màn cha quản lý tải, lỗi, bộ lọc và quyền. EQ-02 truyền trang từ `/equipment/:id/log`, không cần `audit.view`.
- Cho CU-01 và EQ-01, `queries/preferences.ts` xuất `useListView<T>(screenCode: 'CU-01' | 'EQ-01'): { restored: T | undefined; remember: (view: T) => void }`. Dùng khóa của mục lịch sử React Router (`useLocation().key` từ `history.state.key` hoặc `default` ở mục đầu) làm tham chiếu. Giữ `{ page, page_size, ...bộ lọc đang áp dụng }` **chỉ trong bộ nhớ tab** dưới `['preferences', 'view', userId, scopeSeq, screenCode, location.key]`, giữ đến hết phiên (`gcTime: Infinity` cho riêng nhánh này). Chỉ gọi `remember` sau khi đã khởi tạo theo mặc định hoặc `restored` và mỗi lần áp dụng trang/lọc mới, khôi phục ngay trước truy vấn đầu khi Back. Không ghi nội dung tìm kiếm vào history, URL, `next`, storage hay PUT. `queryClient.clear()` theo K7 xóa cả bản nhớ này. Tải mới hoặc đổi phạm vi chỉ dùng mặc định Q5.

**Bẫy** Không suy trạm từ giá trị cũ/mới. Không lọc lại sau phân trang. Không dựng bộ lọc trạm không có ở API. Không áp khoảng mặc định AD-05 lên nhật ký máy. Không render HTML trong nhật ký. `PreferencesService.upsert` ghi JSON vào nhật ký, không sao chép toàn bộ query vào cấu hình.

**Kiểm tra xong** Chạy riêng `pnpm --filter @vpm/web e2e:real audit.spec.ts`, sau đó chạy B. **Ảnh** Hai trang nhật ký có che dữ liệu, lỗi khoảng ngày và chọn cột ở 1440×900 và 390×844.

### Task 7A – AD-02 cây trạm

**Phức tạp.** FR-M1-04, D37, Q4. Sau 6. Một PR trọn luồng `/tram`, quyền `station.manage`.

**Tệp được sửa** `client/endpoints/stations.ts`, `queries/stations.ts`, `pages/stations/*.tsx` gồm cả `*.test.tsx`. Tạo phần AD-02 trong các tệp dùng chung với 7B của bộ `teams` gồm `routes/management/teams.tsx`, `i18n/{vi,en}/teams.json`, `packages/api-client/test/teams.test.ts`, `e2e/real/teams.spec.ts` và `e2e/real/teams.fixture.ts` nếu cần. Thêm export vào `client/index.ts`. Dùng lại `listStations`, `useListStations`, không sửa `queries/org.ts`.

**Tiền kiểm khả thi** M1 `stations.controller.ts:22–48`, `stations.service.ts:60–98,112–129,171–225` và `packages/shared/src/schemas/stations.ts:19–37`. GET dành cho người nội bộ theo phạm vi. Ghi cần phiên WEB và `station.manage`. PUT nhận đủ trường, bắt buộc có `parent_id`, chỉ kiểm lại phạm vi cha khi đổi cha. Dựng quản lý hẹp bằng `loginWithPermissions` với vai trò tự tạo. Gọi thẳng API cho lựa chọn bị giao diện chặn, mô phỏng lỗi và thứ tự phản hồi bằng Vitest.

**Bảng tiêu chí đạt** Viết trước. E2E dùng API thật và helper chung ở trên.

| Ca bắt buộc | Khẳng định bắt buộc | Tầng kiểm/helper | Đối chứng phải đỏ |
|---|---|---|---|
| ADMIN dựng cây bốn cấp và nhánh khác, chỉ gán trạm cấp hai cho quản lý | Mở cây thấy đúng ba cấp cha → con → cháu. Tập ID trên màn và GET đều bằng tập đã dựng, không lộ nhánh ngoài. | Vitest dựng cây, e2e `expectExactIdSet` | Bỏ nút có cha ngoài danh sách hoặc bỏ cấp cháu. |
| Tạo con, sửa và tải lại | POST đúng cha. PUT đổi tên, loại `OPT` ↔ `BRANCH`, tỉnh, thành phố, trạng thái. GET và màn sau tải lại đúng từng trường, kể cả `false` và `null`. | Vitest client, e2e `expectSafe` | Bỏ `active: false` hoặc gửi sai loại, tỉnh, thành phố. |
| Chỉ sửa tên trạm đầu phạm vi | PUT giữ `parent_id` gốc dù ô chọn thiếu cha. Đọc lại đúng tên và quan hệ cha. | Vitest kiểm body, e2e `expectSafe` | Thay cha ngoài danh sách bằng `null`. |
| Tự làm cha hoặc chọn hậu duệ | Cả hai PUT trả 422 `STATION_CYCLE`, cây không đổi. Màn dịch lỗi vi/en, không hiện lỗi thô. | API thật `[Hồi quy]`, Vitest mô phỏng 422 | Bỏ dịch mã lỗi. |
| Thiếu quyền hoặc thiếu phạm vi tất cả trạm | Thiếu `station.manage` không có menu, không mở được route, ghi trả 403. Quản lý hẹp tạo gốc trả 403. | Vitest route, e2e và `apiCall` `[Hồi quy]` | Bỏ chặn route. |
| POST/PUT và GET nền theo bảng trạng thái | Bấm lặp chỉ ghi một lần. Chưa tải lại khi phiên chưa về. Kiểm đủ tiền tố K7, giữ bản nháp, bỏ kết quả cũ. | Vitest `createDeferred` | Bỏ chờ phiên, bỏ kiểm thế hệ hoặc chỉ làm mới khi màn còn mở. |
| `[Bố cục]` Cây mở ba cấp, hộp sửa | Ở cả bốn khổ, không tràn, ô cuối và nút lưu không bị che. Chỉ ở hai khổ điện thoại, đo cả vùng bấm của nút mở nhánh và các điều khiển trong hộp. | E2E, helper bố cục chung | Vùng bấm mở nhánh dưới 48×48px trên điện thoại. |

**Làm** Dựng cây theo `parent_id` từ `GET /stations` → `StationDto[]`. Đặt hàm ghi và hook ghi trong hai tệp `stations.ts`. Gọi `POST /stations`, `PUT /stations/:id` theo `CreateStationInput`, `UpdateStationInput`.

**Bảng trạng thái bất đồng bộ** Áp dụng cả các dòng chung.

| Thao tác và điều kiện bắt đầu | Tình huống | Hành động bắt buộc |
|---|---|---|
| Sửa từ trạm đã tải, tạo con từ cha trong phạm vi | GET nền về muộn hoặc đổi nút đang sửa | Giữ bản nháp đúng nút. Không dùng cha của nút trước, không suy cha từ danh sách đang lọc. |
| POST/PUT hợp lệ, kể cả khi vừa rời màn | Ghi thành công | `await refreshSession()` trước khi tải lại. Nếu phiên còn hợp lệ và cùng thế hệ, làm mới `['org', 'listStations']`, `['org', 'listCandidates']`, `['org', 'listUsers']`, `['org', 'getUser']`, `teams`, `equipment`, `sla` và `audit` theo K7. |
| Đang chờ phiên sau ghi | Đổi phạm vi, trả `null` hoặc lỗi | Đổi phạm vi thì để Task 5 xóa cache và dựng lại màn. Không tải bằng phạm vi cũ. Nếu lỗi đọc phiên khi vẫn cùng phạm vi, cho thử lại từ bước đọc phiên. |

**Bẫy** #53 mục 1, 12 về đổi cha và quan hệ nhóm còn mở. Không tự sửa quy tắc máy chủ.

**Kiểm tra xong** Chạy riêng `pnpm --filter @vpm/web e2e:real teams.spec.ts`, sau đó chạy B và `pnpm check:test-safety`. **Ảnh** Cây ba cấp và sửa trạm đầu phạm vi ở 1440×900 và 390×844, đủ vi/en theo quy ước chung.

### Task 7K – Khung màn quản trị dùng chung

**Phức tạp.** Chủ dự án duyệt hướng 20/12/2026. Sau 7A và Task 9, trước 7B. Thiết kế, phạm vi, bảng tiêu chí đạt KC-1–KC-20 và bẫy: [`docs/thiet-ke/giao-dien/khung-crud.md`](../../thiet-ke/giao-dien/khung-crud.md). Một PR, worker `gemini-4-neon-high`, người soát Astra + BM (đụng phiên ở `SessionProvider`). Chủ dự án gộp PR thiết kế và kế hoạch này. PR triển khai do trưởng nhóm gộp khi CI xanh và soát đạt, trừ khi diff đụng mã phân quyền.

**Tệp được sửa** `session/useSessionReady.ts`, `queries/scoped-query.ts`, `queries/scoped-write.ts`, `queries/settled-query.ts`, `i18n/form-errors.ts`, `components/admin/*`, `test/helpers/{session,media,query}.ts` và tệp kiểm thử của chúng. Chuyển `useGetSettings`, `useUpdateSettings`, `useUpsertCatalog` trong `queries/settings.ts` theo hợp đồng tương thích ở mục 3.8 của tài liệu thiết kế. Trong `session/SessionProvider.tsx` chỉ thêm import và lời gọi `clearScopedWriteState()` cạnh `clearStationSyncState()`, giữ nguyên lời gọi cũ. Không sửa `queries/stations.ts`, trang cũ hay tệp kiểm thử cũ (KC-18). Chuyển lõi trạm sang khung là Task 7K-2 (phụ lục A của tài liệu thiết kế), chủ dự án tách ngày 20/12/2026, không thuộc đợt 1.4.

**Kiểm tra xong** Lệnh B, `pnpm check:test-safety`, bằng chứng đỏ theo ID KC-1–KC-17, KC-19, KC-20 (KC-18 là hồi quy). Từ 7B, mọi màn danh sách và hộp sửa của Task 8A, 8B, 10–13 dùng khung này theo mục 4 của tài liệu thiết kế.

### Task 7B – AD-06 nhóm KTV

**Phức tạp.** FR-M1-11, D37, D38, Q4. Sau 7A và 7K. Dùng khung theo [`khung-crud.md`](../../thiet-ke/giao-dien/khung-crud.md) mục 4. Một PR trọn luồng `/nhom-ktv`, quyền `team.manage`.

**Tệp được sửa** Bộ `teams` theo quy ước tệp Task 6–14. Thêm `client/endpoints/teams.ts`, `queries/teams.ts`, `pages/teams/*.tsx` gồm cả `*.test.tsx`. Mở rộng các tệp chung ghi ở 7A và `client/index.ts`, giữ nguyên route và ca kiểm AD-02. Dùng lại `listStations`, `listCandidates` và hook trong `queries/org.ts`, không sửa tệp này.

**Tiền kiểm khả thi** M1 `teams.controller.ts:26–66`, `teams.service.ts:98–116,119–193,199–219,383–389,460–480,518–554` và `packages/shared/src/schemas/teams.ts:12–64`. Đổi trạm trên **form tạo** hoặc bộ lọc. PUT không nhận `station_id`. GET danh sách đã kèm `members`, không có GET thành viên riêng. POST tạo nhóm trống. Dùng API thật cho phân quyền, ghi và đọc lại. Dựng COORD, TEAM_LEAD bằng mã vai trò thật qua `POST /users` với dữ liệu tự dựng. `loginWithPermissions` tạo vai trò mới, không thay được mã `TEAM_LEAD`. Với lựa chọn bị lọc, gọi thẳng API rồi kiểm bản dịch bằng Vitest. Dùng Vitest cho đua phản hồi, dữ liệu chưa tải và lỗi giữa hai bước.

**Bảng tiêu chí đạt** Viết trước. E2E dùng API thật và helper chung ở trên.

| Ca bắt buộc | Khẳng định bắt buộc | Tầng kiểm/helper | Đối chứng phải đỏ |
|---|---|---|---|
| COORD tạo nhóm tại trạm con, thêm rồi gỡ thành viên | POST trả nhóm trống. PUT theo id vừa tạo. Tải lại sau mỗi lần, đúng trạm, tên, trạng thái, trưởng và đủ tập thành viên đã chọn, kể cả khi chủ ý gỡ hết. | Vitest client, e2e `expectExactIdSet`, `expectSafe` | Gửi thành viên trong POST hoặc bỏ một id khi PUT. |
| COORD đổi trưởng ở trạm con sang người đang phụ trách nhóm khác. Nhóm cần sửa đã có hai thành viên | Chỉ chọn ứng viên có `TEAM_LEAD` ở trạm đó. Không gọi `/users`. GET lại cả hai nhóm đúng `lead_user_id`, giữ nguyên tập thành viên trước đổi, không trùng. | Vitest kiểm body, e2e đếm yêu cầu và `expectExactIdSet` | Dùng `team_id` để suy trưởng, làm mất thành viên hoặc gọi `/users`. |
| Khi tạo, chọn trưởng chỉ thuộc A, cho tải lại ứng viên A rồi đổi sang B. GET A về sau B | Xóa ngay lựa chọn và ứng viên A trước khi B về. Không gửi trưởng A. Sau cả hai phản hồi chỉ còn ứng viên B. | Vitest `createDeferred`, e2e đổi trạm | Giữ lựa chọn A khi đang tải B hoặc áp kết quả A muộn. |
| Chỉ có `team.view`, hoặc thiếu cả hai quyền đọc nhóm | Chỉ xem được nhóm phụ trách hoặc tham gia qua API với `team.view`. Không mở AD-06, không có điều khiển quản lý, không GET ứng viên. Thiếu cả hai quyền không GET nhóm kể cả khi bỏ đối số `enabled`. | Vitest hook và route, e2e đếm yêu cầu, `apiCall` và `expectExactIdSet` | Mở route cho `team.view` hoặc bỏ kiểm quyền ở hook. |
| Gọi thẳng với phiên và CSRF hợp lệ | Người chỉ có `team.view` gọi POST/PUT nhóm hoặc GET ứng viên → 403. COORD PUT nhóm hoặc GET ứng viên ngoài phạm vi → 404. Dữ liệu nhóm không đổi. | `apiCall`, đọc lại bằng người đủ quyền | `[Hồi quy]` Sai mã hoặc thay đổi dữ liệu. |
| Trưởng trong trạm thiếu vai trò, trưởng ngoài trạm, thành viên ngoài trạm | Lần lượt 422 `TEAM_LEAD_NOT_ELIGIBLE`, `TEAM_LEAD_OUT_OF_SCOPE`, `TEAM_MEMBER_OUT_OF_SCOPE`. Dịch vi/en, không in id từ `details`. | API thật `[Hồi quy]`, Vitest mô phỏng từng mã | Dùng lỗi thô hoặc nhầm hai lỗi trưởng nhóm. |
| Thành viên vừa được thêm vào nhóm hoạt động khác trong phạm vi | Chọn người còn tự do, dùng phiên khác gán vào nhóm kia trước khi lưu. PUT trả 409 `CONFLICT`, hiện bản dịch, đọc lại không mất thành viên cũ. | E2E hai phiên, `expectExactIdSet`, Vitest lỗi vi/en | Báo lưu thành công hoặc hiển thị `details.user_id`. |
| Chưa tải đủ nhóm, bấm lặp, rời màn, đổi phạm vi, lỗi sau ghi | Chưa có danh sách thì 0 PUT. Bấm lặp chỉ ghi một lần. Kiểm tập id, tiền tố làm mới, đọc lại phiên khi đổi nhóm mình và thông báo từng bước theo bảng trạng thái. | Vitest `createDeferred` | Gửi `[]` khi chưa tải, lặp POST sau lỗi PUT hoặc bỏ làm mới khi rời màn. |
| `[Bố cục]` Nhóm trống, hộp sửa thành viên | Ở cả bốn khổ, không tràn, thấy nút lưu và ô cuối. Chỉ ở hai khổ điện thoại, đo cả vùng bấm của hàng chọn thành viên và nút xóa lựa chọn nếu có. | E2E, helper bố cục chung | Vùng bấm chọn thành viên dưới 48×48px trên điện thoại. |

**Làm**

- `GET /teams?station_id=…` → `TeamDto[]` kèm `members`. Cho Task 8A, xuất `listTeams(http: Http, query?: Partial<ListTeamsQuery>, signal?: AbortSignal): Promise<TeamDto[]>` ở client và `useListTeams(query?: Partial<ListTeamsQuery>, enabled?: boolean): UseQueryResult<TeamDto[], Error>` ở `queries/teams.ts`. Khóa `['teams', 'listTeams', userId, query ?? null]`. Kiểm `team.view` hoặc `team.manage` theo Q4 kể cả khi `enabled` mặc định true.
- `GET /teams/candidates?station_id=…` → `TeamCandidateDto[]`. Truyền `enabled` theo `team.manage` và phạm vi vào `useListCandidates`. Khóa ô chọn khi thiếu quyền hoặc ngoài phạm vi. Không dùng `/users` cho COORD.
- Form tạo nhóm cho phép chọn sẵn thành viên. Không chọn thì chỉ gọi `POST /teams`. Có chọn thì sau khi `POST /teams` thành công, gọi tiếp `PUT /teams/:id` theo bảng trạng thái.
- `POST /teams` gửi `station_id,name,lead_user_id,active`. `PUT /teams/:id` gửi `name,lead_user_id,active,member_ids` (thay toàn bộ, tối đa 500). `team_id` của thành viên khác `lead_user_id`. Không in id ngoài phạm vi từ `details`.

**Bảng trạng thái bất đồng bộ** Áp dụng cả các dòng chung.

| Thao tác và điều kiện bắt đầu | Tình huống | Hành động bắt buộc |
|---|---|---|
| GET ứng viên khi đã chọn trạm hợp lệ | Đổi trạm khi đang tải hoặc đã có dữ liệu cũ | Xóa ứng viên, trưởng và thành viên đã chọn của trạm cũ ngay khi đổi. Chỉ cho chọn và lưu với dữ liệu đúng trạm mới. Bỏ phản hồi cũ. |
| PUT đổi trưởng hoặc thay thành viên | Chưa có `members` đúng nhóm, đang tải lại hoặc tải lỗi | Khóa lưu, kiểm lại ngay khi gọi, kể cả callback cũ. Không phát PUT. Khi đã tải, đổi riêng trưởng phải gửi đủ thành viên cũ. GET nền không ghi đè bản nháp. |
| POST đã tạo, sau đó PUT thêm thành viên | PUT lỗi hoặc đổi phạm vi giữa hai bước | Nếu lỗi trong cùng phạm vi, báo đã tạo nhưng chưa thêm được, giữ id nhóm để sửa tiếp, không tạo lần nữa. Đổi phạm vi thì bỏ bước tiếp và bản nháp cũ. |
| POST/PUT thành công, kể cả khi chỉ bước tạo thành công | Còn cùng phạm vi, kể cả khi rời màn | Làm mới `teams`, `['org', 'listCandidates']`, `['org', 'listUsers']`, `['org', 'getUser']` và `audit` theo K7. Nếu thay đổi nhóm của mình, `await refreshSession()`. Không trông chờ `scopeSeq` tăng chỉ vì đổi `team_id`. |

**Kiểm tra xong** Chạy riêng `pnpm --filter @vpm/web e2e:real teams.spec.ts` cho cả hai màn, sau đó chạy B và `pnpm check:test-safety`. **Ảnh** Nhóm trống, COORD đổi trưởng nhóm và xung đột thành viên ở 1440×900 và 390×844, đủ vi/en theo quy ước chung.

### Task 8A – AD-01 thẻ Người dùng và cấp lại mật khẩu

**Phức tạp.** Issue #95. FR-M1-02, FR-M1-13, D12, D36–D38, D43, D45, Q4, Q5. Sau 7B. Một PR. Chủ dự án tách Task 8 ngày 20/12/2026: 8A làm route `/nguoi-dung`, trang hai thẻ, trọn thẻ Người dùng và thẻ Vai trò **chỉ đọc**. 8B làm phần ghi vai trò. Mã ca 08-x giữ nguyên từ bản trước khi tách, ca chia đôi có đuôi `a` (8A), `b` (8B).

**Đọc trước**

- K3–K10, Q4, Q5, Quy ước tệp cho Task 6–14 (cả bảng trạng thái chung và helper), lệnh B.
- [`khung-crud.md`](../../thiet-ke/giao-dien/khung-crud.md) mục 3.1–3.7, đoạn cuối 3.8, mục 4 và 6.
- Đặc tả mục 3.1–3.3, D12 và các D trên, FR-M1-02, FR-M1-13, dòng AD-01 ở mục 8.

**Hiện trạng đã kiểm tại `f4ed8a7`**

| Đã có, dùng lại | Chỗ |
|---|---|
| `listUsers`, `useListUsers`, `useListStations`, `orgKeys` | `client/endpoints/org.ts:26`, `queries/org.ts:18,26,46` |
| `useListTeams`, `teamsKeys` | `queries/teams.ts:32,82` |
| `listCustomers`, `listBranches`, `useListCustomers`, `useListBranches` | `client/endpoints/customers.ts`, `queries/customers.ts` |
| Mẫu hook ghi có `lockId`, thử lại phiên, xác nhận tải lại | `queries/teams.ts:99–208` |
| Mẫu trang: `openSeq`, chờ tải lại, chặn callback cũ | `pages/teams/TeamsPage.tsx:94–215,332–375,468–530` |
| Mẫu hộp sửa chờ bản gốc rồi mới dựng nháp | `pages/teams/TeamFormModal.tsx:836–917` |
| Mẫu lọc, phân trang, áp bộ lọc đã lưu một lần | `pages/audit/AuditLogPage.tsx:155–222,252–292` |
| `apiCall`, `loginWithPermissions`, `loginSession`, `fillSecret` | `e2e/real/fixture.ts:58,776–904` |
| `createStationViaApi`, `createFourLevelStationTree`, `createUserViaApi`, `createAndLoginRoleUser`, `createTeamViaApi` | `e2e/real/teams.fixture.ts` (nhập lại, không sửa) |
| `createCustomer` | `e2e/real/audit.fixture.ts:190` |

Chưa có: route thật `/nguoi-dung`, `endpoints/users.ts`, `endpoints/roles.ts`, `queries/users.ts`, `queries/roles.ts`, `pages/users/`, `i18n/*/users.json`. `pages/samples/UsersPage.tsx` là trang bản mẫu, không đụng. Khóa `nav:users` đã có. Bản dịch mọi mã lỗi của task đã có trong `errors.json`, `common:missingPermission` nhận `{{permission}}`.

**Tệp được sửa** Đủ và chỉ các tệp này.

| Tệp | Việc |
|---|---|
| `client/endpoints/users.ts`, `client/endpoints/roles.ts` | Mới. `roles.ts` của 8A chỉ có `listRoles` |
| `client/endpoints/customers.ts`, `queries/customers.ts` | Chỉ thêm `getCustomer`, `useGetCustomer` |
| `client/index.ts` | Chỉ thêm export |
| `packages/api-client/test/users.test.ts` | Mới, gồm cả `listRoles`, `getCustomer` |
| `queries/users.ts`, `queries/roles.ts`, `queries/users.test.tsx` | Mới |
| `pages/users/{user-form,user-helpers}.ts`, `pages/users/user-form.test.ts` | Mới. Logic thuần, không React |
| `pages/users/useDeniedQuery.ts` | Mới |
| `pages/users/{UsersPage,UsersTab,RolesTab,UserFormModal,CustomerField,CheckboxPicker,ResetPasswordModal,TempPasswordDialog}.tsx` | Mới |
| `pages/users/{UsersPage,UsersTab,UserFormModal,CheckboxPicker,temp-password}.test.tsx` | Mới, mỗi tệp dưới khoảng 700 dòng |
| `routes/management/users.tsx`, `i18n/{vi,en}/users.json` | Mới |
| `e2e/real/{users.spec,users.fixture}.ts` | Mới |
| `test/helpers/k7.ts` | Chỉ thay `getUserKey` tạm ở dòng 9–10 bằng `usersKeys.getUser`. Không đổi danh sách khóa |

Không sửa `queries/org.ts`, `queries/teams.ts`, `components/admin/*`, `SessionProvider`, AUTH-02, router, menu, `errors.json`, `common.json`, `nav.json`, fixture chung, shared, máy chủ.

**Hợp đồng máy chủ dễ làm sai** Đã đối chiếu `packages/shared/src/schemas/users.ts`, `M1/users.service.ts`.

- **PUT thay toàn bộ.** `updateUserSchema` bắt buộc `full_name, locale, role_codes, station_ids, all_stations, locked`. Thiếu một trường là 400. Bỏ `email`, `phone`, `customer_id` thì máy chủ hiểu là `null` và xóa giá trị cũ. Chỉ `team_id`, `branch_ids` được bỏ để giữ nguyên. Vì vậy trường bị khóa do thiếu quyền **vẫn phải gửi giá trị gốc** lấy từ GET chi tiết, trừ hai trường này. (Bản kế hoạch trước ghi "PUT không gửi `role_codes`" là sai, đã sửa.)
- Gửi `team_id` cũ của nhóm ngoài phạm vi người gọi bị 404. Không đổi nhóm thì **bỏ hẳn khóa** `team_id`. Đổi thẳng từ nhóm đang hoạt động sang nhóm khác trả 409 `CONFLICT` không có `details.field`.
- `branch_ids` của người nội bộ, kể cả `[]`, trả 422 `CUSTOMER_ONLY_FOR_SIGNER`.
- 422 của ADMIN, người ký, nhóm và `LAST_ADMIN` đều không có `details.field`.
- Tạo và cấp lại trả `temp_password`. Tự cấp lại trả 403 `SELF_RESET_FORBIDDEN` cả trên WEB. Mọi lệnh ghi cần phiên WEB.
- Quản lý phạm vi hẹp không thấy người ký, người có "tất cả trạm" hay người có quyền cao hơn (404).

**Giao diện mã đã chốt** Tên, tham số và kiểu trả về giữ đúng như dưới.

```ts
// client/endpoints/users.ts – mỗi hàm ghi parse bằng schema shared như endpoints/teams.ts
getUser(http: Http, id: number, signal?: AbortSignal): Promise<UserDto>
createUser(http: Http, input: CreateUserInput): Promise<CreateUserResponse>
updateUser(http: Http, id: number, input: UpdateUserInput): Promise<UserDto>
resetUserPassword(http: Http, id: number): Promise<ResetPasswordResponse>      // body {}
// client/endpoints/roles.ts, customers.ts
listRoles(http: Http, signal?: AbortSignal): Promise<RoleDto[]>
getCustomer(http: Http, id: number, signal?: AbortSignal): Promise<CustomerDto>

// queries/roles.ts, queries/customers.ts, queries/users.ts – hook đọc mới đều dùng useScopedQuery
rolesKeys.listRoles(userId)      // ['roles', 'listRoles', userId]
useListRoles(enabled?: boolean)  // quyền role.manage
useGetCustomer(id: number | null, enabled?: boolean)  // customer.view, ['customers', 'getCustomer', userId, id]
usersKeys.getUser(userId, id)    // ['org', 'getUser', userId, id]
useGetUser(id: number | null, enabled?: boolean)      // user.manage

USER_LOCK_ID = 'users'
USER_CANCEL_KEYS = [['org','listUsers'], ['org','getUser'], ['org','listCandidates'], ['teams']]
USER_INVALIDATION_KEYS = [['org','listUsers'], ['org','getUser'], ['org','listCandidates'], ['teams'], ['roles'], ['audit']]
type OnTempPassword = (tempPassword: string) => void;
useUserMutations(): {
  deps; scopeGenAtRender; syncState; retrySessionRefresh; acknowledgeReload;   // như useTeamMutations
  create(p: { input: CreateUserInput; expectedScope: number; onTempPassword: OnTempPassword }): Promise<ScopedWriteResult<{ user: UserDto }>>;
  update(p: { id: number; input: UpdateUserInput; expectedScope: number }): Promise<ScopedWriteResult<UserDto>>;
  resetPassword(p: { id: number; expectedScope: number; onTempPassword: OnTempPassword }): Promise<ScopedWriteResult<{ userId: number }>>;
}

// pages/users/user-form.ts – thuần, không i18n, không React
interface UserDraft {
  username: string; full_name: string; email: string; phone: string; locale: UserLocale;
  roleCodes: string[]; allStations: boolean; stationIds: number[]; teamId: number | null;
  customerId: number | null; branchIds: number[]; locked: boolean;
}
type UserFormField = 'username' | 'full_name' | 'email' | 'phone' | 'locale' | 'role_codes'
  | 'all_stations' | 'station_ids' | 'team_id' | 'customer_id' | 'branch_ids' | 'locked';
emptyUserDraft(): UserDraft
draftFromUser(user: UserDto): UserDraft
isSignerDraft(draft): boolean            // có CUSTOMER_SIGNER
effectiveAllStations(draft): boolean     // người ký false; có ADMIN true; còn lại draft.allStations
changeCustomer(draft, customerId: number | null): UserDraft   // đổi id và xóa branchIds trong cùng một lần đặt state
buildCreateInput(draft): CreateUserInput
buildUpdateInput(draft, base: UserDto): UpdateUserInput
validateUserDraft(draft, opts: { mode: 'create' | 'edit'; canManageRoles: boolean; base?: UserDto }): Partial<Record<UserFormField, string>>  // giá trị là khóa i18n
interface CallerAccess { roles: readonly string[]; permissions: readonly string[]; allStations: boolean }  // từ me
type RoleLock = { kind: 'missing_permission'; permission: 'customer.view' | 'team.view' } | { kind: 'not_assignable' };
roleLock(role: RoleDto, base: UserDto | null, caller: CallerAccess): RoleLock | null
USER_ERROR_CODE_TO_FIELD: Record<string, UserFormField>

// pages/users/CheckboxPicker.tsx – 8B dùng lại, không sửa
interface CheckboxPickerOption<V extends string | number> { value: V; label: string; lockedReason?: string }  // có lockedReason thì khóa mục đó
CheckboxPicker<V extends string | number>(props: {
  label: string; description?: string; options: readonly CheckboxPickerOption<V>[]; value: readonly V[];
  onChange: (next: V[]) => void; disabled?: boolean; error?: string | null; 'data-testid'?: string;
})
```

**Bảng dữ liệu gửi** `buildCreateInput`, `buildUpdateInput` làm đúng bảng. "Bỏ" nghĩa là không có khóa trong đối tượng.

| Trường | Nội bộ, không ADMIN | Nội bộ, có ADMIN | Có `CUSTOMER_SIGNER` |
|---|---|---|---|
| `role_codes` | `draft.roleCodes` | như trái | như trái |
| `all_stations` | `draft.allStations` | `true` | `false` |
| `station_ids` | `draft.stationIds`, kể cả khi bật tất cả trạm (không làm mất gán cũ) | như trái | `[]` |
| `team_id` khi tạo | Bỏ nếu `null`, còn lại gửi id | như trái | Bỏ |
| `team_id` khi sửa | Bỏ nếu bằng `base.team_id`, còn lại gửi id hoặc `null` | như trái | Bỏ nếu `base.team_id` là `null`, còn lại gửi `null` |
| `customer_id` | `null` | `null` | `draft.customerId` |
| `branch_ids` | Bỏ | Bỏ | Tạo: luôn gửi mảng. Sửa: bỏ nếu cùng khách hàng và cùng tập id với bản gốc, còn lại gửi mảng |
| `email`, `phone` | Cắt khoảng trắng, rỗng thành `null` | như trái | như trái |

`username` chỉ khi tạo, `locked` chỉ khi sửa. Bỏ chọn ADMIN thì ô "Tất cả trạm" trở về `draft.allStations`, không ghi đè nháp.

**Khóa từng vai trò** `roleLock` xét theo thứ tự, gặp dòng đúng đầu tiên thì dừng. Mục bị khóa giữ nguyên trạng thái đang chọn hay không chọn. Nhờ đó không đổi được loại người dùng khi việc đổi sẽ xóa liên kết đang bị khóa theo Q4.

| Thứ tự | Điều kiện | Kết quả |
|---|---|---|
| 1 | `CUSTOMER_SIGNER`, người gọi thiếu `customer.view` | Khóa cả hai chiều, nêu quyền `customer.view` |
| 2 | `CUSTOMER_SIGNER`, bản gốc là người nội bộ có nhóm, người gọi thiếu cả `team.view` lẫn `team.manage` | Khóa, nêu quyền `team.view` |
| 3 | Bản gốc đã có vai trò này, hoặc người gọi có `ADMIN` | Không khóa |
| 4 | Vai trò `ADMIN` | `not_assignable` |
| 5 | `CUSTOMER_SIGNER`, người gọi không có tất cả trạm | `not_assignable` |
| 6 | Vai trò chứa quyền người gọi không có | `not_assignable` |
| 7 | Còn lại | Không khóa |

Máy chủ vẫn là nơi quyết định (`M1/users.service.ts:342–375,795–815,1030–1059`), giao diện chỉ khóa trước để người dùng không gặp 403.

**Kiểm ở biểu mẫu** `validateUserDraft` kiểm ba điều sau bằng mã riêng, vì schema shared cho qua. Sau đó `safeParse` đầu ra của `buildCreateInput` hoặc `buildUpdateInput` bằng schema shared, lấy ô từ `issue.path[0]` của **mọi** lỗi. Schema đã bắt được người nội bộ thiếu trạm (`station_ids`), email sai, tên trống và quá dài.

1. `role_codes` rỗng khi có `role.manage` → chặn cả lúc tạo và sửa (chủ dự án chốt 19/12/2026). Thiếu `role.manage` thì không kiểm, giữ vai trò gốc kể cả rỗng.
2. Người ký kèm vai trò khác → lỗi ở `role_codes`, dùng `errors:SIGNER_ROLE_EXCLUSIVE`.
3. Người ký chưa có khách hàng → lỗi ở `customer_id`, dùng `errors:SIGNER_CUSTOMER_REQUIRED`.

`USER_ERROR_CODE_TO_FIELD`: `ADMIN_REQUIRES_ALL_STATIONS` → `all_stations`. `ROLE_NOT_FOUND`, `SIGNER_ROLE_EXCLUSIVE`, `TEAM_LEAD_NOT_ELIGIBLE` → `role_codes`. `SIGNER_CUSTOMER_REQUIRED`, `CUSTOMER_NOT_FOUND` → `customer_id`. `BRANCH_NOT_OF_CUSTOMER` → `branch_ids`. `SIGNER_NO_STATIONS`, `TEAM_LEAD_OUT_OF_SCOPE` → `station_ids`. `TEAM_MEMBER_OUT_OF_SCOPE` → `team_id`. Mã khác, gồm `LAST_ADMIN`, `CUSTOMER_ONLY_FOR_SIGNER`, 403, 404 và 409 không có `details.field`, hiện ở thông báo chung. Truyền vào `mapApiErrorToForm` đúng các ô **đang hiện**, để lỗi của ô bị ẩn tự về thông báo chung.

**Giao diện đã chốt**

- **Route** `access: { anyOfPermissions: ['user.manage', 'role.manage'] }`, `nav:users`, `order: 40`, `IconUsers`. `UsersPage` dùng `Tabs` với `keepMounted={false}`, thẻ được phép đầu tiên mở sẵn, thẻ không đủ quyền không dựng. Không ghi thẻ vào URL.
- **Thẻ Vai trò của 8A** chỉ đọc: tên theo ngôn ngữ, mã, số quyền, giờ cập nhật. Không có nút ghi, chưa có tùy chọn cột.
- **Cột** `user-helpers.ts` xuất `AD01_COLUMNS` gồm **cả hai bảng** ngay từ 8A: `users.username`, `users.roles`, `users.stations`, `users.team`, `users.locked`, `users.last_login_at`, `users.updated_at`, `roles.code`, `roles.permissions`, `roles.updated_at`. Họ tên và tên vai trò luôn hiện. Hai thẻ truyền cùng `AD01_COLUMNS` và cùng `buildAd01Filters(roles, canManageRoles)`. `GET /roles` lỗi thì `prefs.isPending` luôn đúng, nên khi đó khởi tạo bằng bộ lọc rỗng, không chờ `prefs.isPending` như mẫu AD-05. Khai thiếu bảng kia thì lần lưu sẽ xóa cột của bảng kia (`queries/preferences.ts:171–203,308–319`).
- **Lọc** `q` áp khi bấm Tìm hoặc Enter. `role` khóa khi thiếu `role.manage`. `station_id`, `locked` (tất cả, đang khóa, đang hoạt động). Đổi lọc về trang 1. Trang vượt quá tổng thì lùi về trang cuối. `buildAd01Filters` trả `{ locked: 'boolean', role: <mã từ GET /roles> }`, thiếu `role.manage` thì chỉ `{ locked: 'boolean' }`. `sourcesReady` là `rolesQuery.isSuccess` khi có `role.manage`, còn lại `true`. `GET /roles` lỗi thì vẫn tải danh sách người, bỏ bộ lọc đã lưu.
- **Chọn nhiều** (vai trò, trạm, chi nhánh, sau này là quyền ở 8B) dùng chung `CheckboxPicker`: danh sách ô chọn theo mẫu `TeamFormModal.tsx:732–790`, có ô lọc khi trên 10 mục, khóa được cả danh sách hoặc từng mục. Không dùng `MultiSelect` (nút xóa thẻ nhỏ hơn 48px). Bật, tắt một mục phải giữ nguyên mọi giá trị đã chọn mà danh sách đang không hiện.
- **Trạm** chỉ gửi id người dùng tự chọn, không tự thêm trạm con. `me.stations.all === false` thì khóa ô "Tất cả trạm".
- **Nhóm** là `Select` có mục "Không thuộc nhóm", nhãn gồm tên nhóm và trạm. Nhóm gốc không có trong danh sách thì hiện "Nhóm hiện tại (ngoài danh sách được xem)", không hiện id.
- **Người ký** Có `CUSTOMER_SIGNER` thì ẩn trạm và nhóm, hiện khách hàng và chi nhánh kèm câu "Không chọn chi nhánh nghĩa là được ký cho toàn bộ chi nhánh của khách hàng".
- **`CustomerField`** gồm ô tìm và nút Tìm (gửi `q`), `Select` các khách hàng của trang, `Pagination` khi trên 50. Khách hàng đang chọn không có trong trang thì lấy tên bằng `useGetCustomer`.
- **Q4** Thiếu quyền thì không GET, khóa ô, hiện `common:missingPermission` với tên quyền: vai trò `role.manage`, nhóm `team.view`, khách hàng và chi nhánh `customer.view`. Thiếu `role.manage` thì không có nút Tạo người dùng. Nguồn chọn tải lỗi thì khóa ô đó, có nút Thử lại **trong hộp**, giữ giá trị nháp. Lưu không chờ nguồn chọn, chỉ chờ bản gốc của người đang sửa.
- **Tên quyền** 16 nhãn vi/en đặt lồng hai cấp trong `users.json` (`permissions.user.manage`, `permissions.audit.view_auth`…), vì i18next tách khóa theo dấu chấm. 8B dùng lại.
- **Mật khẩu tạm** hiện trong `TempPasswordDialog` với `data-testid="temp-password"`, cho bôi đen, không có nút chép. Không đóng bằng Esc hay bấm nền. Đóng là xóa khỏi state.
- **Cấp lại** Khóa thao tác ở dòng của chính mình và chặn lại trong hàm xử lý. Người khác thì qua `ResetPasswordModal` xác nhận rồi mới gửi.

**Ranh giới mật khẩu tạm** Làm đúng mẫu này. Mật khẩu chỉ đi qua một biến cục bộ, không vào kết quả hook.

```ts
// queries/users.ts, trong create()
request: async (ctx) => {
  const res = await createUser(http, input);
  ctx.assertScope();
  onTempPassword(res.temp_password);
  return { user: res.user };          // T không chứa mật khẩu
},
// UsersTab.tsx, trong hàm gửi
const box: { value: string | null } = { value: null };
const result = await mutations.create({ input, expectedScope, onTempPassword: (v) => { box.value = v; } });
if (!mountedRef.current || getScopeGeneration() !== expectedScope || openSeqRef.current !== seq) return;
if (result.status === 'succeeded' && box.value !== null) { /* setSecret({ username, password: box.value, scope: expectedScope }) rồi mới đóng hộp cũ */ }
```

- Hộp tạo và hộp xác nhận cấp lại **giữ mở, khóa nút và không đóng được** trong lúc gửi. Đóng ngay khi bấm xác nhận sẽ tăng `openSeq` và làm mất mật khẩu dù máy chủ đã đổi.
- Cấp lại so thêm id đích của hộp đang mở với id đã gửi. `username` lấy từ dòng đã chốt lúc mở.
- Chỉ dựng `TempPasswordDialog` khi `secret.scope` bằng thế hệ hiện tại. Đổi thế hệ thì xóa `secret`.
- GET sau ghi lỗi, kể cả 403 theo 08-S6, không đóng hộp kết quả.

**Bảng trạng thái bất đồng bộ** Áp dụng cả các dòng chung.

| ID | Tình huống | Hành động bắt buộc |
|---|---|---|
| 08-S1a | Mở sửa A rồi B khi GET A chưa về. GET lỗi. Cache cũ đang tải lại lúc mở | Chỉ dựng nháp khi `query.isSuccess && !query.isFetching` **và** `readSettledQuery` có dữ liệu đúng id. Chỉ dùng `readSettledQuery` ở lần dựng đầu sẽ lấy nhầm cache cũ trước khi GET bắt đầu. Bản gốc chốt một lần, GET nền không ghi đè nháp. Ngay trước PUT kiểm lại thế hệ, `openSeq`, id và `readSettledQuery`. Thiếu thì 0 PUT và có nút Tải lại trong hộp |
| 08-S2 | Đổi khách hàng A sang B, GET chi nhánh A về sau, thành công hoặc lỗi | `changeCustomer` xóa chi nhánh ngay. Chỉ hiện và chọn chi nhánh của B. Bỏ cả dữ liệu lẫn lỗi của A |
| 08-S3a | Bấm lặp. 429 `RATE_LIMITED` với `details.reason = LOCK_TIMEOUT`. Rời màn hoặc đổi thẻ trước khi có kết quả | Một lệnh. Giữ nháp, mở lại nút, dịch đúng lỗi chờ khóa. Rời màn thì không hiện mật khẩu ở đâu nữa, ghi thành công vẫn làm mới đủ khóa |
| 08-S4a | Sửa chính mình thành công. Rút quyền hoặc đổi trạm cùng user id khi lệnh đang chờ | `refreshSession: () => id === userId`. Tạo, cấp lại và sửa người khác dùng `'never'`. `/me` lỗi thì chỉ thử lại đọc phiên. Thế hệ đổi thì bỏ dữ liệu, lỗi và mật khẩu của lệnh cũ |
| 08-S5a | Ghi xong, danh sách tải lại lỗi. Rời màn rồi quay lại | Giữ `awaiting_reload`, báo "đã lưu, chưa tải lại được", chỉ thử lại GET. Xác nhận khi GET của khóa đang xem đã xong và `dataUpdatedAt > writeCompletedAt`, kiểm cả lúc mount. Hộp mật khẩu tạm vẫn mở, không gửi lại lệnh ghi |
| 08-S6 | GET danh sách hoặc chi tiết trả 403, 404 | `useDeniedQuery(queryKey)` trả `{ deniedError, retry }`: hủy và xóa đúng khóa, tắt truy vấn đến khi bấm thử lại, đóng hộp sửa. Mẫu `TeamsPage.tsx:81–85,122–130,155–181`. Dùng cho đúng hai nguồn này |

**Bảng tiêu chí đạt** Viết trước. Tên ca là `<ID>: <mô tả>`. Một dòng có nhiều ca thì thêm số: `08-F2.1:`, `08-F2.2:`. Lọc bằng cả dấu hai chấm (`-t "08-1:"`), vì `-t "08-1"` khớp luôn 08-10 đến 08-17. Ca có `[Hồi quy]` không cần đỏ. Ca Vitest tạm bỏ **đúng một** điều kiện ở cột cuối, dán dòng `FAIL`, khôi phục rồi chạy xanh.

| ID | Ca và khẳng định | Tệp | Bỏ điều kiện → khẳng định phải đỏ |
|---|---|---|---|
| 08-F1 | `buildCreateInput`, `buildUpdateInput` cho mọi ô của bảng dữ liệu gửi, kiểm cả việc **có hay không có khóa** (`Object.hasOwn`) | `user-form.test.ts` | Bỏ so `base.team_id` → ca không đổi nhóm có khóa `team_id`. Luôn gửi `branch_ids` → ca nội bộ có khóa |
| 08-F2 | `validateUserDraft` cho ba luật, mỗi luật một ca chỉ sai luật đó. Ca thiếu trạm. Ca vừa sai email vừa thiếu trạm ra **cả hai** lỗi | `user-form.test.ts` | Bỏ từng luật → đúng ca đó đỏ. Chỉ lấy lỗi đầu của schema → ca hai lỗi đỏ |
| 08-F3 | `CheckboxPicker` bật một mục khi có giá trị đã chọn không nằm trong danh sách hiện. Mục có `lockedReason` không bấm được, mục khác vẫn bấm được. Enter trong ô lọc không gửi biểu mẫu ngoài | `CheckboxPicker.test.tsx` | Lấy giá trị mới chỉ từ mục đang hiện → mất giá trị ẩn. Bỏ `disabled` theo mục → mục khóa bấm được |
| 08-F5 | `roleLock` cho bảy dòng của bảng, mỗi dòng ít nhất một ca chỉ dòng đó quyết định. Dòng 1 kiểm cả người ký sang nội bộ và ngược lại | `user-form.test.ts` | Bỏ từng dòng 1, 2, 4, 5, 6 → đúng ca đó trả `null`. Bỏ dòng 3 → vai trò gốc bị khóa |
| 08-C1 | URL, phương thức, body, CSRF, `signal` của sáu hàm. Cấp lại gửi `{}`. PUT giữ `false`, `[]` | `api-client/test/users.test.ts` | Bỏ `locked` khỏi body **sau** `parse` → body thiếu khóa |
| 08-1 | Bốn vai: chỉ `user.manage`, chỉ `role.manage`, cả hai, không có. (1) Route và menu thật nhận một trong hai quyền. (2) Trang dựng đúng tập thẻ. (3) E2E: 0 GET nguồn của thẻ bị cấm. COORD không vào được, gọi thẳng hai danh sách đều 403 | `UsersPage.test.tsx` (ca 1 qua `managementRoutes`, ca 2 dựng trang), e2e đếm GET | Ca 1: đổi `anyOfPermissions` thành một quyền → vai chỉ `role.manage` bị chặn. Ca 2: bỏ lọc thẻ → hiện thẻ bị cấm |
| 08-3 | Quản lý hẹp có 51 người trong phạm vi, thêm người ngoài nhánh và người quyền cao hơn. Màn và API đúng tập id và `total`. Từ trang 2 đổi từng lọc về trang 1, `locked=false` có trong URL | `UsersTab.test.tsx`, e2e `collectAllApiPages`, `expectUiIdsMatchApi` | Bỏ `setPage(1)` → truy vấn còn `page=2`. Dùng `if (locked)` → URL thiếu `locked=false` |
| 08-5 | Chọn ADMIN cùng vai trò khác: ô "Tất cả trạm" bật và khóa, body POST **và** PUT đều `all_stations: true`. Bỏ ADMIN thì ô trở lại như trước. Tải lại còn đủ vai trò và cờ | `UserFormModal.test.tsx`, e2e | Dùng `draft.allStations` thay `effectiveAllStations` → body `false` |
| 08-6, 08-9, 08-11 | API thật trả đúng mã, đọc lại không đổi. **08-6:** ADMIN gửi POST và PUT có vai trò ADMIN, `all_stations: false`, một trạm hợp lệ → `ADMIN_REQUIRES_ALL_STATIONS` (thiếu trạm sẽ ra 400 trước). **08-9:** đổi trạm mất phạm vi nhóm đang tham gia → `TEAM_MEMBER_OUT_OF_SCOPE`. Trưởng **hai** nhóm bỏ vai trò trưởng nhóm → `TEAM_LEAD_NOT_ELIGIBLE`, mất trạm của một nhóm → `TEAM_LEAD_OUT_OF_SCOPE`. **08-11:** `SIGNER_CUSTOMER_REQUIRED`, `SIGNER_NO_STATIONS`, `SIGNER_ROLE_EXCLUSIVE`, `BRANCH_NOT_OF_CUSTOMER`, `CUSTOMER_ONLY_FOR_SIGNER` | e2e `apiCall` `[Hồi quy]` | – |
| 08-19a | Gán mã vai trò không tồn tại trả 422 `ROLE_NOT_FOUND` | e2e `apiCall` `[Hồi quy]` | – |
| 08-20a | Tạo trùng `username` trên màn: 409 hiện tại ô, giữ nháp, sửa tên rồi lưu được | e2e | – |
| 08-E1 | Mỗi mã một ca: các mã 422 ở 08-6, 08-9, 08-11, `LAST_ADMIN`, `ROLE_NOT_FOUND`, 409 đổi nhóm, 409 `details.field = username`, 429 `RATE_LIMITED` với `details.reason = LOCK_TIMEOUT`. Lỗi đúng ô hoặc thông báo chung, vi/en, giữ nháp, nút mở lại, không có `message` hay id từ `details` | `UserFormModal.test.tsx` | Xóa dòng `ROLE_NOT_FOUND` (ô đang hiện) trong `USER_ERROR_CODE_TO_FIELD` → lỗi rơi sang thông báo chung |
| 08-7 | Khóa hoặc gỡ ADMIN cuối trả 422 `LAST_ADMIN`, vẫn đăng nhập lại được. Ca này tự đăng nhập bằng `adminCredentials` và tự đổi mật khẩu để giữ mật khẩu mới, vì `adminSession` không trả ra | e2e `apiCall` `[Hồi quy]` | – |
| 08-8 | Tạo với hai vai trò, trạm cha, nhóm ở trạm con. Chỉ sửa tên: body HTTP còn email, điện thoại, ngôn ngữ, hai vai trò, đúng một id trạm cha, không có khóa `team_id`. Tải lại đúng liên kết | `UserFormModal.test.tsx`, e2e `expectExactIdSet` | Bỏ `email` trong `buildUpdateInput` → body HTTP có `email: null` (schema tự điền) |
| 08-10 | Người ký của khách hàng ở trang 2, chọn hai chi nhánh, lưu, GET lại đúng **hai** id. Đổi khách hàng theo 08-S2. Lưu không chi nhánh, GET trả `branch_ids: []`. Mở sửa lại thấy tên khách hàng | `UserFormModal.test.tsx` `createDeferred`, e2e | Bỏ xóa `branchIds` trong `changeCustomer` → body còn id chi nhánh A |
| 08-12 | Có `user.manage`, lần lượt thiếu `role.manage`, hai quyền nhóm, `customer.view`. 0 GET nguồn bị thiếu. Ô khóa nêu đúng quyền. Thiếu `role.manage` không có nút Tạo. Sửa tên rồi GET còn nguyên vai trò, nhóm, khách hàng, chi nhánh. Người được sửa chỉ giữ vai trò có quyền là tập con của người gọi, nếu không sẽ 404. Sửa người ký cần người gọi có tất cả trạm | `UserFormModal.test.tsx`, e2e đếm GET | Bỏ kiểm `customer.view` ở `enabled` của `useListCustomers` (hook này không tự kiểm quyền) → có GET. Gửi `role_codes: []` khi ô khóa → body sai |
| 08-13a | Lưu cột người dùng và lọc khi cache đã có cột `roles.*`: PUT giữ `roles.*`, `filters_json` chỉ có `locked: false` và `role` hợp lệ, không có `q`, `station_id`, mã lạ. Đặt lại tùy chọn xóa cả bốn lọc | `UsersTab.test.tsx`, e2e tải lại | Chỉ khai cột `users.*` → mất `roles.*` |
| 08-14 | Tạo, đăng nhập bằng mật khẩu tạm, bị buộc đổi, đổi ở AUTH-02 thì `must_change_password` tắt. Hủy cấp lại gửi 0 POST, xác nhận gửi đúng một POST `{}` tới đúng id. Phiên cũ GET `/me` trả 401. Đăng nhập lại buộc đổi, đổi xong cờ tắt. Nhật ký đúng người, có lần bật lại cờ | `temp-password.test.tsx`, e2e hai phiên, `fillSecret` | Gọi `resetPassword` khi mở hộp xác nhận → có POST trước xác nhận. Đóng hộp ngay khi bấm xác nhận → không hiện mật khẩu |
| 08-15 | Sau tạo và cấp lại: mật khẩu chỉ có trong hộp kết quả. Quét toàn bộ query cache, mutation cache, `useScopedWriteState`, URL, storage đều không có. Đóng, Back, đổi người, đổi phạm vi thì không còn trong DOM. Nhật ký không có | `temp-password.test.tsx`, `queries/users.test.tsx`, e2e, đều dùng `expectSafe` | `create` trả nguyên `res` từ `request` → ca hook thấy mật khẩu trong `result.data`. Bỏ `setSecret(null)` khi đóng → còn trong DOM |
| 08-16 | Dòng của mình: thao tác cấp lại bị khóa, gọi thẳng hàm xử lý gửi 0 POST. API trả 403 `SELF_RESET_FORBIDDEN`, phiên còn dùng được, `must_change_password` không đổi | `UsersTab.test.tsx`, e2e `apiCall` `[Hồi quy]` | Bỏ `disabled` của thao tác → nút bấm được |
| 08-17 | Khóa rồi mở khóa: body và GET lần lượt `true`, `false`. Phiên cũ mất hiệu lực. Đăng nhập khi khóa trả 401 `ACCOUNT_DISABLED`, mở khóa thì vào được | `UserFormModal.test.tsx`, e2e hai phiên | Gửi `locked: true` cố định → body lần hai sai |
| 08-2a, 08-4a | `[Hồi quy]` Phiên APP: GET danh sách, **chi tiết** người và vai trò 200, ba lệnh ghi người 403 `WEB_SESSION_REQUIRED`. Quản lý hẹp: GET, PUT, cấp lại ngoài phạm vi 404. Gán ADMIN, `CUSTOMER_SIGNER` hoặc vai trò vượt quyền 403. Dữ liệu không đổi | e2e `apiCall` | – |
| 08-W1 | Hook ghi truyền đúng `lockId`, quyền, thế hệ, hai danh sách khóa (kỳ vọng **viết thẳng trong ca**, không nhập hằng sản phẩm) và chính sách đọc phiên của từng lệnh. Đổi thế hệ sau `await` lõi trả `stale` | `queries/users.test.tsx`, `expectK7Invalidated`, `expectK7Untouched` | Xóa một khóa làm mới → đỏ. Bỏ so thế hệ sau lõi → trả `succeeded` |
| 08-21a | 08-S1a, S2, S3a, S4a, S5a, S6, mỗi dòng một ca trở lên, phản hồi điều khiển bằng `createDeferred`. S4a có ca rút quyền cùng user id khi lệnh tạo đang chờ: không mật khẩu, không lỗi cũ. Đối chứng xem bảng dưới | `UsersTab.test.tsx`, `UserFormModal.test.tsx` | Bảng dưới |
| 08-22a | `[Bố cục]` Hai thẻ, hộp tạo nội bộ, hộp người ký, hộp **sửa**, xác nhận cấp lại. Bốn khổ: không tràn, thấy ô cuối và nút lưu **sau khi cuộn**. Hai khổ điện thoại: vùng bấm và cỡ chữ của mọi ô nhập, đo khi danh sách vai trò, trạm đã tải và khi hộp thả xuống đang mở. **Bỏ chọn** một vai trò trên điện thoại | e2e | – |

**Dựng đối chứng cho 08-21a** Mỗi ca dựng dữ liệu sao cho chỉ điều kiện cần chứng minh chặn được.

| Ca | Dữ liệu dựng | Bỏ → đỏ |
|---|---|---|
| S1a, lấy cache cũ | Cache của A đã xong từ trước nhưng quá hạn. Mở A, giữ GET mới. Ở lần dựng đầu cache còn `idle` nên `readSettledQuery` vẫn trả dữ liệu cũ | Bỏ `!query.isFetching` → nháp có tên cũ |
| S1a, callback lượt trước | Mở A, giữ callback gửi, đóng, mở lại **cùng A**, cache hợp lệ, rồi gọi callback cũ | Bỏ so `openSeq` → 1 PUT |
| S2 | Chọn A, giữ GET chi nhánh A, chọn B. Hai ca: GET A trả dữ liệu, GET A trả lỗi, đều sau khi đã chọn B | Bỏ `customerId` khỏi khóa của `useListBranches` → chi nhánh hoặc lỗi của A hiện khi đang chọn B |
| S3a | Giả lập `useUserMutations` có lệnh ghi chưa hoàn tất, gửi biểu mẫu hai lần liền. Đếm số lần gọi hook, không đếm POST vì lõi đã tự chặn bằng `busy` | Bỏ chặn gửi lặp ở giao diện → gọi hook 2 lần |
| S4a | Sửa chính mình | Đổi thành `'never'` → 0 GET `/me` |
| S5a | Cache thành công, `idle`, không bị đánh dấu cũ, nhưng `dataUpdatedAt <= writeCompletedAt` | Bỏ so mốc thời gian → pha chờ thoát sớm |
| S6 | GET danh sách trả 403 sau khi đã có dữ liệu. Kiểm riêng `getQueryData` của đúng khóa và DOM | Bỏ xóa cache → `getQueryData` còn dữ liệu |

**Bẫy** Các lỗi bị trả lại nhiều lần ở 7A, 7B. Tự rà từng dòng trước khi mở PR.

- Khẳng định có thể in dữ liệu: không dùng `toHaveText`, `toEqual`, `toHaveValue` cho thông báo lỗi, body, DTO, mật khẩu. So trong bộ nhớ rồi `expectSafe(boolean, 'câu cố định')`. Có cả ca Playwright.
- Kỳ vọng lấy từ chính hằng của sản phẩm thì không bắt được lỗi. Viết thẳng giá trị.
- Một ca đỏ mà hai điều kiện cùng che thì không chứng minh gì. Mỗi ca chỉ để một điều kiện chặn.
- Nút thử lại đặt sau hộp thoại thì không bấm được. Mọi đường thử lại của hộp nằm trong hộp.
- `FormModalShell` bọc `<form>`. Nút phụ bên trong cần `type="button"`, Enter trong ô tìm cần `preventDefault()`.
- Tên dài 200 ký tự liền nhau: đặt `overflowWrap: 'anywhere'` ở mọi thông báo và ô có chèn tên. `expectNoOverflowInPageAndDialogs` coi ô nhập chứa chuỗi dài là tràn, nên ca tên dài đo trực tiếp phần tử.
- `Badge` trong cột thẻ điện thoại dùng `component="span"`. Số đếm có khóa `_one`, `_other` ở cả hai ngôn ngữ.
- Giới hạn đăng nhập đã tắt sẵn trong e2e thật, không cần đặt lại. Mỗi ca mặc định 60 giây. Ca 51 người đặt `test.setTimeout(180_000)`, tạo người qua API. Quản lý hẹp có thể thấy chính mình, tính cả người đó vào tập id và `total` mong đợi.
- Tệp `*.test.ts` chạy không có DOM, `*.test.tsx` mới có.
- Chụp ảnh khi hộp mật khẩu tạm đang mở là lộ bí mật.

**Các bước** Làm theo thứ tự. Mỗi bước: viết ca, chạy đỏ, viết mã, chạy xanh, commit, push. Được chia nhỏ hơn, không dồn nhiều bước vào một commit.

1. Client: ba tệp endpoint, export, `users.test.ts`. Ca 08-C1.
2. `user-form.ts`, `CheckboxPicker.tsx`. Ca 08-F1–F3, F5.
3. `queries/users.ts`, `queries/roles.ts`, `useGetCustomer`, đổi `k7.ts`. Ca 08-W1, phần hook của 08-15.
4. Route, `UsersPage`, `UsersTab`, `RolesTab`, `useDeniedQuery`, `users.json`. Ca 08-1, 08-3, 08-13a, S5a, S6.
5. `UserFormModal`, `CustomerField`. Ca 08-5, 08-8, 08-10, 08-12, 08-17, 08-E1, S1a–S4a.
6. `ResetPasswordModal`, `TempPasswordDialog`. Ca 08-14–08-16.
7. E2E, chia ca theo dữ liệu cần dựng: hành trình người nội bộ, người ký, mật khẩu tạm, phạm vi và quyền, hồi quy API, bố cục.
8. Đối chứng đỏ còn thiếu, `pnpm check:test-safety`, lệnh B, ảnh, mở PR.

**Kiểm tra xong** Trong lúc làm chỉ chạy tệp liên quan: `pnpm --filter @vpm/web exec vitest run <tệp> -t "<ID>:"`, ca client `pnpm --filter @vpm/api-client exec vitest run test/users.test.ts`, e2e `pnpm --filter @vpm/web e2e:real users.spec.ts`. Trước khi mở PR chạy B và `pnpm check:test-safety`. PR có bảng `ID | tệp:dòng ca | điều kiện đã bỏ (tệp:dòng) | dòng FAIL thật`.

**Ảnh** Hai thẻ, ADMIN khóa tất cả trạm, chọn chi nhánh, xác nhận cấp lại trước khi gửi. Hai khổ 1440×900 và 390×844, đủ vi/en. Không chụp mật khẩu tạm.

### Task 8V – Kiểm phiên bản khi sửa sáu loại bản ghi

**Phức tạp.** Issue #153. FR-M1-02, FR-M1-12, FR-M2-01–08, đặc tả mục 6.2 ("Phiên bản bản ghi") và 9.1. Sau 8A, **trước 8B và 10**. Một PR, gồm máy chủ và phần sửa hộp Người dùng của 8A. **Chủ dự án gộp** vì có migration và sửa `users.service.ts`, `roles.service.ts`.

**Mục tiêu** Hai người cùng sửa một bản ghi thì người lưu sau nhận 409 `STALE_VERSION`, không ghi đè người trước. Áp dụng cho người dùng, vai trò, khách hàng, chi nhánh, liên hệ và cấu hình khách hàng, theo mẫu M4 (`M4/sla-config.service.ts:105–113`).

Đã đối chiếu mã tại `0fa22d1`. `M2/` là `apps/api/src/modules/m2-customers/`, `api-test/` là `apps/api/test/`.

**Quyết định đã chốt**

| # | Quyết định |
|---|---|
| V1 | Thêm cột `version`, không dùng `updated_at`, vì đăng nhập cũng đổi `updated_at` (`M1/auth.service.ts:204–214`). |
| V2 | DTO đọc có `version: number`. Riêng `CustomerConfigDto.version` là `number \| null`, `null` khi chưa có dòng lưu (`is_default: true`). |
| V3 | PUT **bắt buộc** gửi `base_version`. Thiếu hoặc sai kiểu trả 400 `VALIDATION_FAILED`. Chỉ cấu hình khách hàng nhận `null`, nghĩa là "tôi thấy bản mặc định chưa lưu". POST không nhận khóa này. |
| V4 | Lệch thì 409 `STALE_VERSION`, `details: { current_version }`, 0 dòng ghi, 0 dòng nhật ký. |
| V5 | **Thứ tự kiểm:** 401, 403 thiếu quyền gọi API → 400, 422 chỉ dựa vào dữ liệu gửi lên (schema và `validateUserRules`, giữ nguyên chỗ) → 404 không có hoặc ngoài phạm vi → **409 lệch phiên bản** → mọi kiểm cần đọc CSDL còn lại (403 gán vượt quyền, 400 mã danh mục, 422, 409 `CONFLICT`) → không đổi gì thì trả bản hiện tại. Lệch phiên bản mà nội dung trùng vẫn là 409, như M4. `assertAdminHasAllStations` (`M1/users.service.ts:1049`) **giữ nguyên chỗ**, tức sau 409: chủ dự án chốt 14/12/2026 nó phải đứng sau kiểm quyền gán, để người không đủ quyền nhận 403 chứ không phải 422 (chú thích ở `:85–86`). |
| V6 | Mỗi lần ghi thật tăng đúng 1, kể cả khi chỉ đổi bảng nối (vai trò, trạm, chi nhánh của người dùng, quyền của vai trò). Không đổi gì thì không tăng. |
| V7 | `version` của sáu loại này **không ghi vào nhật ký**. Nhật ký phiên bản của M4 giữ nguyên. |

**Đường ghi nào tăng phiên bản** Quy tắc: tăng khi đổi trường mà PUT của bản ghi đó ghi đè.

| Đường ghi | Chỗ | Tăng |
|---|---|---|
| `PUT /users/:id` | `M1/users.service.ts:1137–1152` | Có |
| `PUT /me` (tên, email, điện thoại, ngôn ngữ) | `M1/auth.service.ts:483–495` | Có. Không đòi `base_version` |
| `PUT /teams/:id` gỡ hoặc thêm thành viên (đổi `team_id`) | `M1/teams.service.ts:604–611`, `619–626` | Có, chỉ người bị gỡ hoặc được thêm |
| Đăng nhập đúng hoặc sai, khóa tạm, đổi mật khẩu | `M1/auth.service.ts:139,161,206,343,367,401` | Không |
| `POST /users/:id/reset-password` | `M1/users.service.ts:1288–1299` | Không. PUT không ghi đè mật khẩu |
| `PUT /roles/:id` | `M1/roles.service.ts:226–235` | Có |
| PUT khách hàng, chi nhánh, liên hệ, cấu hình | `M2/customers.service.ts:193`, `branches.service.ts:272`, `contacts.service.ts:261`, `customer-config.service.ts:186` | Có, chỉ đúng bản ghi đó. Sửa chi nhánh, liên hệ, cấu hình không tăng của khách hàng |
| POST, nhập Excel M3, `create-admin` | Chỉ thêm dòng mới | Bắt đầu từ 1 nhờ mặc định của cột, không sửa mã |

**Tệp được sửa**

| Tệp | Việc |
|---|---|
| `M1/schema.ts`, `M2/schema.ts` | Thêm cột và CHECK |
| `apps/api/src/migrations/0014_record_versions.sql`, `meta/` | Sinh bằng Drizzle |
| `apps/api/src/common/record-version.ts` | Mới. `assertBaseVersion` |
| `M1/core/audit-diff.ts` | V7 |
| `M1/{users,roles,auth,teams}.service.ts`, `M2/{customers,branches,contacts,customer-config}.service.ts` | Theo hai bảng trên |
| `packages/shared/src/schemas/{base-version.ts,users.ts,roles.ts,customers.ts}` | Tệp đầu mới, không thêm vào `index.ts` |
| `client/endpoints/users.ts` | Thêm `base_version` vào body của `updateUser`. Làm cùng bước 3 với schema |
| `pages/users/{UsersTab.tsx,user-form.ts}`, `api/stale-version.ts` | Phần web bên dưới. Tệp cuối mới |
| `mock/db/{accounts,seed,selectors,store}.ts` | `version: 1` cho người dùng, khách hàng, chi nhánh mẫu |
| Kiểm thử | Mới: `api-test/helpers/{record-version,migration-db}.ts`, `api-test/m1/{record-version.e2e,record-version-migration}.test.ts`, `api-test/m2/record-version.e2e.test.ts`, `packages/shared/test/record-version.test.ts`. Sửa: các tệp ở mục "Kiểm thử cũ phải sửa" |

Không sửa controller, `CallerVerificationService`, M3, M4, `schemas/sla.ts`, `UserFormModal.tsx`, tệp ngôn ngữ, đặc tả. Không thêm thư viện: đây là một phép so số nguyên, M4 đã có mẫu.

**Giao diện mã**

```ts
// packages/shared/src/schemas/base-version.ts
export const baseVersionSchema: z.ZodNumber;      // z.number().int().min(1).max(2_147_483_647)

// apps/api/src/common/record-version.ts
export function assertBaseVersion(label: string, baseVersion: number | null, currentVersion: number | null): void;
// khác nhau: throw new ApiError(409, 'STALE_VERSION', `${label} version does not match latest version`, { current_version: currentVersion })

// apps/web/src/api/stale-version.ts – 8B, 10 và 11 dùng lại
export function isStaleVersionError(error: unknown): boolean;   // ApiRequestError và code === 'STALE_VERSION'

// apps/api/test/helpers/record-version.ts
export type VersionedTable = 'user' | 'role' | 'customer' | 'branch' | 'contact';
export async function versionOf(db: Db, table: VersionedTable, id: number): Promise<number>;           // không thấy dòng thì ném lỗi
export async function configVersionOf(db: Db, customerId: number): Promise<number | null>;            // không có dòng thì null

// apps/api/test/helpers/migration-db.ts – chuyển từ m1/session-migration.test.ts, không đổi hành vi
export interface RawTestDb;                                                                            // dòng 32–36
export async function createIsolatedDb(migrationsDir: string): Promise<RawTestDb>;
export async function buildMigrationsDirThrough(lastIdx: number): Promise<string>;                     // thay buildPre0013MigrationsDir, 0013 gọi với 12
```

**Làm: máy chủ**

1. **Cột** Cả sáu bảng: `version: integer('version').notNull().default(1)` và `check('<bảng>_version_check', sql\`${table.version} >= 1\`)`, `<bảng>` là `user`, `role`, `customer`, `branch`, `contact`, `customer_config`. `customerConfigs` chưa có tham số thứ ba của `pgTable`, thêm vào. Chạy `pnpm --filter @vpm/api db:generate --name record_versions`. SQL sinh ra phải chỉ có 6 `ADD COLUMN "version" integer DEFAULT 1 NOT NULL` và 6 `ADD CONSTRAINT`. Có lệnh khác thì dừng và hỏi. Không sửa tay SQL.
2. **Schema** Thêm `base_version: baseVersionSchema` vào `updateUserSchema` (trong `strictObject`, trước `superRefine`), `updateRoleSchema`, `updateCustomerSchema`. `updateBranchSchema` và `updateContactSchema` đang **là chính** schema tạo (`customers.ts:123,165`): đổi thành `create….extend({ base_version: baseVersionSchema })`. Zod giữ chế độ chặt khi `extend`. `updateCustomerConfigSchema` dùng `baseVersionSchema.nullable()`, không `optional`. Thêm `version` vào sáu DTO.
3. **DTO** Điền `version` ở `toUserDto`, `toRoleDto`, `toCustomerDto`, `toBranchDto`, `toContactDto` và bốn chỗ trả `CustomerConfigDto`. Thêm `version` vào `RoleRow` (`roles.service.ts:22–29`). `UsersService.list` và `getById` liệt kê từng cột (`users.service.ts:672–688`, `725–740`), nên thêm cả ở hai câu này và ở `PublicUserRow`. `RolesService.list` (`roles.service.ts:63–85`) đang đọc vai trò và quyền bằng hai truy vấn rời: bọc trong một giao dịch `repeatable read`, `read only` như `users.service.ts:712`, để không trả phiên bản cũ kèm quyền mới.
4. **Chỗ gọi `assertBaseVersion`**

| Service | Đặt ngay sau | Bản hiện tại lấy từ |
|---|---|---|
| `UsersService.update` | `assertVisibleTarget` (dòng 1021) | `existing` trong `lockedUsers`, đã `FOR UPDATE` |
| `RolesService.update` | Kiểm 404 (dòng 177), trước `ROLE_PROTECTED` | `existing`, đã tuần tự nhờ khóa `RBAC_ADMIN` |
| `CustomersService.update`, `BranchesService.update`, `ContactsService.update` | Kiểm 404. Khách hàng: trước `nextActive` (dòng 179). Hai loại kia: trước `assertCode` | `existing`, đã `FOR UPDATE` |
| `CustomerConfigService.upsert` | Đọc `existing` (dòng 131) | `existing?.version ?? null`. Dòng khách hàng đã khóa nên hai lần lưu đầu chạy lần lượt |

5. **Tăng** Trong `.set()` của lệnh ghi thật: `version: existing.version + 1` (`before.version + 1` ở `updateMe`). Hai lệnh nhiều dòng của `TeamsService` dùng `version: sql\`${users.version} + 1\``. Không tăng ở lệnh `insert`.
6. **Nhật ký** Trong `audit-diff.ts`, bỏ qua khóa `version` khi `entity` thuộc `user`, `role`, `customer`, `branch`, `contact`, `customer_config`, ở **cả ba nhánh** tạo, xóa, sửa. **Không** thêm `version` vào `IGNORED_FIELDS`, vì M4 cần ghi.

**Làm: hộp Người dùng (8A)**

- `buildUpdateInput` thêm `base_version: base.version`. `base` là bản gốc của nháp, **không** lấy từ cache lúc bấm Lưu.
- `UsersTab.handleSubmit`: đổi `!sameEditableUser(live, payload.base)` (dòng 471) thành `live.version !== payload.base.version`. Xóa `sameEditableUser`. `sameIdSet` còn dùng ở `buildUpdateInput`, giữ lại.
- Nhánh `result.status === 'error'` (dòng 507):

```ts
if (payload.kind === 'edit' && isStaleVersionError(result.error)) {
  void queryClient.invalidateQueries({ queryKey: usersKeys.getUser(userId, payload.id), exact: true });
  setConflictSeq(payload.openSeq);
} else {
  setSubmitError(result.error);
}
```

Gọi `invalidateQueries` trước để cache hết "xong" ngay. Nút "Tải bản mới" vì thế khóa tới khi GET mới về, không nạp nhầm bản cũ. Không cần pha hay thông báo mới, phần còn lại dùng máy trạng thái có sẵn:

| Sau 409 `STALE_VERSION` | Hộp |
|---|---|
| Đang GET lại | Giữ nháp, hiện `users.form.conflict`, khóa Lưu, khóa "Tải bản mới" |
| GET xong | "Tải bản mới" bấm được. Bấm thì thay cả bản gốc lẫn nháp, bỏ cảnh báo, mở Lưu |
| GET lỗi 5xx, mất mạng | Giữ nháp, khóa Lưu, hiện thêm "Tải lại". Tải lại xong thì như dòng trên |
| GET 403, 404 | `useDeniedQuery` đóng hộp và xóa nháp, như 8A |
| Bản mới lại bị người khác sửa | PUT kế tiếp nhận 409, lặp lại từ dòng đầu. Không tự gửi lại |

Các 409 khác giữ đúng cách hiện của 8A: trùng tên đăng nhập khi tạo ở ô tên đăng nhập (`UserFormModal.test.tsx:177–202`), còn lại ở thông báo chung. Không hiện `current_version`.

**Kiểm thử cũ phải sửa**

- **API: 105 lệnh PUT ở 16 tệp** gửi thiếu `base_version`. Liệt kê bằng `rg -n "\.put\((.)/api/v1/(users|roles|customers)" apps/api/test | rg -v sla-config`, ra 104 dòng, cộng `.put(url)` ở `m1/users.e2e.test.ts:1253`. Các đường `/customers/…/{branches,contacts,config}` nằm trong số này. Ghi số trước và sau vào PR.
  - Thêm cho **mọi** lệnh, kể cả ca mong 400, 401, 403, 404. Nếu thiếu, ca mong 400 vẫn xanh nhưng vì sai lý do (ví dụ `m2/customer-config.e2e.test.ts:104–146`, `m1/roles.e2e.test.ts:338`, `m1/users.e2e.test.ts:239`).
  - Lấy bằng `versionOf` hoặc `configVersionOf`, không viết số cứng, trừ id không tồn tại thì dùng 1.
  - Đọc phiên bản **trước** khi mở giao dịch chặn hoặc gọi `raceBlockerThenWaiter…`, `runWriterFirstRace`, `runRevokeFirstRace`. PGlite chỉ có một kết nối, đọc bên trong sẽ treo.
- `m2/customer-config.e2e.test.ts:292–353` đang mong cả hai lần lưu đầu đồng thời đều 200. Đổi thành đúng một 200, một 409, đây là thay đổi hành vi đã duyệt. Ba `toEqual` ở dòng 51, 168 và 239 thêm `version` (dòng 239 là 2). Tách `base_version` khỏi `secondPayload`, vì biến này còn dùng để so phản hồi.
- `m1/session-migration.test.ts:198` dựng người dùng bằng `insertTestUser` trên CSDL trước 0013. Drizzle luôn chèn đủ mọi cột trong schema, nên lệnh này sẽ lỗi vì chưa có cột `version`. Thay riêng chỗ này bằng SQL thô với `await hashPassword(...)`, bọc lỗi để không in giá trị băm. Không sửa `insertTestUser`.
- `packages/shared/test/rbac-schemas.test.ts:93,102,189,212` là ca mong ném lỗi: thêm `base_version: 1` để vẫn ném đúng lý do cũ.
- `packages/api-client/test/users.test.ts:113–221`: thêm `base_version` vào body mong đợi và **mọi** đầu vào PUT, kể cả đầu vào cố ý thiếu trạm, POST thì không. Đầu vào PUT ở `queries/users.test.tsx:73–83` và `apps/web/test/helpers/users-tab.tsx:167–177` cũng vậy. `packages/api-client/test/lists.test.ts:38–63,99–112`: thêm `version` cho hai khách hàng, một chi nhánh.
- Web Vitest: mọi `UserDto`, `RoleDto`, `CustomerDto`, `BranchDto` dựng tay thêm `version: 1` (`pnpm typecheck` chỉ ra đủ chỗ). `mockApi` trong `test/helpers/users-form.tsx` phải làm như máy chủ: PUT lệch `base_version` thì ném `ApiRequestError(409, 'STALE_VERSION', RAW_CANARY)`, đúng thì lưu và không lưu khóa `base_version`, chỉ tăng `version` khi có trường đổi thật. `INPUT` của `UserFormModal.race.test.tsx:57–71` thêm `base_version: base.version` cho nhánh sửa.
- `08-BM01.1`, `08-BM01.3`: bản "nơi khác đổi" thêm `version: 2`. `08-BM01.2` giữ nguyên phiên bản và vẫn phải lưu được.
- `mock/db/store.ts:14` tăng `MOCK_DB_VERSION` lên 5 vì dạng dữ liệu lưu đã đổi, sửa hai khẳng định `toBe(4)` ở `store.test.ts:34,64`. `selectors.ts:113` (`toCustomerDto`) thêm `version`. `mock/handlers/org.test.ts:23–33`: thêm `version` vào `CUSTOMER_DTO_KEYS`. `e2e/trang-mau.spec.ts:124–135` chèn khách hàng bằng `Record` nên `typecheck` không báo, phải tự thêm `version: 1`.
- Playwright: `users.fixture.ts` `putBodyOf` thêm `base_version: user.version`, còn `putBodyWithoutLock` (`users.spec.ts:1242`, dùng cho POST) phải **bỏ** khóa này. `audit.spec.ts:240` lặp 12 lần PUT, lấy phiên bản mới từ phản hồi trước. `sameUserExcept` (`users.fixture.ts:173`) so cả `version`: bản mong đợi mang `before.version + 1`. `expectRejectedUnchanged` giữ nguyên, phiên bản phải không đổi. `audit.spec.ts:601`, `auth.spec.ts:63` lấy từ DTO vừa tạo.

**Bảng tiêu chí đạt** Chạy từng ca đỏ theo `AGENTS.md` mục 6.

| Ca | Khẳng định bắt buộc | Tệp | Đối chứng phải đỏ |
|---|---|---|---|
| V-M1 | CSDL dừng ở 0013 có sẵn một dòng ở cả sáu bảng, chèn bằng SQL thô. Nâng cấp xong, cả sáu dòng có `version = 1`, các cột khác không đổi | `record-version-migration.test.ts` | Bỏ `DEFAULT 1` khỏi SQL → nâng cấp lỗi 23502 |
| V-M2 | Trên CSDL mới, cả sáu cột `NOT NULL`, mặc định 1. Ghi 0 bị 23514, `NULL` bị 23502 | như trên | Bỏ một `ADD CONSTRAINT` |
| V-S1 | Sáu schema sửa: thiếu khóa, `0`, `-1`, `1.5`, `'1'`, `2147483648` đều bị từ chối. `null` chỉ cấu hình nhận. Năm schema tạo từ chối `base_version`. Schema sửa chi nhánh, liên hệ vẫn từ chối khóa lạ | `packages/shared/test/record-version.test.ts` | Thêm `.optional()` → ca thiếu khóa đỏ |
| V-A1 | Mỗi loại: tạo → GET danh sách, chi tiết (nếu có) trả 1. PUT với 1 → 200, trả 2, GET trả 2. PUT khác với 1 → 409, `details.current_version` là 2, dữ liệu và số dòng nhật ký không đổi | `m1/`, `m2/record-version.e2e.test.ts` | Bỏ `assertBaseVersion` của đúng service → 200 |
| V-A2 | PUT không đổi gì: đúng phiên bản → 200, không tăng, 0 nhật ký. Lệch phiên bản → 409 | hai tệp trên | Đưa phép kiểm xuống sau nhánh không đổi → vế hai 200 |
| V-A3 | Chỉ đổi vai trò, chỉ đổi trạm, chỉ đổi chi nhánh của người ký, chỉ đổi quyền của vai trò: mỗi ca tăng đúng 1 | `m1/` | Bỏ `version` khỏi `.set()` |
| V-A4 | Quản trị viên giữ phiên bản cũ. Sau đó người kia `PUT /me` đổi điện thoại, hoặc `PUT /teams` thêm, hoặc gỡ người kia: PUT của quản trị viên nhận 409. Thành viên không bị thêm, gỡ thì giữ nguyên phiên bản. Chỉ đổi trưởng nhóm giữa hai người đang trong nhóm thì không ai tăng. `PUT /me` không đổi gì thì không tăng | `m1/` | Lần lượt bỏ phần tăng ở `updateMe`, lệnh gỡ, lệnh thêm → đúng ca đó đỏ |
| V-A5 | Đăng nhập đúng, đăng nhập sai, bị khóa tạm, tự đổi mật khẩu, được cấp lại mật khẩu: phiên bản không đổi, PUT với phiên bản cũ vẫn 200 | `m1/` | Tạm thêm phần tăng vào lệnh ghi của đăng nhập và của cấp lại |
| V-A6 | Gửi phiên bản lệch: thiếu quyền → 403. Id không có, người dùng ngoài phạm vi trạm, chi nhánh và liên hệ của khách hàng khác → 404, không lộ `current_version`. Vai trò `ADMIN` → 409, phiên bản đúng → 422 `ROLE_PROTECTED`. Người dùng kèm mã vai trò không có → 409. `ADMIN` với `all_stations: false`: lệch phiên bản → 409, đúng phiên bản → 422 `ADMIN_REQUIRES_ALL_STATIONS`. Người quản lý theo trạm gán `ADMIN`, đúng phiên bản → vẫn 403 | hai tệp trên | Đưa phép kiểm của người dùng lên trước `assertVisibleTarget` → ca ngoài phạm vi trả 409 |
| V-A7 | Hai PUT đồng thời cùng phiên bản, khác nội dung, cho cả sáu loại: đúng một 200, một 409, phiên bản cuối là 2, `details.current_version` là 2, dữ liệu là của người thắng. Mỗi PUT dùng **một phiên đăng nhập riêng**, vì chung phiên thì khóa dòng phiên (`M1/core/session.service.ts:154–173`) đã xếp hàng thay. Ca riêng cho lần lưu cấu hình đầu (`null`, `null`): một 200, một 409, phiên bản cuối là **1**, `current_version` là 1 | hai tệp trên, chạy ở cả PGlite và job `api-postgres` | Bỏ `assertBaseVersion` → hai 200 |
| V-A8 | Cấu hình: GET mặc định trả `version: null`. Gửi 1 khi chưa có dòng → 409, `current_version: null`. Gửi `null` → 200, trả 1. Gửi `null` lần nữa → 409, `current_version: 1` | `m2/` | Đổi `?? null` thành `?? 1` |
| V-A9 | Tạo rồi sửa cả sáu loại: 0 dòng nhật ký có `field = 'version'`. Gọi thẳng `auditDiff` với cả sáu `entity`, dữ liệu có `version`, ở ba nhánh tạo, sửa, xóa: 0 dòng `version`, các trường khác vẫn ra. `auditDiff('sla_commitment', …)` vẫn ra dòng `version` | hai tệp trên, `api-test/audit.test.ts` | Bỏ phần V7 ở **từng nhánh** → đúng ca nhánh đó đỏ. Thêm `version` vào `IGNORED_FIELDS` → vế hai đỏ |
| V-W1 | `buildUpdateInput` lấy `base_version` từ bản gốc. `updateUser` gửi khóa này trong JSON thật. Bản gốc trong ca có `version: 7`, kiểm đúng giá trị 7 ở cả hai tệp | `user-form.test.ts`, `api-client/test/users.test.ts` | Hai đối chứng riêng: thay `base.version` bằng 1 trong `buildUpdateInput` → ca biểu mẫu đỏ. Bỏ khóa khỏi body liệt kê ở `endpoints/users.ts:41–55` → ca client đỏ |
| V-W2 | Mở hộp, máy chủ giả đổi bản ghi, **không đụng cache**, bấm Lưu: đúng 1 PUT, hiện cảnh báo xung đột, giữ nháp, khóa Lưu, không hiện chuỗi lỗi gốc. Giữ GET mới bằng `createDeferred`: "Tải bản mới" còn khóa. GET về, bấm: nháp là bản mới, đổi một trường, Lưu gửi `base_version: 2` và thành công | `UserFormModal.race.test.tsx` | Bỏ nhánh `isStaleVersionError`. Riêng: bỏ `invalidateQueries` → nút mở sớm với bản cũ |
| V-W3 | Như V-W2 nhưng GET sau 409 lỗi 500: giữ nháp, có "Tải lại", bấm thì về luồng thường. GET trả 404: hộp đóng | như trên | Bỏ `invalidateQueries` |
| V-W4 | Tải nền mang về bản có phiên bản mới nhưng nội dung giống hệt (đổi rồi đổi lại): bấm Lưu → 0 PUT, cảnh báo xung đột | như trên | So lại theo nội dung như cũ → 1 PUT |
| V-W5 | PUT trả 409 `CONFLICT` không kèm `details.field`: hiện lỗi chung, không hiện cảnh báo xung đột | như trên | Bắt theo `status === 409` thay vì theo mã |
| V-E1 | API thật: A mở hộp sửa, B đổi điện thoại qua `apiCall`, A đổi tên và Lưu → cảnh báo, API vẫn giữ dữ liệu của B. A tải bản mới, đổi tên, Lưu → có cả hai thay đổi. Cấp lại mật khẩu giữa lúc A đang mở hộp không gây xung đột | `e2e/real/users.spec.ts` | Không cần, đã có ở V-W2 |

**Thứ tự làm và commit**

1. Tách `migration-db.ts`, sửa chỗ dựng người dùng ở `session-migration.test.ts`. Kiểm thử cũ vẫn xanh.
2. Cột, migration, V-M1, V-M2.
3. Schema, DTO, dữ liệu mẫu, `updateUser`, `buildUpdateInput`, V-S1, V-W1. Sau bước này nhiều kiểm thử API sẽ đỏ vì thiếu `base_version`.
4. `versionOf`, sửa kiểm thử cũ, service, V7, V-A1–V-A9.
5. Hộp Người dùng, V-W2–V-W5.
6. Playwright, V-E1.

**Bẫy**

- Bỏ sót body liệt kê ở `endpoints/users.ts` thì `typecheck` vẫn xanh nhưng mọi lần lưu người dùng đều 400.
- Lấy `base_version` từ cache lúc bấm Lưu làm mất tác dụng kiểm phiên bản.
- Trả 409 trước 404 thì người ngoài phạm vi biết bản ghi có tồn tại.
- Đặt phần tăng vào lệnh đăng nhập thì người đang được sửa chỉ cần đăng nhập là quản trị viên mất công nhập.
- Kiểm thử không in thân PUT, email, điện thoại, giá trị băm. Dùng `expectSafe`, `apiCall`, `safely`, `expectEventually` có sẵn.

**Kiểm tra xong** Chạy riêng từng tệp mới, rồi lệnh B và `pnpm check:test-safety`. Máy Windows có thể quá giờ với e2e của API, khi đó lấy kết quả CI. Job `api-postgres` phải xanh. Không cần ảnh vì không đổi bố cục.

**Rủi ro và hoàn tác, ghi vào PR**

- Tab web mở từ trước khi nâng cấp sẽ nhận 400 khi lưu người dùng, tải lại trang là hết.
- `PUT /me` không kiểm phiên bản: người dùng tự sửa hồ sơ vẫn ghi đè được phần quản trị viên vừa sửa.
- `PUT /stations`, `PUT /teams` chưa kiểm phiên bản, trạm theo dõi ở #134.
- Hoàn tác bằng cách quay lại mã cũ, giữ nguyên cột. Mã cũ chạy được vì cột có mặc định. Trong lúc chạy mã cũ, phiên bản không tăng.

### Task 8B – AD-01 thẻ Vai trò

**Phức tạp.** FR-M1-12, D36, D45, Q5. Issue #146. Sau 8V. Một PR. Thêm phần ghi và tùy chọn cột vào thẻ Vai trò đã có. Quyền `role.manage`.

**Đọc trước** Mục "Giao diện mã", "Bẫy" và mã đã gộp của 8A, `khung-crud.md` mục 3 và 4, `packages/shared/src/schemas/roles.ts`, `packages/shared/src/permissions.ts`, `M1/roles.service.ts:88–265`. Đã đối chiếu tại `0fa22d1`.

**Mẫu của 8A phải làm theo** `RolesTab.tsx:16–23` đã có `useDeniedQuery` và `toSourceState`, giữ nguyên. `openSeq`, chặn callback cũ, chờ tải lại, nhánh `isStaleVersionError`: `UsersTab.tsx:271–293,453–516,626–675` (số dòng trước 8V). **Không** chép đoạn so với cache trước khi gửi (`UsersTab.tsx:466–474`), dùng giao thức chung. `hasConflict`, "Tải bản mới": `UserFormModal.tsx:72–132,187–194`. Hook ghi: `queries/users.ts:77–198`. `AD01_COLUMNS`, `buildAd01Filters`, `missingPermissionText`: `user-helpers.ts`.

**Tệp được sửa**

| Tệp | Việc |
|---|---|
| `client/endpoints/roles.ts`, `client/index.ts`, `packages/api-client/test/roles.test.ts` | Thêm `createRole`, `updateRole`. Tệp kiểm thử mới |
| `queries/roles.ts`, `queries/roles.test.tsx` | Thêm hook ghi. Tệp kiểm thử mới |
| `pages/users/useLatestRecord.ts`, `pages/users/useLatestRecord.test.tsx` | Mới, theo giao thức mở sửa và lưu ở Quy ước chung |
| `pages/users/RolesTab.tsx`, `pages/users/{RoleFormModal.tsx,role-form.ts}` | Sửa thẻ, thêm hộp sửa và logic thuần |
| `pages/users/{RolesTab.test.tsx,RoleFormModal.test.tsx,role-form.test.ts}` | Mới |
| `i18n/{vi,en}/users.json` | Chỉ thêm khóa trong `roles` |
| `e2e/real/roles.spec.ts` | Mới. Dùng lại `users.fixture.ts` |

Không sửa thẻ Người dùng và kiểm thử của 8A, trừ đúng một khẳng định số nút bằng 0 ở `08-1.3` (`UsersPage.test.tsx:140–153`): đổi thành có nút Sửa. Giữ nguyên phần kiểm nội dung và ngôn ngữ.

**Hợp đồng máy chủ dễ làm sai**

- `POST /roles` gửi `code,name_vi,name_en,permissions`. `PUT /roles/:id` không nhận `code`, thay toàn bộ `permissions`. Mã theo `ROLE_CODE_RE`, chỉ chữ hoa, số và gạch dưới.
- Sửa `ADMIN` với đúng phiên bản luôn trả 422 `ROLE_PROTECTED`. `CUSTOMER_SIGNER` sửa được tên, `permissions` phải là `[]`.
- Người gọi không phải ADMIN: thêm quyền mình thiếu hoặc sửa vai trò mình đang giữ trả 403 `FORBIDDEN`. Quyền vai trò **đã có** mà người gọi thiếu thì được giữ, nên PUT phải gửi lại quyền đó.
- Trùng mã trả 409 `CONFLICT` với `details.field = 'code'`. Không có `GET /roles/:id`, bản gốc lấy từ dòng trong `GET /roles`.
- PUT bắt buộc có `base_version`, lệch trả 409 `STALE_VERSION` (Task 8V). Vai trò `ADMIN` gửi lệch phiên bản nhận 409 trước 422.

**Giao diện mã đã chốt**

```ts
createRole(http: Http, input: CreateRoleInput): Promise<RoleDto>
updateRole(http: Http, id: number, input: UpdateRoleInput): Promise<RoleDto>

ROLE_LOCK_ID = 'roles'
ROLE_CANCEL_KEYS = [['roles']]
ROLE_INVALIDATION_KEYS = [['roles'], ['org','listUsers'], ['org','getUser'], ['org','listCandidates'], ['teams'], ['audit']]
useRoleMutations(): {
  deps; scopeGenAtRender; syncState; retrySessionRefresh; acknowledgeReload;
  create(p: { input: CreateRoleInput; expectedScope: number }): Promise<ScopedWriteResult<RoleDto>>;   // 'never'
  update(p: { id: number; code: string; input: UpdateRoleInput; expectedScope: number }): Promise<ScopedWriteResult<RoleDto>>;  // đọc lại phiên khi me.roles có code
}

// role-form.ts
interface RoleDraft { code: string; name_vi: string; name_en: string; permissions: Permission[] }
isPermissionLocked(permission, base: RoleDto | null, callerPermissions: readonly string[]): boolean
  // true khi người gọi thiếu quyền này VÀ bản gốc không có
buildRoleCreateInput(draft): CreateRoleInput
buildRoleUpdateInput(draft, base: RoleDto): UpdateRoleInput    // CUSTOMER_SIGNER luôn permissions []; base_version = base.version
validateRoleDraft(draft, mode): Partial<Record<'code' | 'name_vi' | 'name_en', string>>
```

`permissions` gửi theo thứ tự của `PERMISSIONS`. `me.roles` đọc từ phiên sống lúc phát lệnh.

**Giao diện đã chốt**

- `RolesTab` thêm `useListPreferences({ screenCode: 'AD-01', tableKey: 'roles', allowedColumns: AD01_COLUMNS, allowedFilters: buildAd01Filters(roles, true), sourcesReady: rolesQuery.isSuccess })`. Truyền đủ `allowedFilters` như thẻ Người dùng, vì lưu từ thẻ này lọc lại `filters_json` đang có. Truyền `{}` là xóa bộ lọc của thẻ kia.
- Quyền chọn bằng `CheckboxPicker` của 8A, nhãn `users:permissions.*`, xếp theo `PERMISSIONS`. Khóa mục bằng `lockedReason` theo `isPermissionLocked`. Vai trò không có quyền nào vẫn lưu được.
- Dòng `ADMIN` khóa thao tác Sửa và có chú thích "Vai trò được bảo vệ". `CUSTOMER_SIGNER` mở hộp sửa, phần quyền khóa kèm chú thích. Mã chỉ nhập khi tạo, sai mẫu thì báo tại ô, không tự đổi sang chữ hoa. Chưa có API xóa vai trò nên không có nút xóa.
- Người gọi sửa vai trò mình đang giữ mà không phải ADMIN: không đoán trước ở giao diện, hiện lỗi 403 ở thông báo chung.

**Bảng trạng thái bất đồng bộ** Áp dụng các dòng chung và cách làm của 08-S3a, S5a. **Không** áp dụng 08-S1a: mở hộp và kiểm trước khi gửi theo giao thức có `base_version`.

| ID | Tình huống | Hành động bắt buộc |
|---|---|---|
| 08-S1b | Mở sửa khi danh sách đang tải nền. GET nền về, hoặc lỗi 5xx, khi hộp đang mở | Bước Mở và Đang sửa của giao thức. Hộp và nháp giữ nguyên |
| 08-S4b | Sửa vai trò mình đang giữ | Chờ `refreshSession()` rồi mới làm mới. `/me` lỗi thì chỉ thử lại đọc phiên. Quyền đổi làm tăng thế hệ thì dừng, không báo "đã lưu" trên phiên mới |
| 08-S5b | Ghi vai trò rồi chuyển sang thẻ Người dùng, quay lại | Khóa `roles` không chặn ghi ở thẻ Người dùng. Quay lại thì tải mới và thoát pha chờ |
| 08-BM1b | Người khác đã sửa cùng vai trò | Các dòng 409, "Trong lúc xung đột", "Tải bản mới" của giao thức. Nguồn là `useListRoles`, `pick` theo id. Không tự ghép bộ quyền |
| 08-S3b | Bấm lặp, rời thẻ khi đang ghi, callback của lần mở trước | Một lệnh. Hộp không đóng được khi đang ghi. Rời thẻ vẫn làm mới đủ khóa. So `mountedRef`, thế hệ, `openSeq`, id trước khi gửi và sau mỗi lần chờ |
| 08-S6b | `GET /roles` trả 403 hoặc 404 sau khi đã có dữ liệu | Xóa đúng khóa, đóng hộp sửa, hết bảng và nhãn cũ, có Thử lại. Khóa nút Tạo đến khi đọc lại được |

**Bảng tiêu chí đạt** Cách viết, đối chứng và bảng bằng chứng như 8A.

| ID | Ca và khẳng định | Tệp | Bỏ điều kiện → khẳng định phải đỏ |
|---|---|---|---|
| 08-F4 | `role-form.ts`: quyền người gọi thiếu nhưng bản gốc có thì không khóa và vẫn được gửi. Quyền thiếu cả hai thì khóa. `CUSTOMER_SIGNER` gửi `[]`. Mã sai mẫu, tên trống báo đúng ô. Đầu vào sửa có `base_version` của bản gốc, đầu vào tạo không có khóa này | `role-form.test.ts` | Bỏ vế bản gốc trong `isPermissionLocked` → quyền đang có bị khóa |
| 08-C2 | URL, body, CSRF. PUT không có `code`, giữ `permissions: []`, có `base_version`. POST không có `base_version` | `api-client/test/roles.test.ts` | Bỏ `permissions` khỏi body **sau** `parse` → body thiếu khóa |
| 08-18 | Tạo vai trò ở màn, thấy ngay trong ô vai trò của thẻ Người dùng, gán cho một người. Sửa: thêm một quyền **và** bỏ một quyền. GET vai trò còn đúng mã và hai tên, GET vai trò và `/me` của người **chỉ có** vai trò đó đúng tập quyền mới. Nhật ký `role` đúng id, trường `permissions`, giá trị trước và sau | `RoleFormModal.test.tsx`, e2e `expectExactIdSet` | Gộp quyền cũ vào tập gửi → quyền đã bỏ vẫn còn trong body |
| 08-19 | `ADMIN` khóa Sửa. `CUSTOMER_SIGNER` đổi tên được, body `permissions: []`. API: sửa `ADMIN` hoặc cấp quyền cho người ký trả 422 `ROLE_PROTECTED` | `RolesTab.test.tsx`, `RoleFormModal.test.tsx`, e2e `[Hồi quy]` cho API | Bỏ `disabled` theo mã → nút Sửa của `ADMIN` bấm được |
| 08-20b | Tạo trùng mã trên màn: 409 hiện tại ô mã, giữ nháp, đổi mã rồi lưu được | e2e | – |
| 08-E2 | 409 `CONFLICT` tại ô mã, 403, 404 (vai trò không còn lúc bấm Lưu), 422 `ROLE_PROTECTED`, 429 `RATE_LIMITED` với `details.reason = LOCK_TIMEOUT` ở thông báo chung. vi/en, giữ nháp, nút mở lại | `RoleFormModal.test.tsx` | Bỏ `code` khỏi `fields` → lỗi 409 rơi sang thông báo chung |
| 08-13b | Cache có cột `users.*`, lọc `locked: false` và `role`. Lưu cột ở thẻ Vai trò: PUT còn nguyên cả ba | `RolesTab.test.tsx`, e2e tải lại | Truyền `allowedFilters: {}` → `filters_json` rỗng |
| 08-W2 | Như 08-W1 cho hai lệnh. Vai trò mình giữ gọi `/me` đúng một lần, vai trò khác 0 lần. Tự gieo khóa `['roles','listRoles',userId]` trong ca, vì `seedK7Cache` chưa có. Lõi giả đổi thế hệ trước khi trả kết quả → `stale` | `queries/roles.test.tsx` | Đổi thành `'never'` → 0 lần. Bỏ so thế hệ sau lõi → trả `succeeded` |
| 08-2b, 08-4b | `[Hồi quy]` Phiên APP: hai lệnh ghi vai trò 403 `WEB_SESSION_REQUIRED`. Người có `role.manage` không phải ADMIN: tạo hoặc thêm quyền mình thiếu, sửa vai trò mình giữ đều 403. ADMIN đọc lại không đổi | e2e `apiCall` | – |
| 08-21b | 08-S1b, S4b, S5b, mỗi dòng một ca bằng `createDeferred`. S1b gồm hai ca: mở hộp ở phiên bản 1, sửa nháp, GET nền mang về phiên bản 2 thì nháp giữ nguyên và PUT gửi `base_version: 1`; GET nền lỗi 500 thì hộp, nháp còn nguyên và lưu được. S4b dựng bằng phiên giả `createFakeSession` có `ADMIN` và một vai trò phụ, sửa vai trò phụ (người thường bị 403, sửa `ADMIN` bị 422) | `RolesTab.test.tsx`, `RoleFormModal.test.tsx` | S1b: lấy `base_version` từ cache lúc Lưu → body là 2; đặt hộp trong `ListStates` → hộp mất khi GET lỗi. S4b: giữ `/me`, kiểm chưa làm mới khóa nào, đổi chính sách thành `'never'` → làm mới chạy trước. S5b: dùng `lockId: 'users'` → thẻ Người dùng bị khóa |
| 08-R1 | `useLatestRecord`, dùng `QueryClient` thật, gieo cache có sẵn bản ghi rồi mới giữ GET, mỗi ca một trạng thái: `ready`, `missing`, đang GET → `loading`, GET lỗi → `failed`, mất mạng → `failed` rồi có mạng thì `ready`, GET bị hủy sau khi đã đánh dấu cũ → `failed`, truy vấn bị tắt → `failed` và `reload` 0 GET. `reload` gọi GET đúng một lần | `useLatestRecord.test.tsx` | Bỏ riêng nhánh `fetching` → ca đang GET ra `failed`. Thay riêng `useSettledQuery` bằng `getQueryData` → ca bị hủy ra `ready`. Bỏ riêng chặn `isEnabled` trong `reload` → 1 GET |
| 08-23b | 08-BM1b, S3b, S6b, mỗi hành vi một ca. BM1b: máy chủ giả đổi dữ liệu sau khi mở, cache không bị đụng, chạy cho đổi tên **và** đổi quyền: đúng 1 PUT, có câu xung đột, giữ nháp, khóa Lưu; giữ GET mới thì "Tải bản mới" còn khóa; GET về, tải bản mới, sửa một ô rồi lưu được với phiên bản mới. Thêm ca GET sau 409 lỗi 500 rồi Tải lại, và ca vai trò không còn trong danh sách. S3b: giữ callback gửi, đóng, mở lại **cùng vai trò**, rồi gọi callback cũ. S6b chạy cho 403 và 404, kiểm riêng cache đã xóa, hộp đã đóng, thử lại được | `RolesTab.test.tsx`, `RoleFormModal.test.tsx`, e2e hai phiên cho BM1b | BM1b: bỏ nhánh `isStaleVersionError` → không có câu xung đột. Bỏ `invalidateQueries` → "Tải bản mới" mở ngay với bản cũ. S3b: bỏ so `openSeq` → 1 PUT. S6b: bỏ đóng hộp khi bị từ chối → hộp còn mở |
| 08-22b | `[Bố cục]` Thẻ Vai trò, hộp sửa có đủ 16 quyền. Bốn khổ và vùng bấm như 08-22a | e2e | – |

**Các bước** (1) Client, `role-form.ts`: C2, F4. (2) `useLatestRecord.ts` và hook ghi: R1, W2. (3) `RolesTab`: 08-13b, 08-19, S5b, S6b. (4) `RoleFormModal`: 08-18, E2, S1b, S3b, S4b, BM1b. (5) E2E, chia ca theo dữ liệu cần dựng: hành trình vai trò, vai trò bảo vệ và hồi quy API, tùy chọn hai bảng, bố cục. (6) Đối chứng đỏ, `pnpm check:test-safety`, lệnh B, ảnh, PR.

**Bẫy e2e** Dùng cơ chế chống lộ dữ liệu có sẵn, không viết lại: `PLAYWRIGHT_NO_COPY_PROMPT` trong `playwright.real.config.ts`, `sessionFetch`, `apiCall` của `fixture.ts`, `safely`, `expectEventually`, `readChecked`, `blankPages`, `closeSafely` của `users.fixture.ts`.

**Kiểm tra xong** Như 8A, thay bằng `roles.spec.ts`, `test/roles.test.ts`. Chạy lại cả `users.spec.ts`. **Ảnh** Danh sách vai trò, hộp tạo, hộp sửa `CUSTOMER_SIGNER` ở hai khổ, đủ vi/en.

### Task 9 – AD-03 danh mục và AD-04 cấu hình hệ thống

**Vừa.** FR-M1-06, FR-M1-10, D46, Q5. Sau 6. Một PR trọn luồng `/danh-muc` với `catalog.manage` và `/cau-hinh` với `settings.manage`. Hai route kiểm quyền độc lập.

**Đọc trước**

- K3–K10, bảng route AD-03 và AD-04, ngoại lệ đọc danh mục ở Q4, Q5 và Task 6 về tùy chọn danh sách. Đọc Quy ước tệp cho Task 6–14 (cả trạng thái chung và helper), Điểm cần soát và lệnh B.
- `docs/dac-ta-he-thong-vpm.md` mục 3.3, 4.2 (D14, D46), 5.1 (FR-M1-05–08, FR-M1-10), 7 (Dòng máy, Loại máy), 8 (AD-03, AD-04), 9.2 (Quản trị, nhật ký), 16.1 việc 35.
- Đối chiếu tại `dbf0bbd`. Xem M1 dưới đây, `packages/shared/src/catalog.ts:1–18`, `packages/shared/src/schemas/catalog.ts:6–65`, `packages/shared/src/settings.ts:3–64`, `client/endpoints/org.ts:47–60`, `queries/org.ts:44–56`, `routes/management/audit.tsx:5–19`, `pages/audit/AuditLogPage.tsx:146–180,319–329`, `i18n/api-error.ts:108–162`.

**Tệp được sửa** Bộ `settings` theo quy ước. Cả hai màn dùng chung endpoint, hook, tệp dịch và kiểm thử của bộ này. Xuất hai phần tử từ `routes/management/settings.tsx`. Trong `client/index.ts` chỉ thêm export của mình. Dùng lại `listCatalog` và `useListCatalog(group, query, enabled)`. Không sửa bộ `org`, bộ `equipment` của Task 12, router, menu, tệp dịch chung, fixture chung, shared hay máy chủ.

**Tiền kiểm khả thi**

- `M1/catalog.controller.ts:15–35`, `M1/core/catalog.service.ts:110–175,204–241,243–270,316–324`. Phiên đã đăng nhập và qua bước buộc đổi mật khẩu được GET. PUT cần `catalog.manage`, không có chặn APP. GET và PUT trả `CatalogItemDto[]` theo `sort` rồi `id`. PUT thêm hoặc sửa theo mã, trả cả nhóm gồm mã ngừng.
- `M1/settings.controller.ts:15–35`, `M1/core/web-session.guard.ts:15–29`, `M1/settings-write.service.ts:17–24`, `M1/core/settings.service.ts:45–84,87–105,121–188`. GET và PUT cần `settings.manage`, riêng PUT cần WEB. Cả hai trả `SystemSettingsResponse`. Máy chủ ghi nhật ký theo khóa. Việc thu hồi phiên khi đổi hạn nhàn rỗi đã có kiểm thử tại `apps/api/test/m1/app-session-admin-boundary.e2e.test.ts:319–464`.
- Dùng `loginWithPermissions` và `apiCall` trong `e2e/real/fixture.ts:50–55,564–605,797–890` để tách quyền và loại phiên. Gọi thẳng cho đầu vào màn chặn. Dùng Vitest client cho URL, query, body. Dùng Vitest trên màn cho bản dịch lỗi vi/en, 429 và thứ tự phản hồi.

**Bảng tiêu chí đạt** Viết trước. E2E dùng API thật. Kiểm riêng từng nhóm, khóa hoặc biên nêu trong ca.

| ID | Ca bắt buộc | Khẳng định bắt buộc | Tầng kiểm/helper | Đối chứng phải đỏ |
|---|---|---|---|---|
| 09-1 | Chỉ từng quyền, cả hai, thiếu cả hai | Đúng tập menu và route. Không tải trước cấu hình khi thiếu quyền. Thiếu `settings.manage` gọi GET/PUT cấu hình trả 403 `FORBIDDEN`. Thiếu `catalog.manage` vẫn GET danh mục được 200, PUT trả 403 `FORBIDDEN`. Đọc lại không đổi. | Vitest route, e2e đếm GET, `apiCall` [Hồi quy] | Ghép chung hai quyền hoặc mở AD-03 vì GET được 200. |
| 09-2 | [Hồi quy] APP đủ hai quyền | GET hai nguồn được 200. PUT đổi nhãn danh mục được 200 và đọc lại đúng. PUT cấu hình trả 403 `WEB_SESSION_REQUIRED`, WEB đọc lại vẫn giá trị cũ. | `apiCall`, `expectSafe` | Chặn nhầm ghi danh mục hoặc cho APP đổi cấu hình. |
| 09-3 | Thêm model có dòng đang dùng, sửa hai nhãn và thứ tự về 0 | PUT đúng nhóm, mã và `parent_code`. GET và màn sau tải lại đúng dòng, nhãn vi/en và thứ tự. Tập id bằng tập cũ cộng đúng id mới, theo `sort` rồi `id`. | Vitest body, e2e `expectExactIdSet` có thứ tự, `expectSafe` | Bỏ dòng máy, nhầm nhãn hoặc gửi lại thứ tự cũ. |
| 09-4 | Gỡ dòng, ngừng dùng một model khi còn mã khác | PUT có `parent_code: null`, `active: false`. GET mặc định loại đúng id đó. GET gồm mã ngừng và màn sau tải lại đủ id, đúng trạng thái, các mã khác nguyên giá trị. | Vitest query và body, e2e `expectExactIdSet`, `expectSafe` | Bỏ `include_inactive=true` hoặc gửi lại dòng cũ. |
| 09-5 | Nhóm đóng `GENDER` và nhóm mở `OS` | Chỉ nhóm mở cho thêm. Nhóm đóng vẫn sửa được nhãn mã sẵn có. Ép thêm mã mới trả 422 `CATALOG_NOT_EXTENSIBLE`, đọc lại không thêm. | E2E, `apiCall` [Hồi quy], Vitest lỗi | Khóa cả sửa ở nhóm đóng hoặc cho thêm ở mọi nhóm. |
| 09-6 | Gán dòng không có hoặc đã ngừng | Không cho chọn dòng ngừng để gán mới. Mỗi PUT ép gán trả 422 `CATALOG_PARENT_INVALID`. Giữ cha cũ khi đọc lại, dịch lỗi ở `parent_code`. | `apiCall` [Hồi quy], Vitest ô chọn và lỗi | Dùng cả dòng ngừng làm lựa chọn mới hoặc gắn lỗi vào `code`. |
| 09-7 | Mã khác hoa thường với mã đã có, hai mã trùng trong một lần gửi | Mỗi PUT trả 409 `CONFLICT`. Không ghi một phần. Màn báo lỗi mã, giữ bản nháp. | `apiCall` [Hồi quy], Vitest lỗi | Báo thành công hoặc xóa mã đang nhập. |
| 09-8 | Biên `UpsertCatalogInput` | Client chuyển đủ 500 dòng hợp lệ. Gọi thẳng 501 dòng, mã dài 41, nhãn dài 201 hoặc `sort` âm trả 400 `VALIDATION_FAILED`. Không đổi tập mã. | Vitest client, `apiCall` [Hồi quy], `expectExactIdSet` | Cắt mất dòng 500 hoặc API nhận dòng 501. |
| 09-9 | Lưu cột AD-03 rồi mở lại | Khôi phục đúng cột. Theo Task 6, `allowedFilters` là `{}`. PUT tùy chọn không lưu nhóm hay mã đang sửa. | E2E `expectSafe` | Ghi nhóm đang chọn vào `filters_json`. |
| 09-10 | Mở AD-04 với giá trị khác mặc định | Đủ đúng tám khóa. So từng `value` với GET, `default` với `SYSTEM_SETTINGS` và đơn vị với tên khóa. Múi giờ chỉ đọc. Không PUT khi mở. | E2E `expectExactIdSet`, `expectSafe` | Dùng mặc định thay hiện tại hoặc thiếu một khóa xác thực. |
| 09-11 | Đổi riêng ngưỡng bấm dồn, rồi riêng `auth.lockout_minutes` | Mỗi PUT đúng một khóa phẳng, đúng số. GET và màn sau tải lại đúng giá trị mới. Bảy khóa khác và mọi mặc định giữ nguyên. Nhật ký `system_setting` đúng khóa, trường `value` và giá trị mới. | Vitest body, e2e `apiCall`, `expectSafe` | Lồng `auth` hoặc gửi lại cả tám khóa. |
| 09-12 | Bảy khóa số tại min, max, min − 1, max + 1 và min + 0,5 | Mỗi biên hợp lệ cho lưu đúng số. Mỗi giá trị sai chặn gửi và báo tại đúng ô. Ép PUT sai hoặc timezone khác `+07:00` trả 400 `VALIDATION_FAILED`, GET không đổi. | Vitest theo bảng biên, `apiCall` [Hồi quy] | Dùng một giới hạn chung, làm tròn số lẻ hoặc tách sai đường dẫn `auth.*`. |
| 09-13 | Hai màn gặp 429 khi lưu | Hiện bản dịch lỗi chờ khóa, giữ ô nhập và mở lại nút. Không tự gửi lại. | Vitest mô phỏng `RATE_LIMITED` với `details.reason = LOCK_TIMEOUT` | Xóa bản nháp hoặc chỉ dịch lỗi giới hạn tần suất. |
| 09-14 | Đổi nhóm, tải nền, ghi và rời màn theo 09-S1–09-S4. Rút quyền cùng id khi PUT đang chờ | Một PUT đúng đích. GET nền không đè bản nháp. Đổi phạm vi thì kết quả cũ không ghi cache hay báo lỗi. Cùng phạm vi thì kiểm đủ tiền tố khi quay lại. | Vitest `createDeferred` | Áp GET muộn hoặc chỉ làm mới danh mục đang mở. |
| 09-15 | [Bố cục] Sửa model, cấu hình và lỗi tại ô cuối | Kiểm cả bốn khổ theo quy ước. Không che ô cuối, lỗi và nút lưu. Đo cả nút gỡ dòng trên hai khổ điện thoại. | E2E helper bố cục chung | Nút gỡ dòng dưới 48×48px trên điện thoại. |

**Bảng trạng thái bất đồng bộ** Áp dụng cả các dòng chung.

| ID | Thao tác và điều kiện bắt đầu | Tình huống | Hành động bắt buộc |
|---|---|---|---|
| 09-S1 | GET nhóm A hoặc danh sách dòng máy | Đổi sang B, A về sau B hoặc nguồn dòng máy lỗi | Chỉ hiện dữ liệu đúng nhóm. Không dùng dòng của lần chọn trước, không tự xóa cha đang có khi thiếu nguồn. |
| 09-S2 | Sửa mã hoặc cấu hình từ GET đúng khóa | Chưa có dữ liệu gốc, tải nền khi đã sửa hoặc hai lần gọi lưu liên tiếp | Chưa có dòng hoặc giá trị gốc thì 0 PUT. Giữ bản nháp khi GET về. Chỉ gửi một PUT cho thao tác đang lưu. Giữ nhóm và mã lúc gửi. |
| 09-S3 | PUT danh mục thành công, còn cùng phạm vi | Đã chuyển nhóm hoặc rời màn | Làm mới `['org', 'listCatalog']` cho mọi nhóm và cả hai biến thể mã ngừng, `equipment` và `audit` theo K7. Không lấy kết quả nhóm cũ điền sang nhóm mới. |
| 09-S4 | PUT cấu hình thành công, còn cùng phạm vi | Rời màn hoặc GET sau ghi lỗi | Làm mới `settings` và `audit`. Nếu GET lỗi, báo đã lưu và cho đọc lại. Kiểm cả cache chưa mở lại. |

**Hợp đồng và bẫy**

- Phân biệt GET tham chiếu và quyền mở AD-03 theo Q4. Dùng `GET /catalog/:group?include_inactive=true` cho quản trị. Chỉ cho thêm theo `CATALOG_GROUPS[group].extensible`. Không xóa mã.
- `PUT /catalog/:group` nhận `UpsertCatalogInput`. Mỗi dòng gửi `code,parent_code,label_vi,label_en,sort,active`. Trùng khớp mã cũ là sửa. Không gửi lại các dòng không sửa. Với `EQUIPMENT_TYPE`, chọn cha đang dùng của `EQUIPMENT_LINE` hoặc gỡ về `null` (D46). Máy chủ kiểm lại cha trên từng dòng gửi.
- **Model trỏ tới dòng máy đã ngừng (chủ dự án chốt 19/12/2026):** máy chủ trả 422 `CATALOG_PARENT_INVALID` kể cả khi chỉ sửa nhãn, nên giao diện buộc chọn lại dòng đang dùng hoặc gỡ về `null` trước khi lưu dòng đó. Ô chọn vẫn hiện nhãn và mã dòng đã ngừng kèm ghi chú "đã ngừng dùng" vi/en, không cho chọn lại, có nút gỡ về `null` (≥48×48px trên điện thoại). Không để ô trống giả khi `parent_code` không nằm trong danh sách lựa chọn (`M1/core/catalog.service.ts:171–177,205–216`). Không sửa máy chủ.
- Khóa đọc `['settings', 'getSettings', userId]`. `PUT /settings` nhận `SystemSettingsPatch` chỉ gồm khóa đổi. Giữ nguyên dấu chấm của bốn khóa `auth.*`. Không gửi cặp `value,default` hay thêm khóa thông báo chưa có.
- Lấy biên và mặc định từ `packages/shared/src/settings.ts:3–36` cho bấm dồn (giây), trễ offline (giờ), lưu thư (tháng) và bốn khóa xác thực. Khi ghi lần đầu, nhật ký có thể có giá trị cũ là `null` (`M1/core/settings.service.ts:128–150`).

**Kiểm tra xong** Chạy riêng `pnpm --filter @vpm/web e2e:real settings.spec.ts` cho cả hai màn, rồi B và `pnpm check:test-safety`. Ghi bằng chứng theo ID trong PR.

**Ảnh** Chọn dòng máy, mã đã ngừng, cấu hình hiện tại và lỗi giới hạn. Chụp hai khổ, đủ vi/en theo quy ước chung.

### Task 10 – CU-01 và CU-02 khách hàng, chi nhánh, liên hệ, cấu hình

**Phức tạp.** Issue #97. FR-M2-01–08, D9, D10, D25, D40, D54, Q3–Q5. Sau 6, 7K, 8A, 8V và 8B (dùng `useLatestRecord`). Viết lại 23/12/2026 theo mã thật. Hai PR nối tiếp. **10A**: CU-01, thông tin khách hàng, chi nhánh, `CustomerPicker`. **10B**, sau khi 10A gộp: liên hệ và cấu hình. Mỗi PR chỉ viết phần của mình, kể cả ở client, hook, logic thuần và tệp dịch.

**Đọc trước**

- K3–K10, bảng route CU-01 và CU-02, Q3–Q5, Quy ước tệp cho Task 6–14 (cả bảng trạng thái chung và helper), hợp đồng `useListView`, `useListPreferences` ở Task 6, lệnh B.
- [`khung-crud.md`](../../thiet-ke/giao-dien/khung-crud.md) mục 3.1–3.7, đoạn cuối 3.8, mục 4 và 6.
- Đặc tả các FR và D trên, dòng CU-01, CU-02 ở mục 8.

**Hiện trạng đã kiểm tại `0fa22d1`** `M2/` là `apps/api/src/modules/m2-customers/`.

| Đã có, dùng lại | Chỗ |
|---|---|
| `listCustomers`, `getCustomer`, `listBranches` | `client/endpoints/customers.ts` |
| `customersKeys`, `useListCustomers`, `useGetCustomer`, `useListBranches` | `queries/customers.ts:11–76`. `useListCustomers` và `useListBranches` **không tự kiểm quyền**, nơi gọi phải truyền `enabled` theo `customer.view` |
| Schema, DTO, `CUSTOMER_LEVELS`, `BRANCH_TYPES`, `CONTACT_GENDERS`, `BANK_NOTIFY_EVENTS` | `packages/shared/src/schemas/customers.ts` |
| Mẫu hook ghi có `lockId`, thử lại phiên, xác nhận tải lại | `queries/users.ts:77–198` |
| Mở sửa, bấm Lưu, "Tải bản mới" | Giao thức ở Quy ước chung và `RolesTab`, `RoleFormModal`, `useLatestRecord.ts` đã gộp của 8B, `isStaleVersionError` của 8V. Không chép cách so với cache của 8A |
| Mẫu `openSeq`, chặn callback cũ, chờ tải lại, nút thử lại GET | `pages/users/UsersTab.tsx:271–293,453–516,626–675` |
| `useListCatalog(group, query, enabled)` | `queries/org.ts:56`. Nhãn `BRANCH_TYPE`, `GENDER` |
| `useDeniedQuery`, `toSourceState`, `useSettledQuery`, `SourceError`, `CustomerField` | `pages/users/` |
| Kiểm thử máy chủ cho quyền cấu hình | `apps/api/test/m2/customer-config.e2e.test.ts:72–100` |
| `createCustomer`, `createContact`, `createBranchViaApi`, `listCustomersPage` | `e2e/real/audit.fixture.ts:190,209`, `e2e/real/users.fixture.ts:82,102` (nhập lại, không sửa) |

**Tệp được sửa**

| Tệp | 10A | 10B |
|---|---|---|
| `client/endpoints/customers.ts`, `client/index.ts`, `packages/api-client/test/customers.test.ts` | Bốn hàm khách hàng, chi nhánh | Năm hàm liên hệ, cấu hình |
| `queries/customers.ts`, `queries/customers.test.tsx` | `useCustomerMutations`, `useBranchMutations` | Khóa đọc, hook đọc, `useContactMutations`, `useCustomerConfigMutation` |
| `pages/customers/{CustomersPage,CustomerDetailPage,CustomerFormModal,BranchesPanel,BranchFormModal}.tsx`, `pages/customers/{customer-form,branch-form}.ts` | Mới | `CustomerDetailPage.tsx`: chỉ gắn hai khối mới |
| `pages/customers/customer-columns.ts` | Mới: `CU01_COLUMNS` và `CU02_COLUMNS` đủ cả hai bảng | Không đổi |
| `pages/customers/{ContactsPanel,ContactFormModal,ConfigPanel}.tsx`, `pages/customers/{contact-form,customer-config-form}.ts` | – | Mới |
| Kiểm thử cạnh từng tệp trên, mỗi tệp dưới khoảng 700 dòng | Mới | Mới |
| `components/CustomerPicker.tsx`, `components/CustomerPicker.test.tsx` | Mới | – |
| `pages/users/CustomerField.tsx` | Chỉ đổi phần ruột sang gọi `CustomerPicker`. Giữ nguyên `CustomerFieldProps`, nhãn, `data-testid`. Kiểm thử của 8A không sửa và phải xanh | – |
| `routes/management/customers.tsx` | Mới, cả hai route | – |
| `i18n/{vi,en}/customers.json` | Nhóm `list`, `detail`, `customer`, `branch`, `picker`, `errors`, `sync` (gồm câu xung đột, "Tải bản mới") | Thêm nhóm `contact`, `config` |
| `e2e/real/{customers.spec,customers.fixture}.ts` | Mới | Tệp ca riêng `customer-contacts.spec.ts`, dùng lại fixture |

Không sửa `components/admin/*`, `SessionProvider`, `queries/users.ts`, tệp khác của 8A, trang mẫu, router, menu, `errors.json`, `common.json`, `nav.json` (đã có `nav:customers`, `nav:customerDetail`), fixture chung, shared, máy chủ.

**Hợp đồng máy chủ dễ làm sai**

| API | Quyền | Ghi chú |
|---|---|---|
| `GET /customers`, `GET /customers/:id` | `customer.view` | `q` tìm trong tên và tên khác. Xếp theo id. Phân trang |
| `POST /customers`, `PUT /customers/:id` | `customer.manage` | `name, alias, register_address, email, level, active` |
| `GET /customers/:id/branches` | `customer.view` | Trả **mảng**, không phân trang, không tìm |
| `POST …/branches`, `PUT …/branches/:branchId` | `customer.manage` | `name, address, type, cit_company, latitude, longitude` |
| `GET /customers/:id/contacts` | `customer.view` | Phân trang. `q` tìm tên, từ ba chữ số trở lên tìm thêm ba số điện thoại |
| `POST …/contacts`, `PUT …/contacts/:contactId` | `contact.manage` | Bắt buộc tên, giới tính, di động |
| `GET /customers/:id/config`, `PUT /customers/:id/config` | **Cả hai** `customer.manage` | Thiếu quyền trả 403 |

- **Mọi PUT bắt buộc có `base_version`** (Task 8V), lệch trả 409 `STALE_VERSION`. Cấu hình chưa lưu có `version: null` và gửi `base_version: null`. POST không nhận khóa này. Sửa chi nhánh, liên hệ, cấu hình không tăng phiên bản của khách hàng.
- **PUT thay toàn bộ.** Bỏ `alias`, `email`, `level`, `address`, `type`, `cit_company`, tọa độ hoặc các ô tùy chọn của liên hệ thì schema điền `null` và **xóa giá trị cũ**. Luôn gửi đủ khóa. Riêng `active` của khách hàng bỏ thì giữ nguyên, nhưng vẫn gửi.
- Không có GET từng chi nhánh hay từng liên hệ. Bản gốc lấy từ dòng trong danh sách.
- Trùng tên khách hàng, chi nhánh, liên hệ **không** bị chặn. Không tự thêm luật trùng.
- `PUT …/config` thay cả `bank_notify_config` lẫn `d10_review_rules`. Chưa lưu thì `is_default: true`, danh sách nhận trống, bảy sự kiện tắt, quy tắc mặc định lấy từ máy chủ. Lưu lần đầu thì `is_default: false`, kể cả khi giá trị trùng mặc định. Tối đa 20 địa chỉ mỗi danh sách, 50 quy tắc.
- `type` của chi nhánh và `gender` của liên hệ còn được kiểm theo danh mục: 422 `CATALOG_CODE_UNKNOWN` hoặc `CATALOG_CODE_INACTIVE` với `details.field` là `type`, `gender`. Mã đã ngừng nhưng đang dùng được giữ (`M1/core/catalog.service.ts:76–107`).
- 429 chờ khóa là `RATE_LIMITED` với `details.reason = LOCK_TIMEOUT`.
- Không có API xóa. Ngừng khách hàng bằng `active: false`.

**Giao diện mã đã chốt**

```ts
// client/endpoints/customers.ts – mỗi hàm ghi parse bằng schema shared như endpoints/users.ts
createCustomer(http: Http, input: CreateCustomerInput): Promise<CustomerDto>
updateCustomer(http: Http, id: number, input: UpdateCustomerInput): Promise<CustomerDto>
createBranch(http: Http, customerId: number, input: CreateBranchInput): Promise<BranchDto>
updateBranch(http: Http, customerId: number, branchId: number, input: UpdateBranchInput): Promise<BranchDto>
listContacts(http: Http, customerId: number, query?: Partial<ListContactsQuery>, signal?: AbortSignal): Promise<Page<ContactDto>>
createContact(http: Http, customerId: number, input: CreateContactInput): Promise<ContactDto>
updateContact(http: Http, customerId: number, contactId: number, input: UpdateContactInput): Promise<ContactDto>
getCustomerConfig(http: Http, customerId: number, signal?: AbortSignal): Promise<CustomerConfigDto>
updateCustomerConfig(http: Http, customerId: number, input: UpdateCustomerConfigInput): Promise<CustomerConfigDto>

// queries/customers.ts – hook đọc mới dùng useScopedQuery
customersKeys.listContacts(userId, customerId, query)   // ['customers', 'listContacts', userId, customerId, query ?? null]
customersKeys.getConfig(userId, customerId)             // ['customers', 'getConfig', userId, customerId]
useListContacts(customerId: number | null, query?: Partial<ListContactsQuery>, enabled?: boolean): UseQueryResult<Page<ContactDto>, Error>  // customer.view
useGetCustomerConfig(customerId: number | null, enabled?: boolean): UseQueryResult<CustomerConfigDto, Error>  // customer.manage

// Khóa ghi. runScopedWrite trả 'busy' cho MỌI lệnh cùng lockId khi pha chưa về 'idle', kể cả lúc 'awaiting_reload'
// (queries/scoped-write.ts:277–280). Vì vậy mỗi nguồn đọc có khóa riêng.
CUSTOMER_LOCK_ID = 'customers'
branchesLockId(customerId: number): string        // `customer-branches:${customerId}`
contactsLockId(customerId: number): string        // `customer-contacts:${customerId}`
customerConfigLockId(customerId: number): string  // `customer-config:${customerId}`
CUSTOMER_CANCEL_KEYS = [['customers']]            // cả bốn hook
CUSTOMER_INVALIDATION_KEYS = [['customers'], ['equipment'], ['audit']]   // cả bốn hook

interface CustomerWriteBase {                     // như UserMutationsHandle
  deps: ScopedWriteDeps; scopeGenAtRender: number; syncState: ScopedSyncState;
  acknowledgeReload(expectedScope: number): void;
}   // Không có retrySessionRefresh: mọi lệnh refreshSession: 'never' nên không vào pha session_refresh_failed.
useCustomerMutations(): CustomerWriteBase & {     // customer.manage
  create(p: { input: CreateCustomerInput; expectedScope: number }): Promise<ScopedWriteResult<CustomerDto>>;
  update(p: { id: number; input: UpdateCustomerInput; expectedScope: number }): Promise<ScopedWriteResult<CustomerDto>>;
}
useBranchMutations(customerId: number): CustomerWriteBase & {      // customer.manage
  create(p: { input: CreateBranchInput; expectedScope: number }): Promise<ScopedWriteResult<BranchDto>>;
  update(p: { branchId: number; input: UpdateBranchInput; expectedScope: number }): Promise<ScopedWriteResult<BranchDto>>;
}
useContactMutations(customerId: number): CustomerWriteBase & {     // contact.manage
  create(p: { input: CreateContactInput; expectedScope: number }): Promise<ScopedWriteResult<ContactDto>>;
  update(p: { contactId: number; input: UpdateContactInput; expectedScope: number }): Promise<ScopedWriteResult<ContactDto>>;
}
useCustomerConfigMutation(customerId: number): CustomerWriteBase & {   // customer.manage
  update(p: { input: UpdateCustomerConfigInput; expectedScope: number }): Promise<ScopedWriteResult<CustomerConfigDto>>;
}

// Bốn tệp logic thuần: không React, không i18n. validate… trả khóa i18n, ô của MỌI lỗi schema.
// customer-form.ts
interface CustomerDraft { name: string; alias: string; register_address: string; email: string; level: CustomerLevel | null; active: boolean }
type CustomerFormField = keyof CustomerDraft;
emptyCustomerDraft(): CustomerDraft               // level null, active true
draftFromCustomer(c: CustomerDto): CustomerDraft
buildCustomerInput(d: CustomerDraft): CreateCustomerInput      // tạo, đủ sáu khóa
buildCustomerUpdate(d: CustomerDraft, base: CustomerDto): UpdateCustomerInput    // buildCustomerInput(d) thêm base_version: base.version
validateCustomerDraft(d: CustomerDraft): Partial<Record<CustomerFormField, string>>
// branch-form.ts – tọa độ giữ dạng chữ trong nháp
interface BranchDraft { name: string; address: string; type: BranchType | null; cit_company: string; latitude: string; longitude: string }
type BranchFormField = keyof BranchDraft;
parseCoordinate(text: string): { ok: true; value: number | null } | { ok: false }   // chỉ đổi chữ sang số: trống → null, '0' → 0. Biên kiểm ở validateBranchDraft
emptyBranchDraft(): BranchDraft; draftFromBranch(b: BranchDto): BranchDraft
buildBranchInput(d: BranchDraft): CreateBranchInput            // chỉ gọi khi validateBranchDraft rỗng
buildBranchUpdate(d: BranchDraft, base: BranchDto): UpdateBranchInput    // thêm base_version
validateBranchDraft(d: BranchDraft): Partial<Record<BranchFormField, string>>
// contact-form.ts
interface ContactDraft { name: string; gender: ContactGender | null; title: string; duty: string; office_phone: string; mobile_phone: string; home_phone: string; email: string }
type ContactFormField = keyof ContactDraft;
emptyContactDraft(): ContactDraft; draftFromContact(c: ContactDto): ContactDraft
buildContactInput(d: ContactDraft & { gender: ContactGender }): CreateContactInput
buildContactUpdate(d: ContactDraft & { gender: ContactGender }, base: ContactDto): UpdateContactInput    // thêm base_version
validateContactDraft(d: ContactDraft): Partial<Record<ContactFormField, string>>    // gender null → lỗi bắt buộc
// customer-config-form.ts – mỗi dòng có rowId cục bộ làm key React, không gửi đi
interface EmailRow { rowId: string; value: string }
interface RuleRow { rowId: string; match: 'prefix' | 'contains'; pattern: string }
interface ConfigDraft { to: EmailRow[]; cc: EmailRow[]; events: BankNotifyEvents; rules: RuleRow[] }
draftFromConfig(c: CustomerConfigDto): ConfigDraft
buildConfigInput(d: ConfigDraft, base: CustomerConfigDto): UpdateCustomerConfigInput    // base_version: base.version, kể cả null. Giữ nguyên thứ tự và số dòng, không tự bỏ dòng trống
isConfigDirty(d: ConfigDraft, base: CustomerConfigDto): boolean
validateConfigDraft(d: ConfigDraft): Record<string, string>   // khóa là đường dẫn ô ở bảng ánh xạ lỗi

// components/CustomerPicker.tsx
interface CustomerPickerProps {
  value: number | null; onChange: (value: number | null) => void; fallbackLabel?: string | null;
  clearable?: boolean; required?: boolean; disabled?: boolean;   // mặc định false
  sourcesEnabled?: boolean;                                      // mặc định true
  error?: string | null; label?: string;                         // label mặc định customers:picker.label
  labels?: Partial<CustomerPickerLabels>;                        // CustomerField truyền nhãn users:* cũ để kiểm thử 8A không đổi
}
interface CustomerPickerLabels {
  search: string; searchPlaceholder: string; searchApply: string; placeholder: string; current: string;
  loading: string; loadError: string; selectedLoadError: string; empty: string;
}
// pages/customers/customer-columns.ts – cột tên của cả ba bảng luôn hiện, không khai ở đây
CU01_COLUMNS = ['alias', 'register_address', 'email', 'level', 'active', 'updated_at']
CU02_COLUMNS = ['branches.address', 'branches.type', 'branches.cit_company', 'branches.coordinates', 'branches.updated_at',
  'contacts.gender', 'contacts.title', 'contacts.duty', 'contacts.mobile_phone', 'contacts.office_phone',
  'contacts.home_phone', 'contacts.email', 'contacts.updated_at']
```

**Giao diện đã chốt**

- **CU-01** Cột tên luôn hiện. `useListPreferences({ screenCode: 'CU-01', allowedColumns: CU01_COLUMNS, allowedFilters: { active: 'boolean' } })`. Lọc `active` ba trạng thái. `q` áp khi bấm Tìm hoặc Enter. Đổi lọc về trang 1. Trang vượt tổng thì lùi về trang cuối.
- **Quay lại** `useListView<Partial<ListCustomersQuery>>('CU-01')` giữ trang và lọc khi mở chi tiết rồi bấm Back. Có `restored` thì dùng nó, không thì dùng bộ lọc đã lưu, áp đúng một lần. URL trang không chứa `q`, trang hay lọc.
- **Tùy chọn cột CU-02** Hai bảng cùng `screenCode: 'CU-02'`, cùng `allowedColumns: CU02_COLUMNS`, `allowedFilters: {}`, `tableKey` là `'branches'` hoặc `'contacts'`. 10A khai đủ cột của cả hai bảng, vì lần lưu bỏ mọi cột không khai (`queries/preferences.ts:171–203`).
- **CU-02** `/khach-hang/:id`, id nguyên dương 32-bit. Id sai mẫu đã bị `isValidRouteId` chặn ở router, 0 GET. Các khối con có `key` là id khách hàng. Các khối: thông tin, chi nhánh, liên hệ, cấu hình. **GET chi tiết lỗi 5xx khi đã có dữ liệu** thì giữ nguyên cây, khối con và nháp, chỉ hiện dải lỗi có Thử lại. Chỉ thay cả trang bằng `ErrorState` khi chưa có dữ liệu lần nào. `ConfigPanel` **chỉ dựng** khi có `customer.manage`, thiếu quyền thì không có thẻ, không có câu báo và 0 GET.
- **Quyền nút** Thêm, sửa khách hàng và chi nhánh cần `customer.manage`. Thêm, sửa liên hệ cần `contact.manage`. Hai quyền xét độc lập. Thiếu thì không dựng nút.
- **Ô nhập** Mức là `Select` có "Chưa xếp mức". Loại chi nhánh có "Không chọn", gửi `null`. Lựa chọn loại và giới tính lấy từ `useListCatalog` có `include_inactive: true`, chỉ nhận mã thuộc `BRANCH_TYPES`, `CONTACT_GENDERS`, bỏ mã đã ngừng trừ mã đang dùng (kèm ghi chú "đã ngừng dùng"). Danh mục lỗi thì khóa đúng ô đó, giữ giá trị, có Thử lại, vẫn lưu được ô khác. Tọa độ là ô chữ, chấp nhận 0 và số âm, sai biên báo tại ô. Không tự kiểm định dạng số điện thoại ngoài schema.
- **Cấu hình** Hai danh sách địa chỉ thêm, xóa từng dòng. Bảy sự kiện là bảy ô bật tắt theo thứ tự `BANK_NOTIFY_EVENTS`. Quy tắc gồm kiểu và mẫu, thêm, xóa từng dòng, giữ thứ tự. `is_default` hiện nhãn "Đang dùng mặc định, chưa lưu" và **cho lưu** dù chưa đổi ô nào. Có câu "Màn này chỉ lưu cấu hình, không gửi thư".
- **`CustomerPicker`** Chuyển nguyên logic tìm, phân trang, giữ khách hàng ngoài trang của `CustomerField.tsx:29–167` sang.
  - **Bật** `active = can('customer.view') && sourcesEnabled && !disabled`. Không `active` thì 0 GET và **mọi** đường đều chặn trong hàm xử lý: tìm, phân trang, chọn, xóa, thử lại.
  - **Nhãn của giá trị đang chọn**, lấy cái đầu tiên có: dòng trong trang, `fallbackLabel`, `useGetCustomer`, `labels.current`. Thiếu quyền hoặc nguồn bị từ chối thì bỏ qua hai nguồn từ cache, chỉ dùng `fallbackLabel` rồi `labels.current`. Không hiện id. Có `fallbackLabel` thì không gọi `useGetCustomer`.
  - **Xóa** trả `null` khi `clearable && !required`. Enter trong ô tìm gọi `preventDefault()`.
  - Thiếu quyền hiện `common:missingPermission`. Giữ hai `data-testid` `source-error-customers`, `source-error-customer`.
  - `CustomerField` là lớp bọc: `disabled = disabled || !canView`, `required`, `clearable = false`, truyền `sourcesEnabled`, `labels` cũ, chỉ chuyển tiếp `onChange` khi id khác `null`. Không truyền `fallbackLabel`. Thiếu `canView` thì không dựng ô tìm, như hiện nay.
- **Dữ liệu cá nhân** Tên, số điện thoại, email liên hệ không vào URL **trang**, lịch sử, `next`, `filters_json`, storage, log hay câu lỗi. URL của lệnh GET API vẫn có `q` theo hợp đồng. Câu lỗi không hiện `message` hay id từ `details`.
- **Nơi sửa khách hàng** CU-01 chỉ có Tạo và mở chi tiết. Sửa thông tin và ngừng dùng làm ở CU-02. Tạo xong ở lại CU-01, thông báo đã lưu có nút mở khách hàng vừa tạo.
- **Khối cấu hình không phải hộp thoại**, ô nhập nằm thẳng trong trang. Rời trang khi đang sửa dở thì bỏ nháp, không hỏi lại, giống AD-04. Có nút "Bỏ thay đổi" đưa nháp về bản gốc.

**Khóa ghi và mở khóa theo từng khối** Khối này chờ tải lại không được khóa khối khác.

| Khối | `lockId` | Nguồn để gọi `acknowledgeReload` | Khóa nút của khối khi |
|---|---|---|---|
| CU-01, nút Tạo | `CUSTOMER_LOCK_ID` | `listCustomers` của trang, lọc đang xem | Pha khác `idle`, hoặc danh sách chưa tải xong hay bị từ chối |
| CU-02, thông tin | `CUSTOMER_LOCK_ID` | `getCustomer` của `:id` đang xem | Pha khác `idle`, hoặc chi tiết chưa tải xong |
| Chi nhánh | `branchesLockId(id)` | `listBranches` của `:id` | Pha khác `idle`, hoặc danh sách chưa tải xong hay bị từ chối |
| Liên hệ | `contactsLockId(id)` | `listContacts` của `:id`, đúng trang và `q` đang xem | như trên |
| Cấu hình | `customerConfigLockId(id)` | `getConfig` của `:id` | như trên |

Điều kiện xác nhận giống `UsersTab.tsx:271–284`: `status === 'success'`, không đang tải, `isInvalidated === false`, `dataUpdatedAt > writeCompletedAt`. Kiểm cả lúc mount.

- **Thử lại** Khi còn `awaiting_reload` mà nguồn không đang tải (lỗi, tạm dừng, bị đánh dấu cũ, hoặc xong nhưng `dataUpdatedAt <= writeCompletedAt`) thì luôn hiện "đã lưu, chưa tải lại được" với nút Tải lại chỉ gọi GET. Nút này không theo khóa của nút ghi. Mẫu `UsersTab.tsx:626–675`.
- **`busy`** Bỏ cờ gửi cục bộ, giữ nháp, không báo đã lưu. Nút vẫn theo pha thật, không tự mở.
- **Đổi màn** CU-01 sang CU-02 (hoặc sang khách hàng khác) khi `CUSTOMER_LOCK_ID` đang chờ: màn mới xác nhận bằng nguồn của chính nó, vì mọi khóa `customers` đã bị đánh dấu cũ và được tải lại lúc dựng. Quay về A khi khối của A còn chờ thì xác nhận theo GET mới của A.

**Vòng đời nháp cấu hình** Thay cho `openSeq`, khối giữ `draftSeq`. Tăng khi dựng nháp mới, bỏ thay đổi, đổi `:id`, đổi thế hệ hoặc gỡ khối. Callback mang `draftSeq` lúc bấm Lưu và bị bỏ nếu khác. `CustomerConfigDto` không có id, nên xác nhận đúng khách hàng bằng khóa truy vấn và id đã chụp. "Sửa" gồm ô nhập, công tắc, thêm và xóa dòng.

| Trạng thái | Sửa | Lưu | Bỏ thay đổi | GET thành công | GET lỗi, trừ 403 và 404 |
|---|---|---|---|---|---|
| `loading` | – | – | – | Dựng nháp, chốt bản gốc → `clean` | → `load_failed` |
| `load_failed` | – | – | – | Dựng nháp, chốt bản gốc → `clean` | Giữ nguyên |
| `clean` | Có → `dirty` | Chỉ khi `is_default` → `writing` | Khóa | Dựng lại nháp và bản gốc | Giữ nháp, dải lỗi có Tải lại |
| `dirty` | Có, về như cũ → `clean` | Có → `writing` | Có → `clean` | Giữ nháp và bản gốc | Giữ nháp, dải lỗi có Tải lại |
| `writing` | Khóa | Khóa | Khóa | Không áp | Không áp |
| `conflict` | Khóa | Khóa | Khóa | Không áp vào nháp, mở nút "Tải bản mới" | Giữ nháp, có Tải lại |
| `awaiting_reload` | Khóa, hiện nháp vừa lưu | Khóa | Khóa | Đủ điều kiện xác nhận thì dựng lại từ GET → `clean` | Giữ nguyên, Tải lại chỉ gọi GET |

- `load_failed` có nút Tải lại, bấm thì về `loading`. GET đầu bị tạm dừng vì mất mạng (`fetchStatus === 'paused'`) cũng là `load_failed`, không hiện như đang tải.
- **PUT 409 `STALE_VERSION`** → `conflict`, theo giao thức chung với `useLatestRecord`, `pick` trả thẳng dữ liệu. "Tải bản mới" → `clean`, nên phải sửa một ô mới lưu được (bản mới đã có `is_default: false`).
- **PUT lỗi khác**, kể cả 403, 404, 429: báo lỗi, **giữ nháp**, về `dirty`, hoặc về `clean` khi nháp không khác bản gốc (lưu bộ mặc định). Nếu 403 làm đổi thế hệ phiên thì theo 10-S7.
- **GET 403, 404** ở **mọi** trạng thái, kể cả `writing`: ẩn nội dung ngay, xóa nháp, tăng `draftSeq`, có Thử lại → `loading`. Không chờ PUT. Lệnh đã gửi vẫn để lõi làm mới khóa. Kết quả PUT về muộn không dựng lại nháp, không hiện thông báo.
- Nút Lưu còn khóa theo pha của `customerConfigLockId`. Thử lại xong mà PUT cũ chưa về thì vẫn thấy dữ liệu nhưng chưa lưu được.

**Lỗi máy chủ về ô** `mapApiErrorToForm` so **đúng nguyên** đường dẫn với `fields`, mảng ghép bằng dấu chấm. Vì vậy truyền đủ đường dẫn của các dòng **đang có**.

| Biểu mẫu | `fields` | Còn lại |
|---|---|---|
| Khách hàng, chi nhánh, liên hệ | Mọi khóa của kiểu nháp tương ứng | Thông báo chung |
| Địa chỉ nhận thư | `bank_notify_config.to`, `bank_notify_config.cc` (quá 20, hiện dưới danh sách) và `bank_notify_config.to.<n>`, `bank_notify_config.cc.<n>` (hiện tại dòng `n`) | như trên |
| Quy tắc | `d10_review_rules` (quá 50) và `d10_review_rules.<n>.pattern`, `d10_review_rules.<n>.match` | như trên |

`validateConfigDraft` trả cùng dạng khóa. Dòng trống là lỗi tại dòng đó, không âm thầm bỏ, nhờ vậy chỉ số gửi luôn trùng chỉ số hiện. Xóa hoặc thêm dòng thì xóa mọi lỗi của danh sách đó. Không cần `codeToField`: 422 danh mục có `details.field` nên tự về ô `type`, `gender`. 403, 404 và 429 về thông báo chung.

**Bảng trạng thái bất đồng bộ** Áp dụng cả các dòng chung. Đây là nhóm lỗi làm 8A phải sửa nhiều vòng, làm đủ ngay lượt đầu.

| ID | Tình huống | Hành động bắt buộc |
|---|---|---|
| 10-S1 | Mở sửa khi nguồn đang tải nền. GET nền về, hoặc lỗi 5xx, khi hộp đang mở | Bước Mở và Đang sửa của giao thức. Nguồn: khách hàng dùng `useGetCustomer`, chi nhánh tìm id trong `useListBranches`, liên hệ tìm id trong `useListContacts` **đúng trang và `q`** đang xem. Đang mở hộp thì trang và `q` không đổi được. Cấu hình theo bảng vòng đời |
| 10-S2 | Đổi khách hàng A sang B, hoặc đổi `q`, trang liên hệ khi GET cũ chưa về | Chỉ hiện dữ liệu đúng khóa đang xem, bỏ cả lỗi của A. Đổi `:id` thì đóng mọi hộp, bỏ nháp, kể cả nháp cấu hình |
| 10-S3 | Người khác đã sửa cùng bản ghi sau khi mở hộp | Các dòng 409, "Trong lúc xung đột", "Tải bản mới" của giao thức. Liên hệ không còn trong trang hoặc `q` đang xem thì là `missing` |
| 10-S4 | Bấm lặp. 429 `LOCK_TIMEOUT`. Rời màn khi đang ghi. Callback của lần mở trước | Một lệnh. Giữ nháp, mở lại nút. Hộp không đóng được khi đang ghi. Rời màn vẫn làm mới đủ khóa. So `mountedRef`, thế hệ, `openSeq` (cấu hình dùng `draftSeq`), id đích trước khi gửi và sau mỗi lần chờ |
| 10-S5 | Ghi xong, GET sau ghi lỗi. Rời màn rồi quay lại | Theo bảng khóa ghi và mục Thử lại. Khối khác vẫn ghi được trong lúc chờ |
| 10-S8 | Đang sửa cấu hình, ghi chi nhánh xong, GET nền của chi tiết hoặc cấu hình lỗi 500 | Giữ cây CU-02 và nháp cấu hình. Dải lỗi ở nguồn bị lỗi, thử lại được |
| 10-S6 | **Nguồn bị từ chối** sau khi đã có dữ liệu: `getCustomer`, `listCustomers`, `listBranches`, `listContacts`, `getConfig` trả 403 hoặc 404 | `useDeniedQuery` cho **từng** nguồn: xóa đúng khóa, hết nhãn và dữ liệu cũ, đóng hộp sửa của nguồn đó, có Thử lại. `getCustomer` bị từ chối thì ẩn cả bốn khối. `getConfig` 403 thì xóa cả nháp cấu hình ngay, kể cả khi PUT cấu hình đang chờ, các khối khác vẫn dùng được |
| 10-S7 | Đổi người, đổi phạm vi hoặc rút `customer.manage` cùng user id khi GET hoặc PUT cấu hình đang chờ | Bỏ kết quả, lỗi và nháp cũ. Người mới không thấy địa chỉ nhận thư của lần trước, kể cả một khung hình |

**Bảng tiêu chí đạt** Cách đặt tên ca, đối chứng và bằng chứng như 8A. Cột cuối là điều kiện duy nhất tạm bỏ để ca đỏ.

| ID | Ca và khẳng định | Tệp | Bỏ điều kiện → khẳng định phải đỏ |
|---|---|---|---|
| 10-F1 | Ba hàm dựng khách hàng, chi nhánh, liên hệ luôn có **đủ khóa** (`Object.hasOwn`), ô tùy chọn trống thành `null`, sửa một ô giữ nguyên các ô khác. `buildConfigInput` giữ thứ tự, đủ bảy cờ, không có `rowId` | `{customer,branch,contact,customer-config}-form.test.ts` | Bỏ `alias` khỏi hàm dựng → thiếu khóa. Gửi thẳng dòng nháp → có `rowId` |
| 10-F2 | `parseCoordinate`: trống, `0`, `-90`, chữ. `validateBranchDraft`: vĩ độ `90` đạt, `90.0001` lỗi, kinh độ `180` đạt, `180.0001` lỗi | `branch-form.test.ts` | Dùng `if (!value)` → `0` thành `null`. Dùng chung biên 180 → vĩ độ `90.0001` lọt |
| 10-F3 | Bốn đầu vào sửa có `base_version` đúng của bản gốc, cấu hình chưa lưu là `null` (có khóa, kiểm `Object.hasOwn`). Ba đầu vào tạo không có khóa này | như 10-F1 | Bỏ `base_version` khỏi từng hàm → đúng ca đó đỏ |
| 10-F5 | `validateConfigDraft`: hai dòng sai ở `to.1` và `cc.0`, dòng trống ở giữa ra lỗi đúng dòng. `isConfigDirty`: sửa rồi sửa lại như cũ là chưa đổi. Đổi từng cờ, từng địa chỉ, thứ tự quy tắc là đã đổi | `customer-config-form.test.ts` | Lọc bỏ dòng trống trước khi kiểm → lỗi sai dòng |
| 10-F4 | Kiểm biểu mẫu: thiếu tên, địa chỉ, giới tính, di động, email sai, mẫu quy tắc trống, địa chỉ thứ 21, quy tắc thứ 51. Hai lỗi cùng lúc hiện đủ hai, đúng ô, đúng dòng | bốn tệp như 10-F1 | Chỉ lấy lỗi đầu của schema → ca hai lỗi đỏ |
| 10-C1 | Chín hàm: URL, phương thức, body (PUT giữ `base_version`, kể cả `null`), CSRF của lệnh ghi. `signal` của hai hàm đọc mới. `q`, `page` của `listContacts` | `api-client/test/customers.test.ts` | Bỏ `active` khỏi body **sau** `parse` → thiếu khóa |
| 10-1 | Ba vai: ADMIN, COORD, không có `customer.view`. COORD thấy menu, 0 nút ghi khách hàng và chi nhánh, có nút ghi liên hệ, `ConfigPanel` (giả lập) **0 lần dựng**. Vai thứ ba không vào được | `CustomersPage.test.tsx`, `CustomerDetailPage.test.tsx` | Dựng `ConfigPanel` không xét quyền → 1 lần dựng |
| 10-1b | `[Hồi quy]` COORD mở CU-02: 0 GET cấu hình. Vai thiếu `customer.view`: 0 GET `/customers` | e2e đếm GET | – |
| 10-2 | `[Hồi quy]` COORD gọi thẳng GET và PUT cấu hình, POST và PUT khách hàng, chi nhánh với phiên và CSRF hợp lệ đều 403. ADMIN đọc lại không đổi | e2e `apiCall` | – |
| 10-3 | Dựng 51 khách hàng `active=true` và 51 `active=false` cùng tiền tố, để đổi lọc xong vẫn còn trang 2. (1) Từ trang 2 đổi lọc về trang 1, đúng tập id và `total`. (2) Đứng ở trang 2 có lọc, mở chi tiết, Back về đúng trang 2 và lọc. (3) URL trang sạch, đổi phiên không khôi phục. Hàm đọc trang có lọc viết trong `customers.fixture.ts` | `CustomersPage.test.tsx`, e2e `collectAllApiPages`, `expectUiIdsMatchApi` | (1) Bỏ `setPage(1)` → còn `page=2`. (2) Bỏ `remember` → Back về trang 1 |
| 10-4 | Tạo khách hàng tên có khoảng trắng thừa và dấu nháy đơn đầu, tải lại thấy tên đã chuẩn hóa. Khách hàng có email khác `null`: sửa riêng mức rồi GET lại còn nguyên tên khác, địa chỉ, email. Ngừng dùng rồi lọc thấy | `CustomerFormModal.test.tsx`, e2e | Bỏ `email` trong `buildCustomerInput` → body `email: null` |
| 10-5 | Chi nhánh: tạo không loại, chọn loại, xóa về `null`. Tọa độ `0, 0` lưu và đọc lại đúng `0` | `BranchFormModal.test.tsx`, e2e | Dùng `value \|\| null` → `0` thành `null` |
| 10-6 | Liên hệ: tìm theo tên, theo ba chữ số cuối, sang trang 2, thêm, sửa. COORD làm được trọn luồng. `q` không có trong URL trang, `filters_json`, storage. Hai khách hàng cùng trang và `q` ra hai khóa cache khác nhau, mỗi khóa một GET đúng URL | `ContactsPanel.test.tsx`, `queries/customers.test.tsx`, e2e `expectExactIdSet`, `expectSafe` | Bỏ `customerId` khỏi `customersKeys.listContacts` → hai khóa trùng nhau |
| 10-7 | Cấu hình: chưa lưu hiện nhãn mặc định và lưu ngay được. Sửa To, Cc, từng sự kiện, thêm hai kiểu quy tắc, xóa một dòng giữa, tải lại đúng giá trị và thứ tự. Trường khác giữ nguyên | `ConfigPanel.test.tsx`, e2e | Khóa lưu khi chưa đổi mà không xét `is_default` → không lưu được |
| 10-8 | `[Hồi quy]` Nhật ký `customer_config` sau một lần tạo và một lần sửa. Người có `audit.view` nhưng thiếu `customer.manage`: vế khác `null` là `***`, vế `null` của lần tạo giữ `null`. ADMIN thấy đúng hai trường. Nhật ký `customer`, `branch`, `contact` đúng id | e2e `apiCall` | – |
| 10-9 | `CustomerPicker`: khách hàng ở trang 2; thứ tự bốn nguồn nhãn; thiếu quyền chỉ hiện `fallbackLabel` dù cache có tên; xóa về `null`; `required` không xóa được; không `active` thì 0 GET cả khi bấm thử lại. Phím Enter ở ô tìm: tạo sự kiện `keydown` có `cancelable: true`, kiểm `defaultPrevented` là `true` (jsdom không tự gửi form). e2e `[Hồi quy]`: Enter trong ô tìm khách hàng của hộp Người dùng, 0 lệnh ghi, hộp còn mở | `CustomerPicker.test.tsx`, `customers.spec.ts` | Bỏ kiểm quyền ở `active` → có GET. Bỏ `preventDefault()` → `defaultPrevented` là `false` |
| 10-10 | `[Hồi quy]` Toàn bộ kiểm thử của 8A xanh, không sửa tệp kiểm thử nào | `pages/users/*.test.tsx` | – |
| 10-E1 | Mỗi lỗi một ca: 400 `details.issues` một ô, 400 nhiều ô, 422 `CATALOG_CODE_INACTIVE` về `type` và `gender`, 403, 404, 429 `RATE_LIMITED` với `details.reason = LOCK_TIMEOUT`. vi/en, giữ nháp, nút mở lại, không có `message` hay id | Vitest từng hộp | Ca **một ô**: bỏ ô đó khỏi `fields` → lỗi rơi sang thông báo chung |
| 10-W1 | Bảy lệnh truyền đúng `lockId` (theo id khách hàng), quyền, thế hệ nhận vào, hai danh sách khóa (kỳ vọng **viết thẳng trong ca**). Người chỉ có `contact.manage` ghi được liên hệ. Lõi giả đổi thế hệ trước khi trả kết quả → `stale`. Tự gieo các khóa `customers` trong ca, vì `seedK7Cache` chưa có | `queries/customers.test.tsx`, `expectK7Invalidated`, `expectK7Untouched` | Xóa `['equipment']` → đỏ. Dùng quyền `customer.manage` cho liên hệ → COORD không ghi được. Bỏ so thế hệ sau lõi → `succeeded` |
| 10-13 | Hai khối P và Q: lưu P xong, GET của P lỗi. P khóa, báo chưa tải lại được, thử lại chỉ thêm GET, 0 PUT. Q **vẫn lưu được**: Q đã có dữ liệu hợp lệ, sau PUT của P thì giữ GET tải lại của các khối khác bằng `createDeferred`, cho GET P lỗi, bấm Lưu Q **trước khi** trả các GET đang giữ → đúng 1 PUT của Q. Trả GET sớm thì nó xác nhận luôn khóa chung và ca xanh giả. 10A: P là chi nhánh, Q là thông tin và ngược lại. 10B thêm: P là liên hệ, Q là cấu hình. Chi nhánh, liên hệ, cấu hình của A đang chờ, sang B vẫn ghi được cùng loại khối của B. Riêng thông tin dùng chung khóa: giữ GET của B thì nút Sửa của B còn khóa, GET của B về thì mở | `CustomerDetailPage.test.tsx` | Dùng `CUSTOMER_LOCK_ID` cho mọi khối → nút của Q bị khóa, 0 PUT của Q |
| 10-15 | Lưu cột bảng chi nhánh khi cache có cột `contacts.*`: PUT còn nguyên `contacts.*`. Đặt lại một bảng không đổi bảng kia. `filters_json` rỗng. 10B lặp lại theo chiều ngược | `CustomerDetailPage.test.tsx`, e2e tải lại | Chỉ khai cột `branches.*` → mất `contacts.*` |
| 10-14 | Cấu hình đi hết bảng vòng đời, **mỗi ô có hành động** một ca. Xóa dòng đầu khi con trỏ đang ở dòng hai: tiêu điểm và phần tử DOM của dòng hai giữ nguyên, lỗi cũ của danh sách mất | `ConfigPanel.test.tsx` | Dựng lại nháp khi GET nền về lúc `dirty` → mất nháp. Dùng chỉ số làm `key` → tiêu điểm mất |
| 10-11 | 10-S1 đến 10-S8, mỗi hành vi một ca (`10-11.1:`…), phản hồi điều khiển bằng `createDeferred`. S1, S3 chạy cho **cả bốn** loại bản ghi, S6 cho **cả năm** nguồn. Đối chứng ở bảng dưới | Vitest từng màn, e2e hai phiên cho S3 của khách hàng và cấu hình | Bảng dưới |
| 10-12 | `[Bố cục]` 10A: CU-01, hộp tạo và sửa khách hàng, hộp chi nhánh, CU-02 hai khối. 10B: CU-02 đủ bốn khối, hộp liên hệ, khối cấu hình có 20 địa chỉ và lỗi ở dòng cuối. Bốn khổ và vùng bấm như 08-22a | e2e | – |

**Dựng đối chứng cho 10-11**

| Ca | Dữ liệu dựng | Bỏ → đỏ |
|---|---|---|
| S1, GET nền | Mở hộp ở phiên bản 1, sửa nháp, GET nền mang về phiên bản 2, bấm Lưu. Thêm ca GET nền lỗi 500 rồi vẫn lưu được | Lấy `base_version` từ cache lúc Lưu → body là 2. Đặt hộp trong `ListStates` → hộp mất |
| S3, dòng đã mất | Liên hệ: PUT 409, GET sau đó không còn dòng ấy trong trang. Báo không còn, chỉ có Đóng | Coi `missing` như `loading` → không có câu báo |
| S2 | `[Hồi quy]` Xem A, giữ GET liên hệ của A, sang B, trả GET A (một ca dữ liệu, một ca lỗi). Phần khóa cache đã có đối chứng ở 10-6 | – |
| S3 | Mở hộp, máy chủ giả đổi một trường và tăng phiên bản, **không đụng cache**, bấm Lưu: đúng 1 PUT, câu xung đột, giữ nháp. Giữ GET mới thì "Tải bản mới" khóa. GET về, tải bản mới, **sửa một ô**, lưu được với `base_version` của bản mới. Thêm ca GET sau 409 lỗi. Cấu hình chạy cả khi hai người cùng lưu lần đầu (`null`) | Bỏ nhánh `isStaleVersionError` → không có câu xung đột. Bỏ `invalidateQueries` → nút mở ngay với bản cũ |
| S4 | Giữ callback, đóng, mở lại **cùng bản ghi**, chờ tải xong, gọi callback cũ. Cấu hình: giữ callback, bấm "Bỏ thay đổi", sửa lại, gọi callback cũ | Bỏ so `openSeq`, `draftSeq` → 1 PUT |
| S5, mốc thời gian | Cache `success`, `idle`, không bị đánh dấu cũ, `dataUpdatedAt` **bằng** `writeCompletedAt`, theo `UsersTab.sync.test.tsx:33–77` | Đổi `>` thành `>=` → mở khóa sớm |
| S5, GET lỗi | PUT 200, GET sau ghi 500, bấm Tải lại một lần: số GET tăng đúng 1, số lần gọi hook ghi vẫn 1 | Nối Tải lại vào hàm gửi → số GET không tăng, vì lõi trả `busy` |
| S6 | Nguồn đã có dữ liệu, tải lại trả 403, lặp với 404. Kiểm riêng: cache đã xóa, hộp đã đóng, 0 GET tự phát, thử lại được. Theo `UsersTab.sync.test.tsx:79–110` | Bỏ `useDeniedQuery` của nguồn đó → cache còn dữ liệu |
| S7, hook | Giữ nguyên quyền và `signal`, chỉ tăng thế hệ khi GET đang chờ, theo `scoped-query.test.tsx:172–205` | `[Hồi quy]` vì `useScopedQuery` đã chặn |
| S6, đang ghi cấu hình | Giữ PUT cấu hình bằng `createDeferred`, cho GET nền trả 403, lặp với 404. Kiểm nội dung đã mất **trước khi** trả PUT. Trả PUT thành công, rồi ca khác trả lỗi: không có nháp, không có thông báo | Chỉ xử lý từ chối khi không `writing` → địa chỉ còn trên DOM |
| S7, màn | Giả lập hook ghi trả `succeeded` và `error` muộn. Đổi thế hệ bằng `bumpScopeGeneration()` của `createFakeSession`, không dựng lại màn, để `draftSeq`, id và `mountedRef` giữ nguyên. Dùng `expectSafe`, không in địa chỉ | Bỏ so thế hệ sau `await` ở `ConfigPanel` → hiện thông báo của lượt cũ |
| S8 | Cấu hình đang `dirty`, ghi chi nhánh, GET chi tiết 500, rồi thử lại | Thay cây bằng `ErrorState` khi có lỗi nền → mất nháp |

**Bẫy**

- **e2e không làm lộ dữ liệu.** Dùng đúng cơ chế đã có: `PLAYWRIGHT_NO_COPY_PROMPT` trong `playwright.real.config.ts`, `sessionFetch`, `apiCall` của `fixture.ts`, `safely` (bọc cả `createCustomer`, `createContact` nhập lại, vì hai hàm này đưa tên vào câu lỗi), `expectEventually`, `readChecked`, `readInputValue`, `expectText`, `blankPages`, `closeSafely` của `users.fixture.ts`. Không viết lại, không dùng `toHaveText`, `toHaveValue` với tên, số điện thoại, email.
- Dữ liệu dựng chỉ dùng tên bịa, `example.com` và số `0900000xxx`. Hook `pre-commit` chặn email và số lạ.
- Không dùng dòng của danh sách khách hàng làm cấu hình. Không tự đặt mặc định cấu hình ở web.
- Không chuyển bộ kiểm số điện thoại của bản mẫu sang màn thật. Không thêm tài khoản ngân hàng.

**Các bước** Mỗi bước viết ca, chạy đỏ, viết mã, chạy xanh, commit, push.

**10A**, nhánh `gd1/97-khach-hang`:

1. Client và logic thuần của khách hàng, chi nhánh. Phần tương ứng của 10-C1, F1, F3, F4 và F2. Khai `customer-columns.ts` đủ cả hai bảng.
2. `useCustomerMutations`, `useBranchMutations`. Phần tương ứng của 10-W1.
3. `CustomerPicker`, đổi ruột `CustomerField`. Ca 10-9, 10-10.
4. CU-01. Ca 10-3, phần CU-01 của 10-1, 10-1b, 10-4, 10-E1, 10-11.
5. CU-02 với hai khối thông tin và chi nhánh. Ca 10-4, 10-5, 10-15, phần tương ứng của 10-1, 10-2 (khách hàng, chi nhánh), E1, 10-11, 10-12, 10-13. Trong 10A, S8 dựng như sau: lưu chi nhánh thành công, hộp chi nhánh đóng, giữ GET chi tiết đang tải lại bằng `createDeferred`. Mở hộp sửa thông tin, nhập nháp, rồi cho GET chi tiết trả 500: hộp và nháp còn nguyên.

**10B**, nhánh `gd1/97-lien-he-cau-hinh` từ `dev` sau khi 10A gộp:

6. Client, logic thuần, hook của liên hệ và cấu hình. Phần còn lại của 10-C1, F1, F3, F4, W1 và F5.
7. Khối liên hệ. Ca 10-6, 10-15 chiều ngược, phần tương ứng của 10-1, E1, 10-11.
8. Khối cấu hình. Ca 10-1b, 10-2 (cấu hình), 10-7, 10-8, 10-14, 10-S7, 10-S8, phần tương ứng của E1, 10-11.
9. Phần 10B của 10-13, 10-12.

**Mỗi PR** đều có e2e của phần mình, kết thúc bằng đối chứng đỏ, `pnpm check:test-safety`, lệnh B, ảnh. PR 10A ghi `Refs #97` (ngoại lệ của prompt mẫu), PR 10B ghi `Closes #97`.

**Kiểm tra xong** 10A chạy riêng `customers.spec.ts` và `users.spec.ts` (vì đổi ruột `CustomerField`). 10B chạy riêng `customers.spec.ts` và `customer-contacts.spec.ts`. Lệnh `pnpm --filter @vpm/web e2e:real <tệp>`, sau đó chạy B. **Ảnh** 10A: danh sách có lọc, chi nhánh trống loại, xung đột 10-S3. 10B: COORD sửa liên hệ, cấu hình của ADMIN. Ở 1440×900 và 390×844, đủ vi/en. Dùng danh sách người nhận trống khi chụp.

### Task 11 – SLA-01 mức, cam kết, cấu hình và SLA-02 lịch, ngày lễ

**Phức tạp.** Issue #98. FR-M4-01–05, D17, D22, D41, D48–D50, Q4, Q5. Sau 6, 7K, 8A (dùng lại `CustomerField`, `useGetCustomer`) và 8V (dùng lại `isStaleVersionError`). Hai route kiểm cùng quyền `sla.manage`. Viết lại 22/12/2026 theo mã thật. Bước 1–4 làm SLA-01, bước 5–6 làm SLA-02, làm thành hai PR, SLA-01 rồi SLA-02. API lịch chỉ nhận `id` của bản mới nhất từ #154, không sửa máy chủ trong task này.

**Đọc trước**

- K3–K10, bảng route SLA-01 và SLA-02, Q4, Q5, Quy ước tệp cho Task 6–14 (cả bảng trạng thái chung và helper), hợp đồng `useListPreferences` ở Task 6, lệnh B.
- [`khung-crud.md`](../../thiet-ke/giao-dien/khung-crud.md) mục 3.1–3.6, đoạn cuối 3.8, mục 4 và 6.
- Đặc tả mục 4.2 (các D trên), 5.4, 6.4 (`work_calendar`, `holiday`, `sla_config`), dòng SLA-01, SLA-02 ở mục 8, 16.2 dòng 2–4.

**Hiện trạng đã kiểm tại `73ec0a6`**, các tệp dẫn số dòng dưới đây không đổi đến `0fa22d1`. `M4/` là `apps/api/src/modules/m4-sla-config/`.

| Đã có, dùng lại | Chỗ |
|---|---|
| `listSlaLevels`, `slaKeys`, `useListSlaLevels(enabled?)` | `client/endpoints/sla.ts`, `queries/sla.ts:7–20`. Người dùng hiện tại: `pages/samples/SlaPage.tsx:25` (bản mẫu) |
| Schema, DTO, `SLA_CONFIG_DEFAULTS` | `packages/shared/src/schemas/sla.ts` |
| Mẫu hook ghi có `lockId`, kiểm lại thế hệ, xác nhận tải lại | `queries/teams.ts:99–208` |
| Mẫu trang: `openSeq`, chờ tải lại, 403/404, chặn callback cũ | `pages/teams/TeamsPage.tsx:90–215,332–375` |
| Mẫu ô số dạng chữ, kiểm bằng schema shared | `pages/settings/settings-form.ts:36–75` |
| `useListStations` | `queries/org.ts` |
| `CustomerField`, `CheckboxPicker`, `useGetCustomer`, `useDeniedQuery` | `pages/users/`, `queries/customers.ts`. Đã đối chiếu tại `0fa22d1`. `CustomerField` nhận `value, onChange(id: number), canView, sourcesEnabled, disabled?, error?`, không xóa về `null`, đã chặn Enter ở ô tìm. Task 10A có thể đổi phần ruột nhưng giữ nguyên chữ ký |
| Bản dịch `STALE_VERSION`, `CONFLICT`, `NOT_FOUND`, chờ khóa | `i18n/{vi,en}/errors.json`, `i18n/api-error.ts:108–116` |
| `apiCall`, `loginWithPermissions`, `loginSession`, `adminSession` | `e2e/real/fixture.ts` |
| `createStationViaApi`, `createFourLevelStationTree`, `createCustomer` | `e2e/real/teams.fixture.ts`, `e2e/real/audit.fixture.ts:190` (nhập lại, không sửa) |
| Ca API đã có: phiên bản, `STALE_VERSION`, không đổi thì không tăng bản, ghi đồng thời, COORD 403, thứ tự chọn lịch | `apps/api/test/m4/*.test.ts` |

**Tệp được sửa**

| Tệp | Việc |
|---|---|
| `client/endpoints/sla.ts`, `client/index.ts` | Thêm hàm dưới đây và export |
| `packages/api-client/test/sla.test.ts` | Mới |
| `queries/sla.ts`, `queries/sla.test.tsx` | Mở rộng, giữ chữ ký `useListSlaLevels` và khóa `listSlaLevels` |
| `pages/sla/{sla-form,calendar-form,sla-helpers}.ts`, `pages/sla/{sla-form,calendar-form}.test.ts` | Mới. Logic thuần, không React |
| `pages/sla/{SlaLevelsPage,LevelFormModal,CustomerConfigPanel,CalendarsPage,CalendarFormModal,HolidaysModal,EffectiveFromField,StaleVersionPanel}.tsx` | Mới |
| `pages/sla/{SlaLevelsPage,LevelFormModal,CustomerConfigPanel,CalendarsPage,CalendarFormModal,HolidaysModal}.test.tsx` | Mới, mỗi tệp dưới khoảng 700 dòng |
| `routes/management/sla.tsx`, `i18n/{vi,en}/sla.json` | Mới. Route xuất hai phần tử |
| `e2e/real/{sla.spec,sla.fixture}.ts` | Mới |

Không sửa `queries/{org,customers,teams}.ts`, `components/admin/*`, `SessionProvider`, bộ `users` của 8A, trang mẫu, router, menu, `errors.json`, `common.json`, `nav.json`, fixture chung, `test/helpers/k7.ts`, shared, máy chủ. Hai khóa `nav:sla`, `nav:calendars` đã có ở cả hai ngôn ngữ.

**Hợp đồng máy chủ dễ làm sai**

- **Không có API xóa** mức, cam kết hay lịch. Mức chỉ ngừng dùng bằng `active: false`. Cam kết đã khai không trở về "chưa khai".
- **`POST /sla/levels` chỉ nhận `name`, `active`.** Khai giờ cam kết là lệnh `PUT` sau đó. `PUT /sla/levels/:id` chạy trong một giao dịch: một nhánh lệch phiên bản thì tên, trạng thái và nhánh kia cũng không được lưu (`M4/sla-levels.service.ts:233–362`).
- **`name`, `active` không có phiên bản**, người ghi sau thắng. Vì vậy chỉ gửi trường người dùng thật sự đổi. Nhánh không đổi cũng không gửi, để tránh 409 thừa.
- **Lịch có phiên bản đổi id.** Mỗi lần ghi có thay đổi tạo dòng mới với `id` mới, `version + 1`. Bản cũ giữ nguyên. Danh tính của lịch là cặp `customer_id`, `station_id`, không phải `id` (`M4/calendars.service.ts:235–281,520–541`).
- **`id` và `base_version` phải lấy từ cùng một DTO.** Cả `PUT /sla/calendars/:id` và `PUT /sla/holidays` chỉ nhận `id` của bản có `version` lớn nhất trong phạm vi, kể cả khi bản đó chưa hiệu lực. `id` cũ hoặc `base_version` cũ đều trả 409 `STALE_VERSION` kèm `details.current_version`, không ghi gì (`assertBaseIsLatest` trong `M4/calendars.service.ts`, #154). Bỏ `holidays` khi sửa lịch thì chép ngày lễ của bản mới nhất; sửa ngày lễ thì chép giờ làm của bản mới nhất.
- **`GET /sla/calendars` chỉ trả bản có `version` lớn nhất** của từng phạm vi. Bản này có thể chưa hiệu lực. API không cho biết bản đang áp dụng.
- **Máy chủ chọn bản theo `effective_from` giảm dần rồi mới tới `version`** (`M4/calendars.service.ts:733–746`, ca `apps/api/test/m4/calendar-resolve.test.ts:198–235`). Bản mới có `effective_from` sớm hơn bản trước sẽ bị bản trước đè lên từ ngày bản trước hiệu lực. Bỏ `effective_from` thì máy chủ lấy giờ hiện tại. Hệ quả: sửa một lịch đang hẹn áp dụng tháng sau mà không gửi `effective_from` thì bản sửa có hiệu lực ngay, rồi tới tháng sau mất tác dụng.
- **Giới hạn phải biết:** giao diện chỉ so được với bản GET trả về. Nếu lịch sử có bản cũ hơn nhưng hẹn muộn hơn (v1 01/01, v2 01/03, v3 01/02), bản sửa trên v3 vẫn bị v2 đè từ 01/03. Quy tắc "không sớm hơn bản gốc" dưới đây giữ cho lịch sử tạo từ màn này luôn tăng dần, nên chỉ dữ liệu ghi thẳng qua API mới rơi vào ca đó. Không hứa trên màn rằng bản sửa chắc chắn được áp dụng.
- `effective_from` bị cắt về giây. Máy chủ không tạo bản mới chỉ khi giờ làm, ngày lễ **và** thời điểm đều không đổi. Bỏ `effective_from` được tính là không đổi thời điểm.
- `PUT /sla/calendars/:id` đổi phạm vi trả 400 `VALIDATION_FAILED`. Không gửi `customer_id`, `station_id` khi sửa. Tạo trùng phạm vi trả 409 `CONFLICT`, `details.field = scope`. Tên mức trùng, không phân biệt hoa thường, trả 409 `CONFLICT`, `details.field = name`.
- 409 `STALE_VERSION` có thể không kèm `details.current_version`. Không hiện số này, không dùng làm `base_version`.
- Schema là `strictObject`. Ngày lễ gửi `{ date, name }`, gửi nguyên `HolidayDto` là 400.
- `GET /customers/:id/sla-config` cần `sla.manage`, không cần `customer.view`. Chưa lưu thì `is_default: true`, `rule_version: null`. Lưu đúng bộ mặc định vẫn tạo phiên bản 1.
- Đơn vị: `*_hours` là giờ, `*_minutes` là phút.

**Giao diện mã đã chốt** Tên, tham số và kiểu trả về giữ đúng như dưới.

```ts
// client/endpoints/sla.ts – mỗi hàm ghi parse bằng schema shared như endpoints/teams.ts
createSlaLevel(http: Http, input: CreateSlaLevelInput): Promise<SlaLevelDto>
updateSlaLevel(http: Http, id: number, input: UpdateSlaLevelInput): Promise<SlaLevelDto>
getSlaConfig(http: Http, customerId: number, signal?: AbortSignal): Promise<SlaConfigDto>
updateSlaConfig(http: Http, customerId: number, input: UpdateSlaConfigInput): Promise<SlaConfigDto>
listCalendars(http: Http, signal?: AbortSignal): Promise<WorkCalendarDto[]>
type CreateCalendarBody = Omit<CreateCalendarInput, 'timezone' | 'holidays'>   // xuất từ client, không sửa shared
type UpdateCalendarBody = Omit<UpdateCalendarInput, 'timezone' | 'holidays' | 'customer_id' | 'station_id'>
createCalendar(http: Http, input: CreateCalendarBody): Promise<WorkCalendarDto>
updateCalendar(http: Http, id: number, input: UpdateCalendarBody): Promise<WorkCalendarDto>
updateHolidays(http: Http, input: UpdateHolidaysInput): Promise<WorkCalendarDto>

// queries/sla.ts – hook đọc dùng useScopedQuery, quyền sla.manage
slaKeys.getSlaConfig(userId, customerId)   // ['sla', 'getSlaConfig', userId, customerId]
slaKeys.listCalendars(userId)              // ['sla', 'listCalendars', userId]
useGetSlaConfig(customerId: number | null, enabled?: boolean)
useListCalendars(enabled?: boolean)
SLA_LEVEL_LOCK_ID = 'sla-levels'; SLA_CALENDAR_LOCK_ID = 'sla-calendars'
slaConfigLockId(customerId: number): string            // `sla-config:${customerId}`
SLA_CANCEL_KEYS = [['sla']]
SLA_LEVEL_INVALIDATION_KEYS = [['sla'], ['equipment'], ['audit']]
SLA_INVALIDATION_KEYS = [['sla'], ['audit']]           // cấu hình và lịch
useSlaLevelMutations(): { …như useTeamMutations; create({ input, expectedScope }); update({ id, input, expectedScope }) }
useSlaConfigMutation(customerId: number | null): { …; update({ customerId, input, expectedScope }) }
useCalendarMutations(): { …; create({ input, expectedScope }); update({ id, input, expectedScope }); updateHolidays({ input, expectedScope }) }
// mọi lệnh refreshSession: 'never', trả ScopedWriteResult<Dto>

// pages/sla/sla-form.ts – thuần. Lỗi là khóa i18n trong sla.json
type HoursText = string; type MinutesText = string
interface CommitmentDraft { response_hours: HoursText; handling_hours: HoursText; tat_hours: HoursText; early_arrival_warn_minutes: MinutesText }
interface LevelDraft { name: string; active: boolean; without_part: CommitmentDraft; with_part: CommitmentDraft }
interface ConfigDraft { feedback_threshold_minutes: MinutesText; early_arrival_warn_minutes: MinutesText; subtract_pause: boolean; running_hours_per_day: HoursText }
parseDecimal(raw: string): number | null          // nhận "1.5" và "1,5", tối đa hai số lẻ, còn lại null
draftFromLevel(level: SlaLevelDto): LevelDraft
buildLevelUpdate(draft: LevelDraft, base: SlaLevelDto): { ok: true; input: UpdateSlaLevelInput; changed: boolean } | { ok: false; errors: Record<string, string> }
draftFromConfig(config: SlaConfigDto): ConfigDraft
buildConfigUpdate(draft: ConfigDraft, base: SlaConfigDto): { ok: true; input: UpdateSlaConfigInput; changed: boolean } | { ok: false; errors: Record<string, string> }
interface MergeConflict { path: string; mine: string | null; theirs: string | null }   // null: ngày lễ đã bị xóa
interface MergeResult<D> { merged: D; conflicts: MergeConflict[] }   // ô xung đột trong merged tạm giữ giá trị của bản mới
mergeLevelDraft(mine: LevelDraft, oldBase: LevelDraft, newBase: LevelDraft): MergeResult<LevelDraft>   // path: 'name', 'active', 'without_part.tat_hours'…
mergeConfigDraft(mine: ConfigDraft, oldBase: ConfigDraft, newBase: ConfigDraft): MergeResult<ConfigDraft>

// pages/sla/calendar-form.ts – thuần
type EffectiveChoice = { mode: 'now' } | { mode: 'keep' } | { mode: 'at'; local: string }   // local: YYYY-MM-DDTHH:mm theo +07:00
interface HoursDraft { weekday_start: string; weekday_end: string; saturdayOff: boolean; saturday_start: string; saturday_end: string; sundayOff: boolean; sunday_start: string; sunday_end: string }
interface HolidayRow { key: string; date: string; name: string }
calendarScope(c: Pick<WorkCalendarDto, 'customer_id' | 'station_id'>): CalendarScope
scopeKey(c: Pick<WorkCalendarDto, 'customer_id' | 'station_id'>): string    // `${customer_id ?? '-'}:${station_id ?? '-'}`
defaultEffectiveChoice(base: WorkCalendarDto | null, now: Date): EffectiveChoice
resolveEffectiveFrom(choice: EffectiveChoice, base: WorkCalendarDto | null, now: Date): { ok: true; value: string | undefined } | { ok: false; error: string }
interface CreateScope { scope: Exclude<CalendarScope, 'DEFAULT'>; customer_id: number | null; station_id: number | null }
type BuildResult<I> = { ok: true; input: I; changed: boolean } | { ok: false; errors: Record<string, string> }
buildCalendarCreate(scope: CreateScope, hours: HoursDraft, choice: EffectiveChoice, now: Date): BuildResult<CreateCalendarBody>
buildCalendarUpdate(hours: HoursDraft, base: WorkCalendarDto, choice: EffectiveChoice, now: Date): BuildResult<UpdateCalendarBody>
buildHolidaysUpdate(rows: readonly HolidayRow[], base: WorkCalendarDto, choice: EffectiveChoice, now: Date): BuildResult<UpdateHolidaysInput>
draftFromHours(base: WorkCalendarDto): HoursDraft
mergeHoursDraft(mine: HoursDraft, oldBase: HoursDraft, newBase: HoursDraft): MergeResult<HoursDraft>   // ba đơn vị: 'weekday', 'saturday', 'sunday'
mergeHolidays(mine: readonly HolidayRow[], oldBase: readonly HolidayInput[], newBase: readonly HolidayInput[]): MergeResult<HolidayRow[]>   // path là ngày YYYY-MM-DD
```

**So sánh giá trị** `changed`, có sửa chưa lưu và ghép xung đột dùng chung một phép so **sau khi chuẩn hóa**: số theo giá trị (`1,50` bằng `1.5`), tên theo `normalizeText` của shared, ngưỡng trống bằng `null`, giờ của ngày nghỉ bỏ qua chữ còn trong ô.

**`changed`** Tạo mới luôn `true`. Cấu hình `is_default` luôn `true`. Sửa giờ hoặc ngày lễ: `true` khi nội dung đổi, hoặc `choice` là `at` với thời điểm khác `base.effective_from`. `now` và `keep` tự chúng không tính là đổi.

**Bảng dữ liệu gửi** Mô tả đối tượng do hàm dựng trả về. "Bỏ" nghĩa là không có khóa trong đối tượng. Client `parse` bằng schema shared rồi gửi kết quả, nên JSON thật có thêm `timezone: '+07:00'` ở tạo và sửa lịch, và `holidays: []` ở tạo lịch. JSON sửa lịch **không** có `holidays`.

| Lệnh | Quy tắc |
|---|---|
| `PUT /sla/levels/:id` | `name`, `active` chỉ gửi khi khác bản gốc. `commitments` chỉ gồm nhánh có đổi, không nhánh nào đổi thì bỏ cả khóa. `base_version` là `version` của **đúng nhánh** trong bản gốc, nhánh chưa khai thì `null` |
| Nhánh cam kết | Chưa khai và cả bốn ô trống: không gửi, không báo lỗi. Có ít nhất một ô: ba ô giờ bắt buộc. Nhánh đã khai mà xóa trống một ô giờ: báo lỗi. Ngưỡng cảnh báo trống gửi `null` |
| `PUT /customers/:id/sla-config` | Đủ bốn trường và `base_version = rule_version`, kể cả `null` |
| `POST /sla/calendars` | Đủ sáu giờ, ngày nghỉ gửi cả cặp `null`. Luôn có đủ khóa `customer_id`, `station_id`, phạm vi không dùng gửi `null`. Bỏ `holidays`, `timezone`. `effective_from` theo bảng dưới |
| `PUT /sla/calendars/:id` | Đủ sáu giờ, `base_version`. Bỏ `customer_id`, `station_id`, `holidays`, `timezone` |
| `PUT /sla/holidays` | `calendar_id`, `base_version` từ cùng bản gốc, **toàn bộ** ngày lễ `{ date, name }`, kể cả dòng đang bị ô lọc năm ẩn |

**Thời điểm áp dụng** `EffectiveFromField` dùng chung cho tạo lịch, sửa giờ và sửa ngày lễ. "Chưa hiệu lực" nghĩa là `base.effective_from` sau giờ hiện tại.

| Bản gốc | Lựa chọn hiện ra | Mặc định | Gửi `effective_from` |
|---|---|---|---|
| Không có (tạo mới) hoặc đang hiệu lực | "Áp dụng ngay khi lưu", "Chọn thời điểm" | `now` | `now`: bỏ khóa. `at`: `<local>:00+07:00` |
| Chưa hiệu lực | "Giữ thời điểm đã hẹn", "Chọn thời điểm" | `keep` | `keep`: đúng chuỗi trong DTO. `at`: như trên |

- `at` sớm hơn `base.effective_from` thì chặn và nêu lý do: bản đang có sẽ đè lên từ thời điểm đó. Bằng nhau thì cho.
- `now` khi bản gốc chưa hiệu lực thì `resolveEffectiveFrom` trả lỗi, kể cả khi giao diện đã ẩn lựa chọn này.
- Danh sách ghi rõ "Áp dụng từ dd/MM/yyyy HH:mm". Bản chưa hiệu lực có thêm nhãn "Chưa áp dụng", kèm câu "Trước thời điểm này hệ thống dùng bản cũ hơn hoặc lịch của phạm vi ưu tiên thấp hơn". Không ghi "Đang áp dụng" cho máy nào, vì màn không chạy bộ chọn lịch.

**Giao diện đã chốt**

- **Route** Hai phần tử `/sla` và `/lich-lam-viec`, `access: { permission: 'sla.manage' }`, `nav:sla` order 90, `nav:calendars` order 100.
- **SLA-01** gồm hai phần xếp dọc: bảng mức SLA và khối "Cấu hình theo khách hàng".
  - Bảng mức: tên, hai nhánh cam kết (phản hồi, xử lý, TAT), trạng thái, giờ cập nhật. Nhánh `null` hiện "Chưa khai". Mức ngừng dùng vẫn hiện, có nhãn. Tùy chọn cột `screenCode: 'SLA-01'`, bỏ `tableKey`, `allowedFilters: {}`. Tên mức luôn hiện.
  - Hộp tạo chỉ có tên và trạng thái. Lưu xong đóng hộp, báo "Đã tạo. Mở mức này để khai giờ cam kết". Không tự gửi `PUT` thứ hai.
  - Hộp sửa có tên, trạng thái và hai khối "Không thay linh kiện", "Có thay linh kiện". Ghi chú: đổi mức không ảnh hưởng ticket đã tạo (FR-M4-02).
  - Khối cấu hình: `CustomerField` rồi tới biểu mẫu. `is_default` hiện nhãn "Đang dùng mặc định, chưa lưu" và **cho lưu** dù chưa đổi ô nào. Cạnh ô phút hiện giá trị quy đổi ra giờ.
- **SLA-02** một bảng lịch: phạm vi, khách hàng, trạm, giờ ngày thường, thứ Bảy, Chủ nhật, số ngày lễ, thời điểm áp dụng, phiên bản. `screenCode: 'SLA-02'`, `tableKey: 'calendars'`, `allowedColumns` có tiền tố `calendars.`, `allowedFilters: {}`. Ngày lễ sửa trong hộp riêng, không có tùy chọn cột. Phạm vi luôn hiện.
  - Mỗi dòng có hai thao tác: "Sửa giờ làm" và "Ngày lễ". Dòng dùng `scopeKey` làm khóa React, không dùng `id`.
  - Tạo lịch cho ba phạm vi: khách hàng tại trạm, khách hàng, trạm. Lịch mặc định luôn có sẵn, chỉ sửa.
  - Đầu trang ghi thứ tự ưu tiên D50: khách hàng tại trạm → khách hàng → trạm → mặc định, hai lượt có trạm xét từ trạm của máy lên trạm gốc. Hộp tạo và hộp ngày lễ ghi: "Lịch này không lấy thêm ngày lễ của lịch khác" (`M4/calendars.service.ts:751–772`).
  - Hộp ngày lễ: danh sách theo ngày, ô lọc năm khi có từ hai năm trở lên, thêm, sửa, xóa dòng, tối đa 500. Ngày hiện `dd/MM/yyyy`, gửi `YYYY-MM-DD`, không đổi qua `Date` theo múi giờ trình duyệt.
- **Nhập giờ** dùng `TextInput` với `type="date"` như AD-05, và `type="time"`, `type="datetime-local"` (chưa có chỗ nào dùng trong kho). Số giờ nhập bằng ô chữ `inputMode="decimal"`, không dùng `NumberInput` (tự làm tròn, tự cắt). Ba số lẻ thì báo lỗi, không làm tròn.
- **Q4** Thiếu `customer.view`: không GET khách hàng, khối cấu hình và hai phạm vi có khách hàng bị khóa, hiện `common:missingPermission`. Vẫn tạo được lịch theo trạm, vẫn sửa được giờ và ngày lễ của lịch có khách hàng. Cột khách hàng hiện "Cần quyền customer.view để xem tên", không hiện id. Trạm ngoài danh sách được xem hiện "Trạm ngoài phạm vi được xem".
- **Tên khách hàng** trong bảng lịch lấy bằng `useGetCustomer` theo từng id khác nhau. Một tên lỗi thì chỉ ô đó hiện "Chưa tải được tên", không làm hỏng bảng.
- **Trùng** 409 có `details.field` là `scope` hoặc `name`: hiện câu riêng trong `sla.json` ("Phạm vi này đã có lịch", "Tên mức đã có") tại ô, không dùng câu chung của `CONFLICT`.

**Xung đột phiên bản** Dùng chung `StaleVersionPanel` cho cam kết, cấu hình, giờ làm và ngày lễ.

1. Gặp 409 `STALE_VERSION` (`isStaleVersionError` của `api/stale-version.ts`): giữ nguyên bản đang nhập, khóa nút lưu, hiện nút "Tải bản mới" trong hộp.
2. Bấm nút: đọc lại đúng nguồn (`listSlaLevels`, `getSlaConfig`, `listCalendars`). Lỗi thì cho thử lại GET. Tìm bản mới theo id mức, id khách hàng hoặc `scopeKey` của lịch.
3. Từ lúc gặp 409 đến khi chọn xong, các ô nhập chỉ đọc. Có bản mới thì hiện hai nút. "Ghép với bản mới" chạy hàm ghép bên dưới. "Bỏ phần tôi sửa, dùng bản mới" thay cả bản gốc lẫn bản đang nhập. Cả hai **không gửi lệnh ghi**, người dùng phải bấm Lưu lần nữa.
4. Sau khi thay bản gốc, `id`, `base_version` và thời điểm sớm nhất được chọn đều lấy theo bản mới. Lựa chọn thời điểm không còn hợp lệ thì đưa về `defaultEffectiveChoice` và báo cho người dùng.

**Quy tắc ghép** Xét từng đơn vị: mỗi ô của mức, của **từng nhánh cam kết** và của cấu hình, mỗi loại ngày trong lịch, mỗi ngày trong danh sách lễ (giá trị là tên hoặc "không có"). Đổi ngày X thành Y tính là xóa X và thêm Y.

| Của tôi so với bản gốc cũ | Bản mới so với bản gốc cũ | Kết quả |
|---|---|---|
| Không đổi | Bất kỳ | Lấy bản mới |
| Đổi | Không đổi, hoặc đổi giống tôi | Giữ của tôi |
| Đổi | Đổi khác tôi | **Xung đột**: hiện cả hai giá trị, người dùng chọn từng mục "Giữ của tôi" hoặc "Lấy bản mới". Chưa chọn hết thì khóa nút Lưu |

- Ngày lễ xung đột luôn hiện, kể cả khi đang lọc năm khác và kể cả dòng một bên đã xóa.
- Ghép cả đối tượng nhánh một lần là sai: người A sửa phản hồi, người B sửa TAT cùng nhánh thì TAT của B sẽ mất.
- `name`, `active` không có phiên bản ở máy chủ. Hai người cùng đổi tên mà không ai đụng giờ cam kết thì không có 409, người ghi sau thắng.

**Kiểm ngay trước khi ghi** Hàm gửi của mọi hộp và của khối cấu hình kiểm đủ các điều sau, thiếu một thì 0 lệnh ghi: thế hệ phạm vi đúng, `openSeq` đúng (khối cấu hình không có hộp nên bỏ điều này), đúng bản ghi đang mở (id mức, id khách hàng hoặc `scopeKey`), `readSettledQuery` của đúng khóa có dữ liệu. Sau đó vẫn gửi `base_version` đã chốt lúc mở (11-S2).

**Bảng trạng thái bất đồng bộ** Áp dụng cả các dòng chung.

| ID | Tình huống | Hành động bắt buộc |
|---|---|---|
| 11-S1 | Mở hộp sửa khi danh sách đang tải lại hoặc lỗi. Gọi lại callback của lượt mở trước. Nguồn chuyển sang đang tải, bị đánh dấu cũ hoặc lỗi ngay trước khi gửi | Chỉ dựng nháp khi `query.isSuccess && !query.isFetching` và `readSettledQuery` có đúng bản. Chốt bản gốc một lần. Trước khi gửi kiểm đủ các điều ở trên. Bị chặn thì có nút Tải lại trong hộp |
| 11-S2 | Tải nền mang về phiên bản mới khi đang sửa | Không đổi bản nháp, không đổi bản gốc. `base_version` gửi đi vẫn là của lúc mở hộp, để máy chủ trả 409. Lấy phiên bản từ cache lúc bấm lưu là ghi đè thầm lặng |
| 11-S3 | Đổi khách hàng A sang B, GET cấu hình A về sau, thành công hoặc lỗi | Chỉ hiện cấu hình của B. Dựng lại biểu mẫu theo khách hàng. Có thay đổi chưa lưu thì hỏi trước khi đổi |
| 11-S4 | Bấm lặp. 429 chờ khóa. Rời màn khi đang ghi | Một lệnh. Giữ nháp, mở lại nút. Rời màn thì vẫn làm mới đủ khóa |
| 11-S5 | Ghi xong, danh sách tải lại lỗi. Rời màn rồi quay lại | Giữ `awaiting_reload`, khóa thao tác ghi của đúng nguồn, báo "đã lưu, chưa tải lại được", chỉ thử lại GET. Xác nhận khi GET của đúng khóa có `dataUpdatedAt > writeCompletedAt`, kiểm cả lúc mount |
| 11-S6 | Đang chờ tải lại cấu hình của A, chọn B | B sửa và lưu được, vì khóa ghi theo từng khách hàng. Quay lại A thì xác nhận theo GET của A |
| 11-S7 | Đổi phạm vi hoặc rút quyền cùng user id khi lệnh đang chờ | `stale`: không báo, không ghi cache, đóng hộp |
| 11-S8 | GET danh sách mức, lịch hoặc cấu hình trả 403, 404 | Xóa đúng khóa khỏi cache, đóng hộp, cho thử lại. Dùng `useDeniedQuery` của 8A |

**Bảng tiêu chí đạt** Viết trước. Tên ca là `<ID>: <mô tả>`, lọc bằng cả dấu hai chấm. Ca `[Hồi quy]`, `[Bố cục]` không cần đỏ. Ca Vitest tạm bỏ **đúng một** điều kiện ở cột cuối, dán dòng `FAIL`, khôi phục rồi chạy xanh.

| ID | Ca và khẳng định | Tệp | Bỏ điều kiện → khẳng định phải đỏ |
|---|---|---|---|
| 11-F1 | `parseDecimal`: `"1.5"`, `"1,5"`, `"1000"`, `" 2 "` ra số. `""`, `"1.555"`, `"1e3"`, `"-1"`, `"1,5,0"` ra `null` | `sla-form.test.ts` | Dùng `Number()` trực tiếp → `"1e3"` ra số |
| 11-F2 | `buildLevelUpdate`: mỗi ca chỉ đổi một thứ (tên, trạng thái, nhánh không linh kiện, nhánh có linh kiện, chỉ ngưỡng về trống). Kiểm bằng `Object.hasOwn` rằng phần không đổi không có khóa. Ca chỉ đổi cách viết (`1,50`, tên thừa khoảng trắng) và ca ngưỡng gốc `null`, ô để trống hoặc chỉ có khoảng trắng đều ra `changed: false` | `sla-form.test.ts` | Luôn gửi `name` → ca đổi nhánh có khóa `name`. Luôn gửi hai nhánh → độ dài `commitments` là 2. So chuỗi thô → ca cách viết ra `changed: true`. Coi ô trống khác `null` → ca ngưỡng ra `changed: true` |
| 11-F3 | Hai nhánh ở phiên bản khác nhau (3 và 7) và một nhánh chưa khai: `base_version` đúng nhánh, `null` khi chưa khai | `sla-form.test.ts` | Lấy `without_part.version` cho cả hai → nhánh kia sai |
| 11-F4 | Bốn dòng của quy tắc "Nhánh cam kết". Biên giờ 0, 0.01, 1000, 1000.01. Biên phút 0, 1, 60000, 60001 và số lẻ | `sla-form.test.ts` | Bỏ nhánh "bốn ô trống" → báo lỗi ở mức chưa khai |
| 11-F5 | `buildConfigUpdate`: mặc định chưa lưu gửi `base_version: null` và `changed: true` dù không đổi ô. Đã lưu, không đổi thì `changed: false`. Biên giờ chạy máy 24 và 24.01 | `sla-form.test.ts` | Bỏ xét `is_default` → `changed` sai |
| 11-F6 | `mergeLevelDraft`, mỗi ca một tình huống. (1) Tôi đổi phản hồi, người khác đổi TAT **cùng nhánh** → có cả hai, 0 xung đột. (2) Tôi đổi giờ, người khác đổi tên → có cả hai. (3) Cùng đổi một ô khác nhau → 1 xung đột đúng `path`, `mine`, `theirs`. (4) Cùng đổi giống nhau → 0 xung đột. (5) Nhánh gốc chưa khai, cả hai cùng khai khác nhau. `mergeConfigDraft` có ca (1) và (3) | `sla-form.test.ts` | Ghép cả nhánh một lần → ca 1 mất TAT. Trả nguyên bản của tôi → ca 2 còn tên cũ. Bỏ xét bản mới có đổi → ca 3 ra 0 xung đột |
| 11-F7 | `resolveEffectiveFrom` cho mọi ô của bảng thời điểm, `now` truyền vào cố định. Bản gốc có giây lẻ (`…T08:00:30+07:00`): `keep` ra đúng chuỗi, `at` cùng phút đó bị chặn, phút kế tiếp được. `at` đúng bằng bản gốc không có giây lẻ được nhận. `defaultEffectiveChoice` ra `now` khi đang hiệu lực, `keep` khi chưa | `calendar-form.test.ts` | Bỏ so với `base.effective_from` → `at` sớm hơn được nhận. `now` không xét bản chưa hiệu lực → ra `ok: true`. Luôn trả `now` → ca mặc định của bản chưa hiệu lực đỏ |
| 11-F8 | `buildCalendarCreate`: đối tượng trả về không có khóa `timezone`, `holidays` (kiểm `Object.hasOwn` trước khi gọi client), có đủ `customer_id`, `station_id`. `buildCalendarUpdate`: đối tượng không có khóa `holidays`, `customer_id`, `station_id`, `timezone`. Chọn `keep` rồi đổi giờ: có `effective_from` đúng chuỗi cũ. Ngày nghỉ gửi cả cặp `null` dù ô giờ còn chữ. Giờ kết thúc bằng hoặc sớm hơn giờ bắt đầu, thiếu một nửa cặp: lỗi đúng ô. `changed` cho ba ca: chỉ đổi thời điểm (`true`), giữ mốc và đổi giờ (`true`), không đổi gì (`false`). `mergeHoursDraft`: tôi đổi thứ Bảy, người khác đổi ngày thường → có cả hai | `calendar-form.test.ts` | `buildCalendarCreate` trả kết quả đã `parse` → có khóa `timezone`. Gửi `holidays: []` ở sửa lịch → có khóa. Bỏ xét `saturdayOff` → còn giờ. Bỏ `effective_from` ở `keep` → thiếu khóa. Chỉ so giờ khi tính `changed` → ca chỉ đổi thời điểm ra `false` |
| 11-F9 | `buildHolidaysUpdate`: `calendar_id` và `base_version` từ cùng bản gốc, dòng chỉ có `date`, `name`. Xóa hết dòng gửi `holidays: []`. Trùng ngày báo ở **dòng sau**. Ngày 31/02 bị chặn. Dòng 1 sai ngày và dòng 3 trống tên cùng lúc: đủ **cả hai** lỗi. 500 dòng được, 501 dòng bị chặn | `calendar-form.test.ts` | Gửi nguyên `HolidayDto` → `safeParse` hỏng. Chỉ lấy lỗi đầu → thiếu lỗi dòng 3. Bỏ khóa khi mảng rỗng → ca xóa hết đỏ |
| 11-F10 | `mergeHolidays`. (1) Tôi thêm X, đổi tên Y, xóa Z, người khác thêm W → có X, Y tên mới, W, không có Z, 0 xung đột. (2) Tôi xóa X, người khác đổi tên X. (3) Cùng thêm X khác tên. (4) Tôi chuyển X sang Y, người khác vừa thêm Y khác tên. Ca 2–4 mỗi ca đúng 1 xung đột đúng ngày, không có ngày trùng | `calendar-form.test.ts` | Trả nguyên danh sách của tôi → ca 1 mất W. Bỏ xét bản mới có đổi → ca 2–4 ra 0 xung đột |
| 11-C1 | URL, phương thức, CSRF, `signal` của tám hàm mới và **JSON thật gửi đi**: tạo lịch có `timezone`, `holidays: []`, sửa lịch có `timezone`, không có `holidays`. `PUT` giữ `false`, `null`. Hai phần tử cùng `with_part` bị `parse` chặn, 0 yêu cầu | `api-client/test/sla.test.ts` | Bỏ `base_version: null` khỏi body sau `parse` → thiếu khóa. Bỏ `parse` ở `updateSlaLevel` → ca trùng `with_part` gửi đi |
| 11-W1 | Mỗi lệnh ghi truyền đúng `lockId`, quyền, thế hệ, khóa hủy, khóa làm mới (kỳ vọng viết thẳng trong ca) và không đọc lại phiên. Chỉ lệnh ghi mức làm mới `equipment`. Đổi thế hệ sau `await` lõi trả `stale` | `queries/sla.test.tsx` | Bỏ `['equipment']` ở mức → đỏ. Bỏ so thế hệ sau lõi → trả `succeeded` |
| 11-1 | Có `sla.manage` mở được hai màn và hai mục menu. Thiếu quyền: không có menu, không mở được route, 0 GET `/sla/*`. COORD gọi thẳng `GET` và `PUT` của mức, cấu hình, lịch, ngày lễ đều 403, dữ liệu không đổi `[Hồi quy]` | Vitest qua `managementRoutes`, e2e đếm GET, `apiCall` | Đổi `access` của một route thành `{ anyAuthenticated: true }` → vai thiếu quyền thấy menu và mở được |
| 11-2 | Bốn mức khởi tạo hiện "Chưa khai" ở cả hai nhánh. Tạo mức, mở lại khai hai nhánh giờ khác nhau, tải lại đúng. Sửa một nhánh thì nhánh kia giữ nguyên cả `version`. Ngừng dùng rồi dùng lại | `LevelFormModal.test.tsx`, e2e | Đảo `with_part` khi dựng nháp → hai nhánh đổi chỗ |
| 11-3 | Lưu khi không đổi gì: nút khóa, 0 PUT. `[Hồi quy]` Gọi thẳng PUT cùng giá trị: `version` không tăng. Gọi thẳng PUT hai phần tử cùng `with_part`, giờ 0, 1000.01, ba số lẻ: 400, dữ liệu không đổi | `LevelFormModal.test.tsx`, `apiCall` | Bỏ xét `changed` → nút bấm được |
| 11-4 | Tên trùng khác hoa thường: câu riêng tại ô tên, giữ nháp, sửa rồi lưu được | `LevelFormModal.test.tsx` vi/en, e2e | Dùng câu chung của `CONFLICT` → sai câu |
| 11-5 | Khách hàng chưa lưu cấu hình hiện 30 phút, 180 phút, không trừ tạm dừng, 13 giờ. Lưu ngay được, `rule_version` thành 1, nhãn mặc định mất. Sửa lần nữa thành 2 | `CustomerConfigPanel.test.tsx`, e2e | Khóa lưu khi `!dirty` mà không xét `is_default` → không lưu được |
| 11-6 | `[Hồi quy]` Lịch mặc định trên màn: ngày thường 08:30–18:00, thứ Bảy 08:30–12:00, Chủ nhật nghỉ. Ba phạm vi tạo mới gửi đúng cặp id, phạm vi không dùng là `null`. Tạo trùng: câu riêng tại phạm vi. Lịch mặc định không có trong lựa chọn tạo | `CalendarFormModal.test.tsx`, e2e | Đổi phạm vi từ "khách hàng tại trạm" sang "trạm" mà giữ `customer_id` → body còn id |
| 11-7 | Trên màn: thêm hai ngày lễ, đổi tên một, xóa một, xóa nốt dòng cuối, mỗi bước tải lại đúng tập ngày và tên. Lịch có hai ngày lễ: sửa giờ, tải lại còn đủ hai ngày. Sau đó sửa ngày lễ, giờ mới vẫn giữ. Lần ghi sau dùng `id` và `version` mới | e2e `expectExactIdSet` theo ngày, `CalendarsPage.test.tsx` | Giữ `id` của lần mở trước → `calendar_id` cũ trong body |
| 11-8 | Lịch hẹn áp dụng sau một tháng: mở hộp thấy sẵn "Giữ thời điểm đã hẹn", không có "Áp dụng ngay", nhãn "Chưa áp dụng" hiện. Chỉ đổi giờ thì nút Lưu mở, body đúng chuỗi cũ. GET lại `effective_from` không đổi, `version` tăng 1 | `CalendarFormModal.test.tsx` giờ giả, e2e | Khởi tạo lựa chọn bằng `{ mode: 'now' }` → không thấy "Giữ thời điểm đã hẹn" được chọn |
| 11-9 | Chạy trình duyệt ở múi giờ `America/New_York`: thời điểm hiện và gửi đều theo +07:00, ngày lễ 01/01 không lệch ngày | e2e `timezoneId` | Dựng bằng `new Date(local)` → lệch giờ |
| 11-10 | Ô lọc năm đang chọn 2027, sửa một dòng rồi lưu: body vẫn có ngày lễ 2026 | `HolidaysModal.test.tsx` | Gửi các dòng đang hiện → mất 2026 |
| 11-11 | Hai phiên cùng mở, phiên sau nhận 409 ở cả bốn nguồn: cam kết, cấu hình, giờ làm, ngày lễ. Mỗi mục dưới đây là một ca. (1) Giữ nháp, khóa Lưu, 0 PUT tự gửi. (2) "Ghép với bản mới", bấm Lưu: body có cả thay đổi không giao nhau của hai người, `id` và `base_version` của bản mới. (3) Có xung đột: khóa Lưu đến khi chọn hết, chọn "Giữ của tôi" và "Lấy bản mới" đều ra đúng body. (4) "Bỏ phần tôi sửa": ô nhập theo bản mới, 0 PUT. (5) GET sau 409 lỗi: còn nháp, Lưu vẫn khóa, thử lại GET được. (6) Bản mới hẹn muộn hơn thời điểm đang chọn: về mặc định và có báo | Vitest từng hộp cho ca 1–5, hộp giờ làm và ngày lễ cho ca 6, e2e hai phiên cho cam kết và ngày lễ | Ca 1: tự lưu sau khi tải bản mới → có PUT thứ hai. Ca 2: không thay `id` lịch → body còn `id` cũ. Ca 3: bỏ khóa Lưu khi còn xung đột → nút Lưu bấm được. Ca 4: chỉ thay bản gốc → ô còn giá trị cũ. Ca 5: bỏ khóa Lưu khi chưa có bản mới → nút Lưu bấm được (kiểm trạng thái nút, không đếm PUT vì `readSettledQuery` cũng chặn). Ca 6: giữ lựa chọn cũ → thời điểm sớm hơn vẫn được chọn |
| 11-12 | Có `sla.manage`, thiếu `customer.view`. (1) SLA-01: khối cấu hình khóa, nêu đúng quyền, **không dựng** `CustomerField`, bảng mức vẫn sửa được. (2) SLA-02: hai phạm vi có khách hàng bị khóa, `useGetCustomer` được gọi với `enabled = false`, tạo được lịch theo trạm. (3) Sửa giờ và ngày lễ một lịch của khách hàng rồi GET lại còn nguyên phạm vi. (4) E2E hai màn: 0 GET `/customers` và `/customers/:id` | `CustomerConfigPanel.test.tsx` và `CalendarsPage.test.tsx` giả lập `CustomerField`, `useGetCustomer`, e2e đếm GET | Ca 1: bỏ điều kiện quyền quanh `CustomerField` → có lần dựng. Ca 2: truyền `enabled = true` → sai tham số |
| 11-19 | Nguồn tham chiếu, câu thông báo của ca 1, 2, 4 kiểm cả vi và en. (1) Một tên khách hàng trả lỗi: chỉ ô đó hiện "Chưa tải được tên", các dòng khác và nút sửa vẫn dùng được. (2) Trạm ngoài danh sách được xem hiện câu riêng, không hiện id. (3) Cấu hình đang có sửa hợp lệ và nút Lưu mở được, phím Enter trong ô tìm của `CustomerField` có `defaultPrevented` là `true`, e2e bấm Enter thật: 0 PUT. (4) Lỗi tải trạm: khóa ô trạm, có nút thử lại trong hộp | `CalendarsPage.test.tsx`, `CustomerConfigPanel.test.tsx` | Ca 1: gộp lỗi tên vào lỗi bảng → mất bảng. Ca 2: hiện id khi không tìm thấy → thấy id. Ca 3 là `[Hồi quy]`, dùng `CustomerField` thật (đối chứng nằm ở 10-9). Ca 4: để ô trạm mở khi GET lỗi → ô bấm được |
| 11-13 | Lỗi máy chủ, vi/en, giữ nháp, không có `message` hay số phiên bản. (1) Chỉ gửi nhánh **có** linh kiện, 400 với `details.issues` ở `commitments.0.tat_hours` → lỗi **đúng ô** TAT của nhánh có linh kiện. (2) Đang lọc năm 2027, 400 ở hai chỉ số thuộc hai năm → đủ hai lỗi đúng dòng, bộ lọc chuyển để thấy dòng lỗi. (3) Đường dẫn lạ, 404, 429 chờ khóa → thông báo chung | Vitest từng hộp | Ca 1: ánh xạ chỉ số 0 cố định vào nhánh không linh kiện → sai ô. Ca 2: ánh xạ theo dòng đang hiện → sai dòng |
| 11-14 | Lưu cột của hai màn rồi tải lại. `filters_json` rỗng. `columns_json` của SLA-02 bằng đúng tập khác rỗng đã chọn, mọi tên có tiền tố `calendars.`, tải lại màn hiện đúng các cột đó | Vitest, e2e | Bỏ `tableKey` → `columns_json` không còn bằng tập đã chọn |
| 11-15 | Nhật ký có đúng thực thể `sla_level`, `sla_commitment`, `sla_config`, `work_calendar` sau mỗi loại ghi `[Hồi quy]` | `apiCall` | – |
| 11-16 | 11-S1 đến 11-S8, mỗi hành vi một ca (`11-16.1:`…), phản hồi điều khiển bằng `createDeferred`. Đối chứng ở bảng dưới | Vitest từng màn | Bảng dưới |
| 11-17 | `[Hồi quy]` Màn mẫu `/sla` của bản mẫu còn chạy sau khi đổi `useListSlaLevels` | `e2e/trang-mau.spec.ts` | – |
| 11-18 | `[Bố cục]` Hai màn, hộp sửa mức, cấu hình, hộp giờ làm, hộp ngày lễ 30 dòng, khối xung đột. Bốn khổ không tràn, thấy ô cuối và nút lưu sau khi cuộn. Hai khổ điện thoại đo vùng bấm và cỡ chữ mọi ô nhập, gồm nút xóa dòng | e2e | – |

**Dựng đối chứng cho 11-16**

| Ca | Dữ liệu dựng | Bỏ → đỏ |
|---|---|---|
| S1, lấy cache cũ | Cache đã xong từ trước nhưng quá hạn. Mở hộp, giữ GET mới. Ở lần dựng đầu cache còn `idle` nên `readSettledQuery` vẫn trả dữ liệu cũ (như 08-S1a) | Bỏ `!query.isFetching` → nháp có tên cũ |
| S1, callback lượt trước | Mở A, giữ callback gửi, đóng, mở lại **cùng A**, cache hợp lệ, gọi callback cũ. Làm cho hộp mức và hộp giờ làm | Bỏ so `openSeq` → 1 lần gọi hook ghi |
| S1, nguồn đổi trước khi gửi | Ba ca riêng: đánh dấu cũ bằng `invalidateQueries({ refetchType: 'none' })`, GET đang tải lại, GET tải lại vừa lỗi. Giữ callback gửi lấy trước khi nguồn đổi, thế hệ, `openSeq` và bản ghi vẫn đúng, rồi gọi callback | Bỏ `readSettledQuery` ở hàm gửi → 1 lần gọi hook ghi ở cả ba ca |
| S1, đổi khách hàng trước khi gửi | Khối cấu hình của A đủ điều kiện lưu, giữ callback gửi. Chọn B, cả A và B đều có cache hợp lệ. Gọi callback của A. Khối cấu hình không có `openSeq`, bản ghi đang mở là id khách hàng | Bỏ so id khách hàng ở hàm gửi → 1 lần gọi hook ghi |
| S1, đổi thế hệ trước khi gửi | Hộp mức đủ điều kiện lưu, giữ callback, đổi giá trị `getScopeGeneration()` mà không dựng lại màn, cache vẫn hợp lệ. Giả lập hook ghi và đếm số lần gọi | Bỏ so thế hệ ở hàm gửi → 1 lần gọi hook ghi |
| S2 | Mở hộp ở phiên bản 3, `setQueryData` phiên bản 4, bấm lưu | Lấy `base_version` từ cache → body là 4 |
| S3, khóa truy vấn | Chọn A, trả A, chọn B. Đếm đúng một GET của B, biểu mẫu theo B | Bỏ id khách hàng khỏi khóa → 0 GET của B |
| S3, A về muộn `[Hồi quy]` | Chọn A, giữ GET A, chọn B, trả B, rồi trả A bằng dữ liệu và bằng lỗi. Màn vẫn là B | – |
| S3, chưa lưu | Sửa cấu hình A rồi chọn B: có hỏi. Chọn ở lại thì còn nháp A | Bỏ bước hỏi → nháp mất ngay |
| S4, gửi lặp | Giả lập hook có lệnh chưa xong, gửi biểu mẫu hai lần, đếm số lần gọi hook | Bỏ chặn gửi lặp ở giao diện → 2 lần |
| S4, rời màn | Giữ PUT, gỡ màn, trả PUT thành công. Khóa mức, lịch, nhật ký bị đánh dấu cũ | Chuyển làm mới sang callback của màn → khóa không bị đánh dấu |
| S5, mốc thời gian | Cache thành công, `idle`, không bị đánh dấu cũ, `dataUpdatedAt <= writeCompletedAt` | Bỏ so mốc → thoát pha chờ sớm |
| S5, GET sau ghi lỗi | PUT xong, GET trả lỗi, có câu "đã lưu, chưa tải lại được". Bấm thử lại: số GET tăng đúng 1, PUT vẫn 1 | Nối nút thử lại vào hàm lưu → số GET không tăng (lõi trả `busy`, nên không lấy PUT thứ hai làm bằng chứng) |
| S5, quay lại màn | Đang `awaiting_reload`, gỡ màn, dựng lại, GET mới xong → thao tác mở lại | Chỉ xác nhận trong hàm lưu → vẫn khóa |
| S6 | Ghi A, giữ GET sau ghi của A, chọn B, bấm lưu B | Dùng một `lockId` chung → B trả `busy`, 0 PUT |
| S7, màn | Giả lập hook ghi trả `{ status: 'error' }` **sau khi** đổi thế hệ. Màn không báo lỗi, hộp đã đóng | Bỏ so thế hệ ở màn → hiện lỗi cũ |
| S7, hook | Do 11-W1 kiểm | – |
| S8 | Sáu ca riêng: mức, lịch và cấu hình, mỗi nguồn trả 403 và 404, đều sau khi đã có dữ liệu và hộp đang mở. Kiểm riêng `getQueryData` và DOM | Bỏ xóa cache ở từng nguồn → `getQueryData` còn dữ liệu |

**Bẫy**

- Các bẫy chung ở Task 8A cũng áp dụng: `expectSafe`, kỳ vọng viết thẳng, mỗi ca một điều kiện chặn, nút thử lại nằm trong hộp, `type="button"`, `Badge` dùng `component="span"`, khóa đếm `_one`, `_other`.
- `CustomerField` nằm trong biểu mẫu: Enter ở ô tìm không được gửi biểu mẫu cấu hình.
- Đường dẫn lỗi của máy chủ là `commitments.<chỉ số trong mảng đã gửi>`. Khi chỉ gửi một nhánh, chỉ số 0 có thể là nhánh có thay linh kiện. Ánh xạ theo mảng đã gửi, không theo vị trí trên màn. Ngày lễ cũng vậy.
- Ghép xung đột trên chữ đang nhập thì `1,5` và `1.5` thành hai giá trị khác nhau. Dùng phép so sau chuẩn hóa.
- Trạng thái "Chưa áp dụng" tính lại mỗi lần dựng màn, không lưu trong state.
- Không tự gán mức A–D theo ví dụ hợp đồng, không tự thêm ngày lễ quốc gia (mục 16.2 còn mở). Không thêm luật "phản hồi ≤ xử lý ≤ TAT", vì đặc tả không có.
- Không viết lại bộ chọn lịch ở web, không tính trước lịch nào áp cho máy nào.
- Tệp `*.test.ts` chạy không có DOM. Ca giờ giả dùng `vi.setSystemTime`, trả lại giờ thật sau mỗi ca.
- Mức SLA đã ngừng vẫn gắn với máy cũ, nhưng không gán mới được (422 `SLA_LEVEL_INVALID`). Ghi câu nhắc này trong hộp sửa khi tắt trạng thái.

**Các bước** Làm theo thứ tự. Mỗi bước: viết ca, chạy đỏ, viết mã, chạy xanh, commit, push.

1. Client: tám hàm, export, `sla.test.ts`. Ca 11-C1.
2. `sla-form.ts`, `calendar-form.ts`. Ca 11-F1 đến 11-F10.
3. `queries/sla.ts`: đổi `useListSlaLevels` sang `useScopedQuery`, giữ chữ ký, thêm hook. Ca 11-W1, 11-17.
4. SLA-01: trang, hộp mức, khối cấu hình, `StaleVersionPanel`. `routes/management/sla.tsx` **chỉ đăng ký `/sla`**. Phần SLA-01 của 11-1, ca 11-2 đến 11-5, phần cam kết và cấu hình của 11-11 đến 11-16, 11-18, ca 3 của 11-19. E2E của SLA-01: mức và cam kết, cấu hình khách hàng, hai phiên cho cam kết, quyền, bố cục. Đối chứng đỏ, `pnpm check:test-safety`, lệnh B, ảnh SLA-01, mở **PR SLA-01** ghi `Refs #98`.
5. Sau khi PR SLA-01 gộp, tạo nhánh mới từ `dev`. SLA-02: thêm route `/lich-lam-viec`, trang lịch, hộp giờ làm, `EffectiveFromField`. Phần SLA-02 của 11-1, 11-14, phần giờ làm của 11-9, 11-12, ca 1, 2, 4 của 11-19, ca 11-6, 11-8.
6. Hộp ngày lễ. Ca 11-7, 11-10, phần ngày lễ của 11-9, 11-12, phần lịch và ngày lễ của 11-11, 11-13, 11-15, 11-16.
7. E2E của SLA-02: lịch và ngày lễ, hai phiên cho ngày lễ, quyền, phần SLA-02 của 11-18. Đối chứng đỏ, `pnpm check:test-safety`, lệnh B, ảnh SLA-02, mở **PR SLA-02** ghi `Closes #98`.

**Kiểm tra xong** Trong lúc làm chỉ chạy tệp liên quan: `pnpm --filter @vpm/web exec vitest run <tệp> -t "<ID>:"`, `pnpm --filter @vpm/api-client exec vitest run test/sla.test.ts`, `pnpm --filter @vpm/web e2e:real sla.spec.ts`. Trước khi mở PR chạy B và `pnpm check:test-safety`. PR có bảng `ID | tệp:dòng ca | điều kiện đã bỏ (tệp:dòng) | dòng FAIL thật`.

**Chủ dự án duyệt cùng kế hoạch** Đặc tả chưa nói, kế hoạch chọn mặc định an toàn. Đổi ý thì sửa trước khi giao.

1. Không cho áp dụng sớm hơn mốc của bản đang có, vì bản đó sẽ đè lại bản sửa.
2. Chấp nhận giới hạn khi lịch sử không tăng dần theo thời điểm, không bổ sung API ở task này.
3. Hai người sửa cùng một ô hoặc cùng một ngày lễ: người lưu sau phải chọn từng mục.
4. Tên và trạng thái mức SLA: người ghi sau thắng, theo API hiện có.

**Ảnh** Bảng mức và hai nhánh cam kết, cấu hình mặc định chưa lưu, bảng lịch có một lịch chưa áp dụng, hộp ngày lễ, khối xung đột phiên bản. Hai khổ 1440×900 và 390×844, đủ vi/en.

### Task 12 – EQ-01 danh sách, bộ lọc và tra nhanh thiết bị

**Phức tạp.** FR-M3-02, FR-M3-06, mục 5.3.1, D3, D37, D46–D48, Q4, Q5. Mọi phần phải có trước đã gộp vào `dev`: Task 6, 7K, 8A, 10A (#163), 10B (#168), lọc trạm gồm trạm con (#165 cho issue #164), phiên bản thiết bị (#167), SLA-01 (#162). **Không cần gì của SLA-02**, làm trước hay sau SLA-02 đều được. Một PR. Màn này chỉ đọc, lệnh ghi duy nhất là lưu tùy chọn cột và lọc (hook của Task 6).

**Đã đối chiếu** `dev` tại `a1c88f8` (24/12/2026). `M3/` là `apps/api/src/modules/m3-equipment/`. Đường dẫn khác theo Ràng buộc chung.

#### 1. Đọc trước

- K1–K10, dòng EQ-01 của bảng route, Q4, Q5, Quy ước tệp cho Task 6–14 (cả bảng trạng thái chung và helper), hợp đồng `useListPreferences`, `ListPreferences`, `useListView` ở Task 6.
- `docs/thiet-ke/giao-dien/khung-crud.md` mục 3.1, 3.2, 3.6.
- Đặc tả mục 5.3 (FR-M3-02, 06), 5.3.1, D3, D37, D46–D48.
- Màn mẫu gần nhất: `pages/customers/CustomersPage.tsx` (khởi tạo lọc dòng 87–98, `useListView`, nguồn khi chưa khởi tạo dòng 54–65 và 123–131, phân trang) và ca kiểm `CustomersPage.test.tsx`.

#### 2. Hiện trạng

**Đã có, dùng lại**

| Thứ | Chỗ | Ghi chú |
|---|---|---|
| `listEquipment`, `equipmentKeys.listEquipment`, `useListEquipment(query?, enabled?)` | `client/endpoints/equipment.ts:4–32`, `queries/equipment.ts:7–23` | Hook **không** kiểm quyền, chỉ kiểm `userId`. Màn tự truyền `enabled`. Đang dùng ở `pages/samples/EquipmentPage.tsx:41` và `pages/tickets/TicketCreatePage.tsx:144` (bản mẫu) |
| `useListPreferences`, `useListView`, kiểu `ListFilters` | `queries/preferences.ts:9,211–386,388–425` | `useListView` đã nhận `'EQ-01'` |
| `ListPreferences` | `components/ListPreferences.tsx:16–21` | |
| `useScopedQuery`, `useSessionReady` | `queries/scoped-query.ts:25`, `session/useSessionReady.ts:41` | Dùng cho hook tra nhanh mới |
| `useDeniedQuery`, `toSourceState`, `SourceState` | `pages/users/useDeniedQuery.ts:14,44,52` | |
| `SourceError`, `missingPermissionText(t, permission)` | `pages/users/SourceError.tsx:13`, `pages/users/user-helpers.ts:62` | Nhãn quyền nằm ở `users:permissions.*`, đủ cả `customer.view`, `sla.manage` |
| `ListStates`, `ResponsiveRecords`, `AdminAlert` | `components/admin/` | |
| `useListStations`, `useListCatalog`, `orgKeys.listStations` | `queries/org.ts:26,56,19` | `useListCatalog` có khóa `['org', 'listCatalog', userId, group, query ?? null]`, không có hàm dựng khóa |
| `useListBranches(customerId, enabled?)`, `customersKeys.listBranches` | `queries/customers.ts:120,77` | **Không** tự kiểm quyền, màn phải truyền `enabled` theo `customer.view` |
| `useListSlaLevels(enabled?)`, `slaKeys.listSlaLevels` | `queries/sla.ts:59,53` | Tự kiểm `sla.manage` và thế hệ. Trả cả mức đã ngừng (`active: false`). Truy vấn bị tắt vẫn trả bản trong cache |
| `CustomerPicker` | `components/CustomerPicker.tsx:28–41` | `CustomerPickerProps`: `value: number \| null`, `onChange: (value: number \| null) => void`, `fallbackLabel?: string \| null`, `clearable?`, `required?`, `disabled?`, `sourcesEnabled?: boolean`, `error?: string \| null`, `label?: string`, `labels?: Partial<CustomerPickerLabels>`. Tự kiểm `customer.view`, tự hiện câu thiếu quyền, tự khóa, tự hiện lỗi nguồn kèm nút thử lại. Có `clearable` thì có nút "Bỏ chọn khách hàng", nút này cũng khóa khi thiếu quyền |
| `customers:picker.*`, `customers:list.pagination.*` | `i18n/{vi,en}/customers.json` | `CustomerPicker` tự dùng, Task 12 không sửa |
| `formatUserDateTime(iso, fallback)` | `pages/users/user-helpers.ts:4` | Ngày thuần thì **không** dùng `formatVnDate` của `pages/tickets/format.ts`, xem bảng chỗ lệch ở mục 3 |
| Trợ giúp Vitest của Task 10 | `test/helpers/customers.tsx` | `NOT_HANDLED`, `apiError`, `choose`, `pageShows`, `queryIs`, `settle`, `refetchInBackground`, kiểu `Captured`, `CustomerHandler`. Không sửa tệp này |
| Trợ giúp e2e | `e2e/real/{users,customers,teams,audit}.fixture.ts` | `trackGets`, `pickOption`, `safely`, `VIEWPORTS`, `readJson`, `createCustomer`, `createBranch` (bản đã bọc lỗi của `customers.fixture.ts`), `createFourLevelStationTree`, `buildMinimalTextXlsx`. Không sửa các tệp này |
| `LOOKUP_MAX_ITEMS`, `isInUseStatus`, các kiểu thiết bị | `packages/shared/src/{equipment.ts,schemas/equipment.ts}` | |
| Khóa menu `nav:equipment` ở vi và en | `i18n/{vi,en}/nav.json:16` | Không sửa `nav.json` |

Không còn phần nào phải giả định. Task 12 không sửa API.

#### 3. Hợp đồng máy chủ đã kiểm

| Hợp đồng | Chỗ |
|---|---|
| `GET /equipment`, `/lookup`, `/export` cần `equipment.view`. Tuyến tĩnh khai trước `:id` | `M3/equipment.controller.ts:74–109,147–154` |
| Danh sách nhận đúng 13 bộ lọc và `page`, `page_size` | `packages/shared/src/schemas/equipment.ts:89–103` |
| Bộ lọc chữ được `NFC` rồi `trim`, tối đa 200 ký tự, trống thành bỏ lọc. ID phải là số nguyên dương 32-bit. Cờ chỉ nhận `true`, `false` | cùng tệp `:63–85` |
| `serial_no`, `terminal_no`, `contract_no` khớp **một phần**, không phân biệt hoa thường | `M3/equipment.service.ts:224–232,290–293` |
| `equipment_line` suy từ `parent_code` của mã model, tính cả mã đã ngừng. Dòng không có model nào thì trả `total: 0` | `M3/equipment.service.ts:400–409` |
| `station_id` nhận một id, trả máy của trạm đó **và mọi trạm con, cháu** trong phạm vi người xem. Trạm ngoài phạm vi hoặc không có thì 0 dòng, không báo lỗi. Danh sách và xuất Excel dùng chung | `M3/equipment.service.ts:206–211,243–246,333,420`, ca kiểm `apps/api/test/m3/equipment-scope.e2e.test.ts:519–630` |
| Phạm vi trạm áp vào cả `COUNT` lẫn `SELECT`, thứ tự `serial_no, id` | `M3/equipment.service.ts:220–222,421–446` |
| Giá chỉ có khóa trong DTO khi phiên không phải `APP` và có `equipment.view_sensitive` | `M3/equipment.service.ts:97–99`, `M3/equipment-dto.ts:87–92` |
| `EquipmentListItemDto` có `version: number` bắt buộc (#167), `LookupItem` không có. EQ-01 không hiện và không dùng `version`, nhưng dữ liệu giả phải có | `schemas/equipment.ts:225`, `M3/equipment-dto.ts:82` |
| Tra nhanh: `no_type` 1 là S/N, 2 là Terminal No. So khớp chính xác sau `normalizeText` (NFC, cắt khoảng trắng, bỏ dấu nháy đơn ở đầu). Mã trống trả `KHONG_TIM_THAY`. Mã dài hơn 200 trả 400 | `schemas/equipment.ts:107–121`, `packages/shared/src/text.ts:1–7`, `M3/equipment-lookup.service.ts:40–70` |
| Tra nhanh áp phạm vi trạm **trước** khi đếm, nên số kết quả phụ thuộc người tra. Tối đa 50 dòng, không cho biết còn nữa hay không | `M3/equipment-lookup.service.ts:68–85,109–118` |
| `LookupItem` có đúng 12 trường, không có giá, BIOS, `equipment_line` | `schemas/equipment.ts:259–272`, `M3/equipment-dto.ts:109–132` |
| `serial_no` là duy nhất, `terminal_no` thì không. **`NHIEU_KET_QUA` chỉ xảy ra với `no_type = 2`** | `M3/schema.ts:45–46,90,109` |
| `GET /sla/levels` cần `sla.manage`, trả mọi mức kể cả đã ngừng, thứ tự theo `id` | `apps/api/src/modules/m4-sla-config/sla-levels.service.ts` (hàm `list`) |
| `GET /catalog/:group` chỉ cần đăng nhập, `include_inactive=true` không cần thêm quyền | `apps/api/src/modules/m1-platform/catalog.controller.ts:19–25` |
| `GET /stations` cho người nội bộ, đã gồm trạm con đệ quy | `apps/api/src/modules/m1-platform/stations.service.ts:60–99` |
| `exportEquipmentQuerySchema` là schema danh sách bỏ `page`, `page_size` | `M3/equipment-export.service.ts:22–25` |

**Chỗ lệch giữa yêu cầu cũ của Task 12 và mã**

| Yêu cầu cũ | Mã thật | Xử lý trong bản này |
|---|---|---|
| Kiểm quyền trước khi bật truy vấn (Q4) | `useListEquipment` chỉ kiểm `userId` | **Giữ nguyên hook**. `TicketCreatePage.test.tsx:17–19,139–143` giả phiên chỉ có `me, status, roles`, đổi hook sang `useSessionReady` thì tệp đó vỡ. Màn EQ-01 truyền `enabled` theo quyền |
| `EquipmentLookup` chỉ có prop `onOpen?` | Cần nhãn danh mục. Nếu tự đọc thì có hai bộ `useDeniedQuery` cho cùng khóa, thử lại ở màn không mở khóa được bản trong khối tra | Thêm prop bắt buộc `catalogs`. `onOpen?` giữ nguyên |
| Kiểm bốn kết quả tra nhanh, không nói loại mã | S/N không thể trùng | Ca `NHIEU_KET_QUA` dựng bằng Terminal No. |
| Khởi tạo lọc như CU-01 | CU-01 không có nguồn danh mục. EQ-01 cần bốn nhóm danh mục mới kiểm được mã đã lưu. Một nhóm lỗi thì `prefs.isPending` không bao giờ tắt (`queries/preferences.ts:379`) | Thêm nhánh "danh mục lỗi thì bắt đầu bằng lọc rỗng", như `UsersTab.tsx:196–209` |
| Hiện ngày bảo hành bằng `formatVnDate` | Hàm nằm trong `pages/tickets/format.ts`. `apps/web/test/build-no-mock.test.ts:179–197` cấm mọi mô-đun của `src/pages/tickets/` trong bản thường, nên nhập hàm này thì `test:build` đỏ. Hiện chỉ màn mẫu dùng | Viết `formatDateOnly` trong `equipment-filters.ts` (mục 5). Không nhập gì từ `pages/tickets/` hay `pages/samples/` |
| Trang vượt trang cuối thì lùi "như CU-01" | `CustomersPage.tsx:133,150–152` chờ thêm việc đóng hộp tạo và GET sau ghi, EQ-01 chưa có hai thứ đó. Bản cũ của trang vượt cuối còn trong cache (mặc định `staleTime` 0) nên lần dựng đầu có tổng cũ | Chỉ lùi khi truy vấn đã nghỉ (`fetchStatus === 'idle'`), xem mục 5 và ca 12-8b |

Phiên đang xác thực lại thì `ProtectedShell` gỡ cả cây màn (`router.tsx:315–321`), nên màn luôn được dựng khi phiên đã sẵn sàng. Không cần xử lý riêng ca này.

#### 4. Tệp

| Tệp | Việc |
|---|---|
| `client/endpoints/equipment.ts`, `client/index.ts` | Thêm kiểu và hai hàm ở mục 5, `listEquipment` dùng chung `toEquipmentExportQuery` |
| `packages/api-client/test/equipment.test.ts` | Mới |
| `queries/equipment.ts` | Thêm khóa và hook tra nhanh. Giữ nguyên `useListEquipment` và khóa `listEquipment` |
| `queries/equipment.test.tsx` | Mới |
| `pages/equipment/equipment-filters.ts`, `equipment-filters.test.ts` | Mới. Logic thuần, không React |
| `pages/equipment/useEquipmentCatalogs.ts` | Mới |
| `pages/equipment/{EquipmentListPage,EquipmentFilters,EquipmentLookup}.tsx` | Mới |
| `pages/equipment/{EquipmentListPage,EquipmentListPage.sync,EquipmentLookup}.test.tsx` | Mới, mỗi tệp dưới khoảng 700 dòng |
| `routes/management/equipment.tsx` | Mới, mảng một phần tử |
| `i18n/{vi,en}/equipment.json` | Mới, nội dung ở mục 9 |
| `apps/web/test/helpers/equipment.tsx` | Mới, trợ giúp Vitest |
| `e2e/real/{equipment.spec,equipment.fixture}.ts` | Mới |

Không sửa: `queries/{org,customers,sla,preferences,scoped-query}.ts`, `components/**`, `pages/{users,customers,samples,tickets}/**`, `SessionProvider`, router, menu, `errors.json`, `common.json`, `nav.json`, fixture chung, `test/helpers/{k7,session,customers}.*`, `test/lists.test.ts` của api-client, shared, máy chủ. Thấy buộc phải sửa thì dừng và hỏi.

#### 5. Giao diện mã đã chốt

Tên, tham số và kiểu trả về giữ đúng như dưới.

```ts
// client/endpoints/equipment.ts. Xuất ba hàm và kiểu EquipmentExportQuery qua client/index.ts
export type EquipmentExportQuery = Omit<Partial<ListEquipmentQuery>, 'page' | 'page_size'>;
export function toEquipmentExportQuery(filters: Partial<ListEquipmentQuery>): EquipmentExportQuery;
export function listEquipment(http: Http, query?: Partial<ListEquipmentQuery>, signal?: AbortSignal): Promise<Page<EquipmentListItemDto>>;
export function lookupEquipment(http: Http, query: LookupEquipmentQuery, signal?: AbortSignal): Promise<EquipmentLookupResponse>;

// queries/equipment.ts
export const equipmentKeys: {
  listEquipment: (userId: number | null, query?: Partial<ListEquipmentQuery>) =>
    readonly ['equipment', 'listEquipment', number | null, Partial<ListEquipmentQuery> | null];   // không đổi
  lookupEquipment: (userId: number | null, query: LookupEquipmentQuery | null) =>
    readonly ['equipment', 'lookupEquipment', number | null, LookupEquipmentQuery | null];
};
export function useListEquipment(query?: Partial<ListEquipmentQuery>, enabled?: boolean): UseQueryResult<Page<EquipmentListItemDto>, Error>;   // không đổi
export function useEquipmentLookup(query: LookupEquipmentQuery | null, enabled?: boolean): UseQueryResult<EquipmentLookupResponse, Error>;   // thân hàm khai `enabled = true`

// pages/equipment/equipment-filters.ts, thuần
export const EQUIPMENT_PAGE_SIZE = 50;
export const EQUIPMENT_CATALOG_GROUPS = ['EQUIPMENT_STATUS', 'SERVICE_STATUS', 'EQUIPMENT_TYPE', 'EQUIPMENT_LINE'] as const;
export type EquipmentCatalogGroup = (typeof EQUIPMENT_CATALOG_GROUPS)[number];
export const EQ01_COLUMNS = ['terminal_no', 'equipment_type', 'equipment_line', 'model', 'customer', 'branch', 'station',
  'equipment_status', 'service_status', 'sla_level', 'contract_no', 'module_count', 'warranty_end', 'updated_at'] as const;
export type Eq01Column = (typeof EQ01_COLUMNS)[number];
export type EquipmentTextDraft = Record<'serial_no' | 'terminal_no' | 'contract_no', string>;
export const EMPTY_TEXT_DRAFT: EquipmentTextDraft;                                   // ba chuỗi rỗng
export interface FilterOption { value: string; label: string }

export function buildEq01Filters(catalogs: Record<EquipmentCatalogGroup, readonly CatalogItemDto[] | undefined>): Readonly<Record<string, 'boolean' | readonly string[]>>;
export function initialEquipmentQuery(saved: ListFilters): Partial<ListEquipmentQuery>;
export function applyEquipmentFilters(current: Partial<ListEquipmentQuery>, patch: EquipmentExportQuery): Partial<ListEquipmentQuery>;
export function textDraftOf(query: Partial<ListEquipmentQuery>): EquipmentTextDraft;
export function textPatchOf(draft: EquipmentTextDraft): EquipmentExportQuery;
export function pickPreferenceFilters(query: Partial<ListEquipmentQuery>): ListFilters;
export function hasEquipmentFilters(query: Partial<ListEquipmentQuery>): boolean;
export function catalogLabel(items: readonly CatalogItemDto[] | undefined, code: string, language: string): string;
export function withCurrentOption(options: readonly FilterOption[], value: string | null, fallbackLabel: string): FilterOption[];
export function formatDateOnly(value: string | null, fallback: string): string;       // 'YYYY-MM-DD' ra 'DD/MM/YYYY'

// pages/equipment/useEquipmentCatalogs.ts
export type EquipmentCatalogs = Record<EquipmentCatalogGroup, SourceState<CatalogItemDto[]>>;
export function useEquipmentCatalogs(enabled: boolean): EquipmentCatalogs;

// pages/equipment/EquipmentFilters.tsx
export interface EquipmentFiltersProps {
  appliedQuery: Partial<ListEquipmentQuery>;
  textDraft: EquipmentTextDraft;
  onTextDraftChange: (draft: EquipmentTextDraft) => void;
  onApply: (patch: EquipmentExportQuery) => void;
  onClear: () => void;
  catalogs: EquipmentCatalogs;
  sourcesEnabled: boolean;
}
export function EquipmentFilters(props: EquipmentFiltersProps): ReactElement;

// pages/equipment/EquipmentLookup.tsx
export interface EquipmentLookupProps {
  catalogs: EquipmentCatalogs;
  onOpen?: (equipmentId: number) => void;      // Task 12 không truyền. Task 13 truyền để mở chi tiết
}
export function EquipmentLookup(props: EquipmentLookupProps): ReactElement;

// pages/equipment/EquipmentListPage.tsx
export function EquipmentListPage(): ReactElement;
```

**Quy tắc của từng hàm**

| Hàm | Quy tắc |
|---|---|
| `toEquipmentExportQuery` | Danh sách khóa cố định đúng 13 tên, khai bằng `as const satisfies readonly (keyof EquipmentExportQuery)[]`. Trả đối tượng mới, chỉ chép khóa có giá trị khác `undefined`. Giữ `false`, giữ chuỗi nguyên dạng (không `trim`), không sửa đối số |
| `listEquipment` | Không có `query` thì không gửi query, như hiện nay. Có thì gửi `{ ...toEquipmentExportQuery(query), page: query.page, page_size: query.page_size }` |
| `lookupEquipment` | `GET /equipment/lookup`, query `{ no_type, code }`. `code` gửi nguyên dạng, kể cả khoảng trắng và chuỗi rỗng. Máy chủ lo chuẩn hóa |
| `useEquipmentLookup` | `useSessionReady({ permission: 'equipment.view' })` rồi `useScopedQuery` với `enabled: enabled && query !== null`. Tham số khai `enabled = true` như `useListBranches`: để `undefined` lọt vào thì `useScopedQuery` hiểu là `true` và tự chạy khi `query === null`. `queryFn` ném lỗi khi `query === null` |
| `buildEq01Filters` | Đúng sáu khóa: `equipment_status`, `service_status`, `equipment_type`, `equipment_line` là mảng mã của nhóm tương ứng (tính cả mã đã ngừng, nguồn `undefined` ra `[]`), `has_sla`, `has_modules` là `'boolean'` |
| `initialEquipmentQuery` | `{ ...sáu khóa có trong saved, page: 1, page_size: 50 }`. Giữ `false` |
| `applyEquipmentFilters` | Ghép `patch` lên `current`, khóa có giá trị `undefined` trong `patch` nghĩa là bỏ lọc. `patch` có `customer_id` **khác** giá trị hiện tại thì bỏ `branch_id`. Luôn trả `page: 1, page_size: 50` |
| `textPatchOf` | `trim` từng ô, rỗng thành `undefined`. Luôn có đủ ba khóa |
| `pickPreferenceFilters` | Chỉ sáu khóa Q5, bỏ `undefined`, giữ `false` |
| `hasEquipmentFilters` | `Object.keys(toEquipmentExportQuery(query)).length > 0` |
| `catalogLabel` | So mã không phân biệt hoa thường (5.3.1 quy tắc 4). `language` bắt đầu bằng `en` thì `label_en`, còn lại `label_vi`. Không thấy thì trả nguyên mã |
| `withCurrentOption` | `value` khác `null` mà không có trong `options` thì thêm lựa chọn mang `fallbackLabel`. Không hiện id |
| `formatDateOnly` | `null` trả `fallback`. Còn lại đổi chỗ ba phần của chuỗi, không qua `Date` để không lệch ngày theo múi giờ (K9) |
| `useEquipmentCatalogs` | Mỗi nhóm một cặp `useDeniedQuery(['org', 'listCatalog', userId, group, { include_inactive: true }])` và `useListCatalog(group, { include_inactive: true }, enabled && deniedError === null)`, ghép bằng `toSourceState`. Gọi đủ bốn nhóm theo thứ tự cố định, không gọi hook trong vòng lặp có điều kiện |

**Ba nguồn phụ trong `EquipmentFilters`** Trạm, chi nhánh, mức SLA đều dựng bằng cặp `useDeniedQuery(khóa)` và hook đọc, ghép bằng `toSourceState`. Khóa lần lượt là `orgKeys.listStations(userId)`, `customersKeys.listBranches(userId, customerId)`, `slaKeys.listSlaLevels(userId)`. `enabled` là `sourcesEnabled && deniedError === null`, cộng điều kiện quyền ở bảng bộ lọc mục 6. Thiếu quyền thì không dùng cả dữ liệu còn trong cache.

**Khóa đổi thì xóa dấu từ chối** `useDeniedQuery` nhớ lần bị từ chối gần nhất theo khóa, chỉ `retry()` mới xóa. Lọc A bị 403, sang B, quay lại A thì lỗi cũ hiện lại với 0 GET. Vì vậy gọi `retry()` ngay trong hàm xử lý thao tác, không dùng `useEffect`:

| Nguồn | Gọi ở đâu |
|---|---|
| Danh sách (`listDenied`) | `applyFilters`, `clearFilters`, đổi trang |
| Chi nhánh (`branchesDenied`) | Hàm chọn hoặc bỏ chọn khách trong `EquipmentFilters`, trước `onApply` |
| Tra nhanh (`denied`) | Sửa mã, đổi loại mã, cùng lúc với `setSubmitted(null)` |

**Thứ tự xét của hai ô phụ thuộc quyền** Truy vấn bị tắt vẫn báo `isPending`, nên xét quyền trước nguồn:

1. `branch_id`: thiếu `customer.view` → chưa chọn khách → đang tải → lỗi (`SourceError`) → danh sách.
2. `sla_level_id`: thiếu `sla.manage` → đang tải → lỗi (`SourceError`) → danh sách.

**Vì sao `useListEquipment` không cần kiểm thế hệ** Khi đổi phạm vi, `clearScope` tăng thế hệ, hủy mọi truy vấn rồi xóa cache trước khi dựng lại cây màn (`session/SessionProvider.tsx:206–219`). Hook có truyền `signal`, nên GET cũ bị hủy.

**Trạng thái của `EquipmentListPage`**

```ts
const [appliedQuery, setAppliedQuery] = useState<Partial<ListEquipmentQuery>>(() => initialEquipmentQuery({}));
const [textDraft, setTextDraft] = useState<EquipmentTextDraft>(EMPTY_TEXT_DRAFT);
const [filtersInitialized, setFiltersInitialized] = useState(false);
```

- `appliedQuery` giữ cả lọc lẫn trang trong **một** state, nên đổi lọc và về trang 1 luôn là một lần ghi. Không tách `page` ra state riêng. Task 14 dùng lại đúng biến này.
- Mọi lần đổi lọc đi qua một hàm `applyFilters(patch)`: đặt `filtersInitialized = true`, gọi `listDenied.retry()` và `setAppliedQuery((prev) => applyEquipmentFilters(prev, patch))`. Xóa lọc đi qua `clearFilters()`: cũng đặt `filtersInitialized = true`, gọi `listDenied.retry()`, đưa `appliedQuery` về `initialEquipmentQuery({})` và `textDraft` về rỗng. Đổi trang: `listDenied.retry()` rồi `setAppliedQuery((prev) => ({ ...prev, page }))`.
- Khởi tạo đúng một lần, ngay trong lúc dựng như CU-01, theo thứ tự ưu tiên: (1) `restored` có giá trị: dùng nguyên và đặt `textDraft = textDraftOf(restored)`, không chờ tùy chọn hay danh mục. (2) Có nhóm danh mục `isFailed`: lọc rỗng. (3) `!prefs.isPending`: `initialEquipmentQuery(prefs.filters)`. Chưa rơi vào ca nào thì chờ.
- `useListPreferences({ screenCode: 'EQ-01', allowedColumns: EQ01_COLUMNS, allowedFilters, sourcesReady })`, không có `tableKey`. `allowedFilters` bọc `useMemo` theo bốn mảng `data`. `sourcesReady` là cả bốn nhóm `isReady`.
- `useEffect` gọi `remember(appliedQuery)` khi `filtersInitialized`.
- `const equipmentQuery = useListEquipment(appliedQuery, sessionReady && filtersInitialized && !isDenied)`, `sessionReady` lấy từ `useSessionReady({ permission: 'equipment.view' })`, `isDenied` là `listDenied.deniedError !== null`. Gọi `useEquipmentCatalogs(sessionReady)` và truyền `sourcesEnabled={sessionReady}`, không truyền `filtersInitialized`: tùy chọn chờ danh mục, danh mục chờ lại khởi tạo thì màn treo. `items` là `list.data?.items ?? []`, với `list` là `toSourceState(equipmentQuery, listDenied)` khi đã khởi tạo. Không gạn thêm theo `isReady`. Khi chưa khởi tạo, coi nguồn là đang tải, không hiện bản hay lỗi có sẵn trong cache, như `FILTERS_PENDING` của `CustomersPage.tsx:54–65,123–131`.
- `isPastLastPage` là nguồn `isReady` và `page` lớn hơn trang cuối theo `total`. Khi đó `ListStates` ở trạng thái tải, không báo rỗng. Chỉ lùi về trang cuối khi `isPastLastPage && equipmentQuery.fetchStatus === 'idle'`: đang tải hay tạm dừng thì `total` đang có là bản cũ của trang đó.

#### 6. Giao diện đã chốt

**Route** Một phần tử: `path: '/thiet-bi'`, `component: EquipmentListPage`, `titleKey: 'nav:equipment'`, `access: { permission: 'equipment.view' }`, `nav: { order: 20, labelKey: 'nav:equipment', icon: IconDeviceDesktop }`.

**Bố cục từ trên xuống** Tiêu đề và nút "Cột hiển thị" (`ListPreferences`) đặt trong một `Group` vùng nút như `CustomersPage.tsx:247–265` (Task 13, 14 thêm nút vào đó), khối tra nhanh, khối bộ lọc có dòng tổng, danh sách, phân trang.

**Bộ lọc** Tên trường API ở cột đầu. Lưới `SimpleGrid cols={{ base: 1, sm: 2, lg: 4 }}`.

| Trường | Điều khiển | Áp dụng khi | Nguồn và quyền |
|---|---|---|---|
| `serial_no`, `terminal_no`, `contract_no` | Ba `TextInput`, `maxLength={200}`, chung một `<form>` | Bấm "Tìm" hoặc Enter, cả ba cùng lúc qua `textPatchOf` | – |
| `equipment_type`, `equipment_line`, `equipment_status`, `service_status` | `Select`, lựa chọn đầu "Tất cả". Mã đã ngừng vẫn có, nhãn thêm "(đã ngừng dùng)". Loại máy `searchable` | Ngay khi chọn | Bốn nhóm danh mục, chỉ cần đăng nhập |
| `station_id` | `Select`, `searchable` khi trên 8 trạm. Mô tả dưới ô (`stationHint`): gồm cả máy ở trạm con, cháu. Chỉ gửi một `station_id` là trạm đã chọn, máy chủ tự gồm trạm dưới | Ngay khi chọn | `useListStations` |
| `customer_id` | `CustomerPicker` có `clearable`, `sourcesEnabled`, `labels={{ current: t('equipment:filters.current') }}` (mặc định là "Khách hàng hiện tại", không hợp với ô lọc). Đặt **ngoài** `<form>` của ba ô chữ. Thiếu quyền thì nút bỏ chọn cũng khóa, muốn bỏ lọc khách thì dùng "Xóa bộ lọc" | Ngay khi chọn hoặc bỏ chọn | `customer.view`, picker tự kiểm |
| `branch_id` | `Select`, `searchable` khi trên 8 chi nhánh | Ngay khi chọn | `useListBranches(customerId, enabled)`, `enabled` gồm `can('customer.view')` và đã chọn khách |
| `sla_level_id` | `Select`. Mức đã ngừng vẫn có, nhãn thêm "(đã ngừng dùng)" | Ngay khi chọn | `useListSlaLevels(enabled)`, `enabled` gồm `can('sla.manage')` |
| `has_sla` | `Select` ba lựa chọn: tất cả, đã có mức SLA, chưa có mức SLA | Ngay khi chọn | – |
| `has_modules` | `Select` ba lựa chọn: tất cả, đã có, chưa có cấu hình module | Ngay khi chọn | – |

- Các ô ghép bằng AND như API. Chọn tổ hợp trái nhau (vd một mức SLA và "chưa có mức SLA") thì ra danh sách rỗng, có nút xóa lọc. Không tự bỏ ô nào, trừ chi nhánh khi đổi khách.
- Ô `equipment_status` chỉ có "Tất cả" và các mã trong danh mục, không có lựa chọn "chưa khai" (quyết định 3, mục 14). Máy trống trạng thái hiện khi chọn "Tất cả", cột ghi "—".
- Chữ đang gõ mà chưa bấm "Tìm" là nháp. Đổi một ô chọn khác **không** áp dụng chữ nháp và cũng không xóa nó.
- Dùng hằng `ALL = '__all__'` cho lựa chọn "Tất cả", đặt ngoài miền mã danh mục như `UsersTab.tsx:66–67`.
- Nút "Xóa bộ lọc" trong khối lọc hiện khi `hasEquipmentFilters(appliedQuery)` hoặc có chữ nháp. Bấm thì gọi `clearFilters()` ở mục 5. `ListPreferences.onReset` và `ListStates.onClearFilters` dùng cùng hàm này.

**Danh sách** `ResponsiveRecords`, `getTestId` là `equipment-row-<id>`, `minTableWidth={1280}`, không truyền `actions`. Cột `serial_no` luôn hiện, `mobile: 'title'`, không nằm trong tùy chọn cột. Các cột còn lại theo `EQ01_COLUMNS`, `mobile: 'meta'`, riêng `updated_at` là `'hidden'`.

| Cột | Hiện |
|---|---|
| `customer`, `branch`, `station` | `.name` trong DTO, chi nhánh `null` hiện "—". Tên có sẵn trong DTO nên hiện cả khi thiếu `customer.view` |
| `equipment_type`, `equipment_line`, `equipment_status`, `service_status` | `catalogLabel`, `null` hiện "—" |
| `sla_level` | `.name`, `null` hiện nhãn "Chưa có mức SLA". Không lấy tên từ `/sla/levels` |
| `module_count` | Số, kể cả `0` |
| `warranty_end`, `updated_at` | `formatDateOnly`, `formatUserDateTime` |

Không có cột giá, kể cả khi người xem có `equipment.view_sensitive` (quyết định 2, mục 14). Cũng không có cờ BIOS hay ghi chú. Dòng tổng `data-testid="equipment-total"` lấy `total` của API, chỉ hiện khi danh sách đã tải xong. Phân trang như `CustomersPage`, 50 dòng một trang.

**Tra nhanh** Một `<form>` riêng: `SegmentedControl` chọn loại mã (S/N là `1`, mặc định; Terminal No. là `2`), ô mã, nút "Tra mã". `SegmentedControl` đặt `styles` cho `root` và `label` tối thiểu `tokens.spacing['touch-target']` như `LanguagePicker.tsx:62–73`. Ô mã **không** đặt `maxLength`, vì trình duyệt cắt chuỗi dán vào rồi tra nhầm mã khác. Kết quả nằm trong `data-testid="lookup-result"` có thuộc tính `data-result`.

| `result` | Hiện |
|---|---|
| `TIM_THAY` | `AdminAlert` thành công và thẻ máy |
| `KHONG_CON_SU_DUNG` | `AdminAlert` cảnh báo kèm nhãn trạng thái, `equipment_status` là `null` thì ghi "chưa khai trạng thái". Vẫn hiện thẻ máy |
| `NHIEU_KET_QUA` | Câu "Có nhiều máy cùng mã này" và danh sách máy. `items.length === LOOKUP_MAX_ITEMS` thì thêm "Chỉ hiện tối đa 50 máy" |
| `KHONG_TIM_THAY` | Câu "Không tìm thấy máy có mã này trong phạm vi trạm của bạn". Không gợi ý máy có tồn tại ở nơi khác |

- Thẻ và danh sách máy dùng `ResponsiveRecords` với `LookupItem`: S/N, Terminal No., khách hàng, chi nhánh và địa chỉ, loại máy, model, trạm, trạng thái, bảo hành từ–đến (hai đầu qua `formatDateOnly`, đầu trống ghi "—", trống cả hai thì một dấu "—"), mức SLA (`null` ghi `equipment:list.noSla`). Chi nhánh và địa chỉ là hai cột riêng. `serial_no` là `mobile: 'title'`, các cột khác `'meta'`, trống ghi `emptyValue`. Test id `lookup-item-<equipment_id>`.
- `actions` chỉ có nút "Mở chi tiết" khi có `onOpen`, gọi `onOpen(item.equipment_id)`.
- Theo `result` của máy chủ, không tự suy lại bằng `equipment_status` hay `items.length`.
- State: `noType`, `code`, `submitted: LookupEquipmentQuery | null`. Sửa mã hoặc đổi loại thì đặt `submitted = null`, kết quả cũ mất ngay, đồng thời gọi `denied.retry()`.
- Gọi `useEquipmentLookup(submitted, denied.deniedError === null)`. Thiếu tham số thứ hai thì truy vấn vừa bị xóa khỏi cache sẽ tự gọi lại, lặp mãi với 403, 404.
- Có nhãn, cảnh báo dùng `role` sẵn có của `AdminAlert`. Vùng kết quả có `aria-live="polite"`.

#### 7. Pha và thao tác

Áp dụng cả bảng trạng thái chung của Task 6–14. "Nguồn phụ" là danh mục, trạm, khách hàng, chi nhánh, mức SLA.

**Đọc danh sách, lọc, phân trang, tùy chọn**

| Pha của danh sách | Đổi lọc, xóa lọc | Đổi trang | Lưu hoặc đặt lại tùy chọn |
|---|---|---|---|
| Chưa khởi tạo (đang chờ tùy chọn hoặc danh mục) | Cho phép. Đánh dấu đã khởi tạo, dùng lọc của người dùng. Tùy chọn về sau không ghi đè | Không có nút | Khóa (`prefs.isPending`) |
| Đang tải lần đầu của khóa | Cho phép. Khóa mới, GET cũ bị hủy qua `signal` | Không có nút | Theo `prefs`, độc lập với danh sách |
| Có dữ liệu | Cho phép, về trang 1 | Cho phép | Cho phép. Lưu gửi sáu khóa của `appliedQuery`, không gồm chữ nháp |
| Có dữ liệu, đang tải nền | Như trên | Như trên | Như trên |
| Trang đang xem vượt trang cuối | Cho phép, về trang 1 | Không có nút, hiện trạng thái tải. GET nghỉ rồi mới tự lùi về trang cuối | Như trên |
| Rỗng | Cho phép, có nút xóa lọc khi đang lọc | Không có nút | Cho phép |
| Lỗi 5xx, mất mạng, 400 | Cho phép, giữ nguyên lọc và chữ nháp. Có "Thử lại" | Không có nút | Theo `prefs` |
| Bị từ chối 403, 404 | Cho phép, xóa dấu từ chối, 1 GET mới kể cả khi quay lại đúng lọc từng bị từ chối | Không có nút | Theo `prefs` |
| Đổi phạm vi, đổi người, đăng xuất | Cây màn dựng lại theo `scopeSeq`, về lọc mặc định | – | Lệnh cũ bị `useListPreferences` từ chối |

**Lưu tùy chọn** Dùng nguyên hook của Task 6: đang lưu thì khóa hai nút, lỗi thì hiện trong hộp và giữ bản chọn, đặt lại thành công thì gọi `onReset`. Task 12 không viết lại phần này.

**Tra nhanh**

| Pha | Bấm "Tra mã" hoặc Enter | Sửa mã, đổi loại | Hiện |
|---|---|---|---|
| Chưa tra | Đặt `submitted`, 1 GET | Chỉ đổi ô | Không có kết quả |
| Đang tra (`isPending \|\| isFetching`) | Nút khóa, hàm gửi cũng trả về ngay, 0 GET thêm | `submitted = null`, GET bị hủy, kết quả muộn không hiện | "Đang tra…", **không** hiện kết quả cũ dù cache còn |
| Có kết quả, mã không đổi | `refetch()`, đúng 1 GET mới | `submitted = null`, kết quả mất | Kết quả theo bảng ở mục 6 |
| Lỗi 400 | Như trên | Lỗi tại ô mất | Lỗi tại ô mã |
| Lỗi 5xx, mất mạng | Như trên. "Thử lại" cũng gọi 1 GET | Lỗi mất | `ErrorState` trong khối tra |
| Bị từ chối 403, 404 | `denied.retry()`, 1 GET | `submitted = null`, `denied.retry()`, lỗi mất. Gõ lại đúng mã đó rồi tra: 1 GET | `ErrorState`, cache của đúng khóa đã xóa |

Thứ tự xét pha, dùng chung cho phần dựng, khóa nút và hàm gửi: `submitted === null` → bị từ chối → đang tải (`isPending || isFetching`) → lỗi → kết quả. Chỉ xét `isFetching` thì lúc mất mạng, truy vấn tạm dừng, sẽ rơi vào nhánh kết quả khi `data` là `undefined`. Bị từ chối thì cache đã xóa nên `isPending` là `true`: phải xét từ chối trước, nếu không nút "Tra mã" khóa mãi. Khóa của `useDeniedQuery` là `equipmentKeys.lookupEquipment(userId, submitted)`.

**Phản hồi muộn, rời màn, mất quyền**

| ID | Tình huống | Hành động bắt buộc |
|---|---|---|
| 12-S1 | GET lọc A đang chờ, đổi sang lọc B, B về trước rồi A về | Màn hiện B, tổng của B |
| 12-S2 | Người dùng đã lọc trước khi tùy chọn đã lưu về | Giữ lọc của người dùng, không áp tùy chọn đè lên |
| 12-S3 | Danh sách đang có dữ liệu, tải nền trả 403 hoặc 404 | Xóa đúng khóa khỏi cache, mất dòng và tổng, 0 GET tự phát. "Thử lại" gửi đúng 1 GET. Lọc giữ nguyên |
| 12-S4 | Danh sách đang có dữ liệu, tải nền lỗi 500 | Hiện lỗi thay cho dòng cũ, lọc và chữ nháp giữ nguyên |
| 12-S5 | Đổi phạm vi hoặc quyền cùng user id khi GET đang chờ, màn đang ở trang 2 có lọc | Dựng lại từ đầu, lọc mặc định, chữ nháp và kết quả tra mất, phản hồi cũ không vào cache |
| 12-S6 | Tra mã A đang chờ, sửa thành B rồi tra, B về trước, A về sau | Chỉ hiện kết quả của B |
| 12-S7 | Tra lại đúng mã vừa tra (máy có thể vừa đổi trạng thái) | Có GET mới, trong lúc chờ không hiện kết quả cũ |
| 12-S8 | Đang hiện kết quả tra, tra lại thì 403 hoặc 404 | Mất kết quả, cache của khóa bị xóa, 0 GET tự phát |
| 12-S9 | Bấm "Tra mã" hai lần liền | 1 GET |
| 12-S10 | Rời màn khi GET đang chờ | `signal` bị hủy, không báo lỗi ở màn khác |
| 12-S11 | Một nguồn phụ trả 403, 404 hoặc 500 | Khóa riêng ô đó, giữ giá trị đang lọc bằng nhãn trung tính, có nút thử lại đúng nguồn đó. Danh sách và các ô khác vẫn dùng được |
| 12-S12 | Đổi khách A sang B khi GET chi nhánh của A đang chờ | Danh sách chi nhánh là của B, `branch_id` đã bỏ |

#### 8. Chỗ hiện của từng lỗi

| Nguồn | Mã | Chỗ hiện |
|---|---|---|
| `GET /equipment` | 400 `VALIDATION_FAILED`, 403, 404, 5xx, mất mạng | `ErrorState` thay cho danh sách, câu từ `translateApiError`, có "Thử lại". Nút "Xóa bộ lọc" vẫn dùng được trong khối lọc |
| `GET /equipment/lookup` | 400 | Lỗi tại ô mã, `equipment:lookup.codeInvalid` |
| | 403, 404, 5xx, mất mạng | `ErrorState` trong khối tra |
| Bốn nhóm danh mục | mọi lỗi | `SourceError` dưới đúng ô, `testId` là `filter-error-<GROUP>`. Bảng hiện nguyên mã. Lọc đã lưu không được áp |
| Trạm | mọi lỗi | `filter-error-stations` |
| Khách hàng | mọi lỗi, thiếu `customer.view` | `CustomerPicker` tự hiện |
| Chi nhánh | mọi lỗi | `filter-error-branches` |
| | thiếu `customer.view` | Khóa ô, mô tả `missingPermissionText(t, 'customer.view')` |
| | chưa chọn khách | Khóa ô, mô tả "Chọn khách hàng trước" |
| Mức SLA | mọi lỗi | `filter-error-sla` |
| | thiếu `sla.manage` | Khóa ô, mô tả `missingPermissionText(t, 'sla.manage')`. Ô "Có mức SLA" vẫn dùng được |
| `GET`, `PUT /me/preferences` | mọi lỗi | Trong hộp "Cột hiển thị" của `ListPreferences`. GET lỗi thì danh sách vẫn mở với lọc rỗng |
| Một nhóm danh mục lỗi | – | Hộp "Cột hiển thị" ở trạng thái đang tải, chưa lưu được, đến khi thử lại nhóm đó thành công. Đây là cách `useListPreferences` đang chạy (`queries/preferences.ts:379`), giống AD-01. Không sửa ở task này |
| Mọi API | 401 | `SessionProvider` xử lý, màn không hiện gì thêm |

Không hiện `message` của máy chủ ở bất kỳ chỗ nào.

#### 9. Bản dịch `equipment.json`

Hai tệp cùng bộ khóa. Tiếng Việt, bản tiếng Anh ở bảng sau.

```json
{
  "emptyValue": "—",
  "list": {
    "title": "Thiết bị",
    "subtitle": "Tìm máy theo mã, vị trí, trạng thái và mức SLA.",
    "summaryCount_one": "Tổng {{count}} thiết bị",
    "summaryCount_other": "Tổng {{count}} thiết bị",
    "noSla": "Chưa có mức SLA",
    "empty": { "none": "Chưa có thiết bị nào.", "noMatches": "Không có thiết bị nào khớp với bộ lọc." },
    "pagination": { "first": "Trang đầu", "previous": "Trang trước", "next": "Trang sau", "last": "Trang cuối", "dots": "Thêm trang", "page": "Trang {{page}}" }
  },
  "fields": {
    "serial_no": "Số S/N", "terminal_no": "Terminal No.", "equipment_type": "Loại máy", "equipment_line": "Dòng máy",
    "model": "Model", "customer": "Khách hàng", "branch": "Chi nhánh", "branch_address": "Địa chỉ chi nhánh", "station": "Trạm",
    "equipment_status": "Trạng thái thiết bị", "service_status": "Trạng thái dịch vụ", "sla_level": "Mức SLA",
    "contract_no": "Số hợp đồng", "module_count": "Số module", "warranty": "Bảo hành", "warranty_end": "Hết bảo hành", "updated_at": "Cập nhật lúc"
  },
  "filters": {
    "title": "Bộ lọc", "apply": "Tìm", "all": "Tất cả", "inactive": "{{label}} (đã ngừng dùng)", "current": "Giá trị đang lọc",
    "loading": "Đang tải danh sách...", "sourceError": "Không tải được danh sách chọn. Giá trị đang lọc vẫn được giữ.",
    "stationHint": "Gồm cả máy ở các trạm con, cháu của trạm đã chọn.",
    "branchNeedsCustomer": "Chọn khách hàng trước.",
    "has_sla": "Có mức SLA", "has_sla_true": "Đã có mức SLA", "has_sla_false": "Chưa có mức SLA",
    "has_modules": "Cấu hình module", "has_modules_true": "Đã có cấu hình module", "has_modules_false": "Chưa có cấu hình module"
  },
  "lookup": {
    "title": "Tra nhanh theo mã", "noType": "Loại mã", "serial": "S/N", "terminal": "Terminal No.", "code": "Mã thiết bị",
    "hint": "Nhập đủ mã, gồm cả số 0 ở đầu.", "submit": "Tra mã", "loading": "Đang tra...",
    "codeInvalid": "Mã không hợp lệ hoặc quá dài.", "noStatus": "chưa khai trạng thái", "open": "Mở chi tiết",
    "openItem": "Mở chi tiết máy {{serial}}", "warrantyRange": "{{start}} – {{end}}", "limit": "Chỉ hiện tối đa {{max}} máy.",
    "actionsHeader": "Thao tác",
    "result": {
      "TIM_THAY": "Đã tìm thấy máy đang sử dụng.",
      "KHONG_CON_SU_DUNG": "Máy này không ở trạng thái đang sử dụng: {{status}}.",
      "NHIEU_KET_QUA": "Có nhiều máy cùng mã này.",
      "KHONG_TIM_THAY": "Không tìm thấy máy có mã này trong phạm vi trạm của bạn."
    }
  }
}
```

| Khóa | Tiếng Anh |
|---|---|
| `emptyValue` | — |
| `list.title`, `list.subtitle` | Equipment. Find machines by code, location, status and SLA level. |
| `list.summaryCount_one`, `_other` | {{count}} machine in total. {{count}} machines in total |
| `list.noSla`, `list.empty.none`, `list.empty.noMatches` | No SLA level. No equipment yet. No equipment matches the filters. |
| `list.pagination.first`, `previous`, `next`, `last`, `dots`, `page` | First page. Previous page. Next page. Last page. More pages. Page {{page}} |
| `fields.serial_no`, `terminal_no`, `equipment_type`, `equipment_line`, `model` | Serial No. Terminal No. Machine type. Machine line. Model |
| `fields.customer`, `branch`, `branch_address`, `station` | Customer. Branch. Branch address. Station |
| `fields.equipment_status`, `service_status`, `sla_level`, `contract_no` | Equipment status. Service status. SLA level. Contract No. |
| `fields.module_count`, `warranty`, `warranty_end`, `updated_at` | Modules. Warranty. Warranty end. Updated at |
| `filters.title`, `apply`, `all`, `inactive`, `current` | Filters. Search. All. {{label}} (inactive). Current filter value |
| `filters.loading`, `sourceError` | Loading options... Could not load the options. The current filter value is kept. |
| `filters.stationHint`, `branchNeedsCustomer` | Includes machines at all stations under the selected one. Select a customer first. |
| `filters.has_sla`, `_true`, `_false` | SLA assigned. Has an SLA level. No SLA level |
| `filters.has_modules`, `_true`, `_false` | Module configuration. Has modules. No modules |
| `lookup.title`, `noType`, `serial`, `terminal`, `code`, `hint` | Quick lookup. Code type. S/N. Terminal No. Equipment code. Enter the full code, including leading zeros. |
| `lookup.submit`, `loading`, `codeInvalid`, `noStatus` | Look up. Looking up... The code is invalid or too long. no status set |
| `lookup.open`, `openItem`, `warrantyRange`, `limit`, `actionsHeader` | Open details. Open details of machine {{serial}}. {{start}} – {{end}}. Showing at most {{max}} machines. Actions |
| `lookup.result.TIM_THAY`, `KHONG_CON_SU_DUNG` | Found a machine in use. This machine is not in use: {{status}}. |
| `lookup.result.NHIEU_KET_QUA`, `KHONG_TIM_THAY` | Several machines share this code. No machine with this code was found within your stations. |

Trong bảng, dấu chấm ngăn giữa hai khóa không thuộc bản dịch của nhãn ngắn ("Serial No.", "Terminal No.", "Contract No." thì giữ dấu chấm).

#### 10. Bảng tiêu chí đạt

Viết trước. Tên ca là `<ID>: <mô tả>`. Ca `[Hồi quy]`, `[Bố cục]` không cần đỏ. Mỗi ca Vitest khác tạm bỏ **đúng một** điều kiện ở cột cuối, chạy một tệp, dán dòng `FAIL` thật, khôi phục rồi chạy xanh. Hai đối chứng trong một dòng là hai lần chạy riêng.

**Logic thuần, client, hook**

| Ca | Khẳng định | Tầng kiểm/helper | Đối chứng |
|---|---|---|---|
| 12-F1 | `applyEquipmentFilters` từ trang 2 với `{ has_sla: false }`: `page` là 1, `page_size` là 50, `has_sla` là `false`, các lọc khác còn nguyên | `equipment-filters.test.ts` | Giữ `current.page` → `page` là 2 |
| 12-F2 | Đang lọc khách 20, chi nhánh 31. (1) Sang khách 21: không còn khóa `branch_id`. (2) Bỏ khách (`undefined`): mất cả hai khóa. (3) Chọn lại khách 20: còn chi nhánh. (4) Đổi trạng thái: còn cả hai. Kiểm bằng `Object.hasOwn` | cùng tệp | Bỏ lệnh xóa `branch_id` → ca 1 đỏ. Bỏ phép so khác giá trị cũ → ca 3 đỏ |
| 12-F3 | `textPatchOf`: `'  00099 '` ra `'00099'`, `'   '` ra `undefined` và khóa vẫn có mặt | cùng tệp | Bỏ `trim` → còn khoảng trắng |
| 12-F4 | `pickPreferenceFilters` với đủ 13 lọc, `has_sla: false`, `has_modules: false`: `expectExactIdSet` trên tên khóa bằng đúng sáu khóa, hai cờ là `false` | cùng tệp | Trả thẳng `toEquipmentExportQuery(query)` → thừa bảy khóa. Lọc theo giá trị "truthy" → mất hai cờ |
| 12-F5 | `buildEq01Filters`: có cả mã đã ngừng, nguồn `undefined` ra `[]`, hai cờ là `'boolean'` | cùng tệp | Chỉ lấy mã `active` → thiếu mã đã ngừng |
| 12-F6 | `initialEquipmentQuery({ has_sla: false, equipment_status: 'IN_USE' })` giữ cả hai, trang 1, cỡ 50 | cùng tệp | Bỏ giá trị "falsy" → mất `has_sla` |
| 12-F7 | `catalogLabel`: `I60Xl` khớp mã `I60XL`. `vi`, `en`, `en-US` ra đúng nhãn. Mã lạ trả nguyên mã | cùng tệp | So bằng `===` → trả mã thô |
| 12-F8 | `withCurrentOption`: giá trị vắng mặt có nhãn trung tính, nhãn không chứa id. Giá trị có mặt thì không thêm | cùng tệp | Dùng `value` làm nhãn → thấy id |
| 12-F9 | `formatDateOnly('2026-12-05', '—')` ra `05/12/2026`, `null` ra `—` | cùng tệp | Bỏ nhánh `null` → ca `null` đỏ |
| 12-C1 | `toEquipmentExportQuery` với đối số `Object.freeze`, đủ 13 lọc, có `false`, `serial_no: ' 00099 '`, `page: 2`, một khóa `undefined`: đúng 13 tên khóa khi đủ giá trị, không có `page`, `page_size`, không có khóa `undefined`, chuỗi nguyên dạng, đối số không đổi | `api-client/test/equipment.test.ts` | Trải nguyên đối số → có `page`. Bỏ giá trị "falsy" → mất cờ. `trim` → chuỗi đổi |
| 12-C2 | Query thật của `listEquipment` sau khi bỏ `page`, `page_size` bằng query dựng từ `toEquipmentExportQuery` cùng bộ lọc | cùng tệp, `new URL(...).searchParams` | `listEquipment` tự chép khóa và bỏ cờ `false` → lệch |
| 12-C3 | `lookupEquipment`: `GET /equipment/lookup`, `no_type=1`, `code` đọc lại đúng `'  00123 '`, chuyển `signal`. Mã rỗng vẫn gửi `code=` | cùng tệp | `trim` mã → mất khoảng trắng. `Number(code)` → mất số 0 |
| 12-C4 | `[Hồi quy]` Ca `listEquipment` 13 lọc hiện có vẫn xanh | `api-client/test/lists.test.ts:134` | – |
| 12-W1 | `useEquipmentLookup(null)`: 0 yêu cầu, `fetchStatus` là `idle`, `isError` là `false`. Có query thì khóa bằng đúng `['equipment', 'lookupEquipment', 5, { no_type: 1, code: '00123' }]` viết thẳng trong ca. Gọi hook không truyền `enabled`, chờ `await settle()` rồi mới kiểm cả ba điều. Chỉ xả vi tác vụ bằng `act` là chưa đủ, vì TanStack Query báo kết quả qua `setTimeout(0)` | `queries/equipment.test.tsx`, `equipmentSession()`, `retry: false` | Bỏ `query !== null` khỏi `enabled` → `isError` là `true`. Bỏ mặc định `= true` → `isError` là `true` |
| 12-W2 | Thiếu `equipment.view`: 0 yêu cầu, kể cả khi gọi `refetch()` | cùng tệp | Bỏ `permission` ở `useSessionReady` → có 1 yêu cầu |
| 12-W3 | `[Hồi quy]` Đổi thế hệ khi GET tra mã đang chờ: kết quả không vào cache | cùng tệp, `createDeferred` | – |

**Màn hình, đọc, lọc, quyền**

| Ca | Khẳng định | Tầng kiểm/helper | Đối chứng |
|---|---|---|---|
| 12-1 | Có `equipment.view`: vào được `/thiet-bi`, có mục menu thứ tự 20. Thiếu quyền: `canEnter` trả `false`, e2e 0 GET `/equipment` | `EquipmentListPage.test.tsx` qua `managementRoutes`, e2e `trackGets` | Đổi `access` thành `customer.view` → người chỉ có `equipment.view` không vào được |
| 12-2 | `it.each` cho từng trường trong 13 lọc: thao tác đúng ô rồi GET kế tiếp có đúng tên và giá trị, chỉ thêm một khóa so với trước (riêng `branch_id` dựng khi đã chọn khách). Chọn trạm cha: đúng một `station_id` là trạm cha, không gửi id trạm con | `EquipmentListPage.test.tsx` | Ở `has_sla`, đổi giá trị "chưa có" thành bỏ lọc → thiếu `has_sla=false` |
| 12-3 | Trang 2, chọn dòng máy VTM rồi "Chưa có mức SLA": không GET nào vừa có lọc mới vừa có `page=2`. GET cuối có cả hai lọc và `page=1` | cùng tệp | Bỏ `page: 1` trong `applyEquipmentFilters` → có GET `page=2` |
| 12-4 | Gõ S/N chưa bấm Tìm, đổi trạng thái: GET không có `serial_no`, ô vẫn còn chữ. Bấm Tìm: GET có `serial_no` | cùng tệp | Ghép `textPatchOf(textDraft)` vào mọi `applyFilters` → GET có `serial_no` sớm |
| 12-5 | Đang lọc khách 20 và chi nhánh, đổi sang khách 21: đúng 1 GET `/equipment` mới, có `customer_id=21`, không có `branch_id`. Ô chi nhánh nạp theo khách 21 | cùng tệp | Bỏ lệnh xóa `branch_id` → GET còn chi nhánh cũ |
| 12-6 | Thiếu `customer.view` và `sla.manage`, bản nhớ dựng sẵn có `customer_id`: nạp trước khi dựng bằng `queryClient.setQueryData(['preferences', 'view', ME_ID, 0, 'EQ-01', 'default'], { customer_id: 20, page: 1, page_size: 50 })`, `0` là `scopeSeq` (`queries/preferences.ts`, `viewKey`). 0 GET `/customers`, `/customers/*`, `/sla/levels`. Ba ô khóa và nêu đúng quyền, vi và en. Bảng vẫn hiện tên khách, chi nhánh, mức SLA từ DTO. Lọc `has_sla` vẫn chạy và **giữ** `customer_id`. Ca phụ không có bản nhớ: ô chi nhánh vẫn nêu thiếu quyền, không ghi "Chọn khách hàng trước" | cùng tệp | Bỏ `can('customer.view')` khỏi `enabled` của chi nhánh → có GET chi nhánh. Bỏ nhánh thiếu quyền ở mô tả ô mức SLA → mất câu nêu quyền. Xét "chưa chọn khách" trước quyền → ca phụ đỏ |
| 12-7 | Rỗng khi đang lọc: câu "không khớp" và nút xóa. Bấm xóa: lọc, trang, ba ô chữ về mặc định. Rỗng khi không lọc: câu "chưa có", không có nút | cùng tệp | Bỏ `setTextDraft` trong hàm xóa → ô chữ còn nội dung |
| 12-8 | Đang ở trang 3, tải lại thì tổng chỉ còn đủ hai trang: tự về trang 2 | cùng tệp | Bỏ nhánh về trang cuối → vẫn ở trang 3, không có dòng nào |
| 12-8b | Tiếp ca 12-8: thêm lại máy, tải nền trang 2 để hiện nút "Trang 3" rồi bấm. Cache của trang 3 còn tổng cũ nhưng không bị đẩy về trang 2, GET về thì hiện dòng của trang 3 | cùng tệp, `refetchInBackground` | Bỏ `fetchStatus === 'idle'` → bị đẩy về trang 2 |
| 12-9 | Trang 2 có đủ loại lọc, đi `/tai-khoan` rồi Back: GET `/equipment` **đầu tiên** sau Back có `page=2` và đủ lọc, ba ô chữ có lại nội dung. `search`, `hash` rỗng, `history.state` không chứa mã đang tìm | cùng tệp, e2e | Bỏ nhánh `restored` khi khởi tạo → GET đầu là `page=1`, không lọc |
| 12-10 | Giữ GET tùy chọn: 0 GET `/equipment`. Trả `{ equipment_status: 'IN_USE', has_sla: false, equipment_type: 'MA_LA', serial_no: '00099' }`: GET đầu tiên có đúng hai lọc đầu | cùng tệp, `createDeferred` | Bỏ `filtersInitialized` khỏi `enabled` → có GET không lọc |
| 12-11 | Đặt đủ 13 lọc rồi lưu: `filters_json` có đúng sáu khóa, `has_sla: false`. Tải lại màn, lọc đã lưu được áp, ô chữ và ID trống | cùng tệp, e2e | Bỏ `has_sla` khỏi `buildEq01Filters` → `filters_json` thiếu khóa |
| 12-12 | Một nhóm danh mục lỗi 500: danh sách vẫn tải với lọc rỗng, bảng hiện mã thô, đúng ô đó khóa và có thử lại. Thử lại được thì hiện nhãn, không tự áp lọc đã lưu | cùng tệp | Bỏ nhánh "danh mục lỗi" khi khởi tạo → 0 GET `/equipment` |
| 12-13 | Null: chi nhánh, trạng thái, dòng máy hiện "—", mức SLA hiện "Chưa có mức SLA", `module_count` là 0 hiện `0`. Ô lọc trạng thái chỉ có "Tất cả" và các mã danh mục. Đổi vi ↔ en: tiêu đề cột, nhãn danh mục, lựa chọn, thông báo đều đổi | cùng tệp | Luôn dùng `label_vi` → nhãn en sai |
| 12-14 | `[Hồi quy]` Phiên có thêm `equipment.view_sensitive`, DTO giả có bốn khóa giá mang số nhận dạng: số đó không có trong DOM, không có cột giá trong hộp chọn cột | cùng tệp, `expectSafe` | – |

**Tra nhanh**

| Ca | Khẳng định | Tầng kiểm/helper | Đối chứng |
|---|---|---|---|
| 12-L1 | Bốn `result`, vi và en, mỗi cái đúng câu và đúng số máy. `KHONG_CON_SU_DUNG` với trạng thái có mã hiện nhãn, với `null` hiện "chưa khai trạng thái" | `EquipmentLookup.test.tsx` | Bỏ nhánh `null` → không có câu "chưa khai" |
| 12-L2 | Gõ `'  00123 '`, bấm Tra: query có đúng chuỗi đó, kiểu chuỗi. Chọn Terminal No.: `no_type` là 2 | cùng tệp | `trim` khi gửi → mất khoảng trắng. Dùng hằng 1 → sai loại |
| 12-L3 | Không truyền `onOpen`: không có nút mở. Có truyền: nút gọi với đúng `equipment_id` | cùng tệp | Bỏ điều kiện `onOpen` → có nút |
| 12-L4 | `NHIEU_KET_QUA` 50 máy: có câu giới hạn. 49 máy: không có | cùng tệp | Bỏ điều kiện độ dài → 49 máy cũng có câu |
| 12-L5 | API trả 400: lỗi gắn vào ô mã qua `aria-describedby`, không có `ErrorState`. Sửa mã thì hết lỗi | cùng tệp | Bỏ nhánh 400 → hiện `ErrorState` |
| 12-L6 | `[Hồi quy]` Enter ở ô mã chỉ gửi GET tra mã, 0 GET `/equipment` mới | `EquipmentListPage.test.tsx` | – |

**Bất đồng bộ** Tệp `EquipmentListPage.sync.test.tsx`, riêng S6–S9 ở `EquipmentLookup.test.tsx`. Phản hồi điều khiển bằng `createDeferred`.

| Ca | Dữ liệu dựng và khẳng định | Tầng kiểm/helper | Đối chứng |
|---|---|---|---|
| 12-S1 | `[Hồi quy]` Lọc A giữ GET, sang B, trả B, trả A. Dòng và tổng là của B | Vitest | – |
| 12-S2 | Giữ GET tùy chọn. Tìm S/N `00099`. Trả tùy chọn có `equipment_status`. Không GET nào có `equipment_status`, ô S/N còn nguyên | Vitest | Bỏ `setFiltersInitialized(true)` trong `applyFilters` → lọc bị đè |
| 12-S3 | Hai ca 403 và 404, đều sau khi đã có dữ liệu: `getQueryData` là `undefined`, mất dòng và tổng, số GET không tự tăng, "Thử lại" tăng đúng 1 | Vitest | Bỏ `!isDenied` khỏi `enabled` → có GET tự phát |
| 12-S3b | Lọc A trả 403, sang lọc B thành công, quay lại lọc A (API nay trả 200): thêm đúng 1 GET của A, có dòng, không có `ErrorState` | Vitest | Bỏ `listDenied.retry()` trong `applyFilters` → 0 GET, lỗi cũ hiện lại |
| 12-S3c | Chi nhánh của khách 20 trả 403, sang khách 21, quay lại khách 20 (API nay trả 200): thêm đúng 1 GET chi nhánh của khách 20, ô mở và có chi nhánh 31 | Vitest | Bỏ `branchesDenied.retry()` khi đổi khách → 0 GET, ô vẫn khóa |
| 12-S4 | Tải nền trả 500: có `ErrorState`, không còn dòng cũ, ô lọc và chữ nháp giữ nguyên | Vitest | Bật `keepStaleData` của `ListStates` → dòng cũ còn |
| 12-S5 | `[Hồi quy]` Ở trang 2 có lọc và kết quả tra, giữ GET. Tăng thế hệ và `scopeSeq`, xóa cache, trả GET cũ: GET mới không lọc, kết quả tra mất, dữ liệu cũ không vào cache | Vitest, helper dựng `key={scopeSeq}` | – |
| 12-S6a | Có kết quả mã A, sửa ô thành B mà chưa tra: kết quả A mất | Vitest | Bỏ `setSubmitted(null)` khi sửa ô → còn kết quả A |
| 12-S6b | `[Hồi quy]` Giữ GET A, tra B, trả B rồi trả A: chỉ có B | Vitest | – |
| 12-S7a | Tra lại đúng mã vừa có kết quả: số GET tăng 1 | Vitest | Bỏ nhánh `refetch()` → 0 GET mới |
| 12-S7b | Trong lúc GET lần hai chờ: chữ "Đang tra", không có `lookup-result` cũ | Vitest | Chỉ xét `isPending`, bỏ `isFetching` → kết quả cũ còn |
| 12-S8 | Hai ca 403, 404 khi tra lại: `getQueryData` là `undefined`, kết quả mất, số GET không tự tăng. Bấm thẳng "Tra mã" khi đang báo từ chối: thêm đúng 1 GET | Vitest | Bỏ `useDeniedQuery` ở khối tra → cache còn. Bỏ `denied.deniedError === null` khỏi `enabled` → có GET tự phát. Khóa nút theo `isPending` mà không xét từ chối trước → 0 GET khi bấm |
| 12-S8b | Tra A bị 403, sửa ô rồi gõ lại đúng A và tra (API nay trả 200): thêm đúng 1 GET, có kết quả | Vitest | Bỏ `denied.retry()` khi sửa ô → 0 GET, lỗi cũ hiện lại |
| 12-S9 | **Đã có kết quả**, gửi biểu mẫu lần hai và giữ GET, gửi lần ba bằng `fireEvent.submit(form)`: tổng 2 GET | Vitest | Bỏ chặn `isFetching` trong hàm gửi → 3 GET |
| 12-S10 | `[Hồi quy]` Rời màn khi GET chờ: `signal.aborted` là `true` | Vitest. `Captured` không giữ `signal`, lấy từ `vi.mocked(http.request).mock.calls` (tham số thứ ba) | – |
| 12-S11 | Ca riêng cho trạm, chi nhánh, mức SLA, một nhóm danh mục: đang lọc theo ô đó rồi nguồn trả 403. Ô khóa, hiện "Giá trị đang lọc", không hiện id hay tên cũ, danh sách còn dòng, "Thử lại" gửi đúng 1 GET của nguồn đó | Vitest | Bỏ `withCurrentOption` ở từng ô → mất nhãn trung tính |
| 12-S12 | `[Hồi quy]` Giữ GET chi nhánh khách 20, đổi sang 21, trả 21 rồi trả 20: lựa chọn là của 21 | Vitest | – |

Ca 12-S9 phải dựng trên kết quả đã có. Ở lần tra đầu, TanStack Query tự gộp hai lần gọi khi chưa có dữ liệu, nên bỏ chặn vẫn xanh.

**Playwright** `e2e/real/equipment.spec.ts`

| Ca | Khẳng định | Tầng kiểm/helper | Đối chứng |
|---|---|---|---|
| 12-E1 | `[Hồi quy]` Trạm cha A, trạm con A1, trạm cháu A2, trạm ngoài B. 1 máy ở A, 51 ở A1, 1 ở A2, 2 ở B. COORD gán A, không lọc: đủ 53 máy qua hai trang, ID và tổng trên màn khớp API, không có ID máy ở B | `createFourLevelStationTree`, `expectUiIdsMatchApi`, `expectExactIdSet` | – |
| 12-E10 | `[Hồi quy]` Lọc trạm gồm trạm con, cháu, cùng dữ liệu 12-E1. ADMIN (thấy mọi trạm) lọc A: đúng 53 máy của A, A1, A2 qua hai trang, không có máy ở B. Lọc A1: đúng 52 máy của A1, A2, không có máy ở A. Lọc A2: đúng 1 máy. COORD gán A1 lọc A1: đúng 52 máy. Tập ID so với tập dựng sẵn **và** API, tổng khớp | như 12-E1. Dùng ADMIN vì với COORD gán A, lọc A trùng kết quả không lọc nên không phát hiện được lọc bị bỏ | Phần API do `apps/api/test/m3/equipment-scope.e2e.test.ts:519–630` giữ. Vitest 12-2 giữ phần gửi `station_id` |
| 12-E2 | Từng lọc trong 13 lọc và tổ hợp VTM với chưa có SLA: tập ID trên màn bằng tập dựng sẵn **và** bằng API. Có máy không chi nhánh, không trạng thái, không SLA. Máy trống trạng thái có mặt khi không lọc, vắng mặt khi lọc một trạng thái. Có ca rỗng | `expectExactIdSet` với ID viết từ dữ liệu dựng | Vitest 12-2 giữ đối chứng |
| 12-E3 | Ca 12-9 trên trình duyệt thật. Thêm: từ `/thiet-bi` sang `/tai-khoan` rồi mới đăng xuất (đăng xuất thay mục lịch sử hiện tại, `router.tsx:288–290`), người khác đăng nhập, Back tới `/thiet-bi` thì lọc mặc định, không còn ID nào ngoài phạm vi người mới | `page.goBack()`, bắt request đầu | Vitest 12-9 giữ đối chứng |
| 12-E4 | `loginWithPermissions({ permissions: ['equipment.view'] })`: 0 GET `/customers`, `/customers/*`, `/sla/levels`. Ba ô khách hàng, chi nhánh, mức SLA khóa và nêu đúng quyền thiếu, vi và en. Bảng vẫn hiện tên khách, chi nhánh, mức SLA. Lọc `has_sla` vẫn chạy. Không kiểm phần giữ `customer_id`: bản nhớ chỉ nằm trong bộ nhớ, trình duyệt thật không dựng được | `trackGets` | Vitest 12-6 |
| 12-E5 | Lưu cột và lọc khi có mã tìm, ID và `has_sla=false`, tải lại: chỉ còn lọc Q5. GET `/me/preferences` khớp | `apiCall` | Vitest 12-11 |
| 12-E6 | `[Hồi quy]` Cùng một máy có giá, ba phiên: WEB có `equipment.view_sensitive`, WEB thiếu, APP có quyền. Chỉ phiên đầu có bốn khóa giá trong JSON danh sách. Tra mã ở cả ba phiên không có khóa giá, BIOS. Kiểm bằng `Object.hasOwn` | `apiCall`, `loginWithPermissions({ clientType })`, `expectSafe` | – |
| 12-E7 | Máy `00123<đuôi>` và `123<đuôi>`: tra mỗi mã ra đúng một máy. Mã có khoảng trắng biên vẫn ra. Bốn `result` trên màn, `NHIEU_KET_QUA` bằng hai máy khác khách cùng Terminal No. COORD của A tra máy ở B: `KHONG_TIM_THAY`. Một máy ở A và một ở B cùng Terminal No.: COORD thấy `TIM_THAY` với đúng một máy | e2e | Vitest 12-L1, L2 |
| 12-E8 | `[Bố cục]` Trang, hộp cột, từng kết quả tra, danh sách có tên dài ở bốn khổ: không tràn, thấy ô cuối và nút phân trang sau khi cuộn. Hai khổ điện thoại đo vùng bấm và cỡ chữ ô nhập từ 16px | `expectNoOverflowInPageAndDialogs`, `expectInViewport`, `expectAllTouchTargets`, `VIEWPORTS` | – |
| 12-E9 | `[Hồi quy]` `/thiet-bi` của bản mẫu còn chạy | `e2e/trang-mau.spec.ts` | – |

**Trợ giúp kiểm thử mới**

```ts
// apps/web/test/helpers/equipment.tsx, theo khuôn test/helpers/customers.tsx
// Nhập lại từ './customers': NOT_HANDLED, apiError, choose, pageShows, queryIs, settle, refetchInBackground và kiểu Captured, CustomerHandler. Không sửa tệp đó.
export const ME_ID = 5;
export function makeEquipment(overrides?: Partial<EquipmentListItemDto>): EquipmentListItemDto;   // version: 1, không có khóa giá
export function makeLookupItem(overrides?: Partial<LookupItem>): LookupItem;
export const CATALOG_ITEMS: Record<EquipmentCatalogGroup, CatalogItemDto[]>;     // mỗi nhóm có ít nhất một mã đã ngừng
export interface EquipmentMockOptions {
  equipment?: EquipmentListItemDto[]; lookup?: EquipmentLookupResponse;
  preference?: Partial<UserPreferenceDto>; handler?: CustomerHandler;
}
export function mockEquipmentApi(options?: EquipmentMockOptions): {
  requests: Captured[]; gets: (path: string) => Captured[]; preferenceWrites: () => Captured[];
};
export function equipmentSession(permissions?: Permission[]): FakeSessionController;   // mặc định equipment.view, customer.view, sla.manage
export function renderEquipment(options?: { session?: FakeSessionController; queryClient?: QueryClient }):
  RenderResult & { session: FakeSessionController; queryClient: QueryClient; router: () => { pathname: string; search: string; hash: string; state: unknown; navigate: (to: string | -1) => void } };
export function setupEquipmentTests(): void;                                            // beforeAll, beforeEach, afterEach như setupCustomerTests

// apps/web/e2e/real/equipment.fixture.ts. ApiCallFn từ teams.fixture, bọc lỗi bằng safely của users.fixture
export interface EquipmentSeed {
  serial_no: string; customer_id: number; station_id: number; terminal_no?: string | null; equipment_type?: string;
  branch_id?: number | null; equipment_status?: string | null; service_status?: string | null;
  sla_level_id?: number | null; contract_no?: string | null; list_price?: number;
}
export function createEquipmentViaApi(apiCall: ApiCallFn, session: RealSession, seed: EquipmentSeed): Promise<EquipmentDetailDto>;
export function listEquipmentViaApi(apiCall: ApiCallFn, session: RealSession, filter: Readonly<Record<string, string>>, page: number): Promise<Page<EquipmentListItemDto>>;
export function lookupViaApi(apiCall: ApiCallFn, session: RealSession, noType: 1 | 2, code: string): Promise<EquipmentLookupResponse>;
export function openEquipmentPage(page: PwPage): Promise<void>;
export function readEquipmentRowIds(page: PwPage): Promise<number[]>;
export function readEquipmentTotal(page: PwPage): Promise<number>;
```

`renderEquipment` dựng hai route: `/thiet-bi` lấy từ `managementRoutes` và `/tai-khoan` là trang trống, có `key={scopeSeq}` như `ProtectedShell`. Máy chủ giả lọc và phân trang thật theo query để tổng và dòng khớp nhau. Nó trả sẵn: khách 20 và 21, chi nhánh 31 của khách 20 và 41 của khách 21, bốn trạm (cha, con, cháu và một trạm ngoài; lọc `station_id` giả cũng gồm trạm con, cháu như API), hai mức SLA (một đã ngừng), bốn nhóm danh mục, tùy chọn EQ-01. Yêu cầu ngoài danh sách thì ném lỗi, như `mockCustomerApi`.

**Dữ liệu e2e** Trạm dùng `createFourLevelStationTree` (`level1` là A, `level2` là A1, `level3` là A2, `otherRoot` là B). Số máy: A 1, A1 51, A2 1, B 2, dùng chung cho 12-E1 và 12-E10. Các ca khác dựng máy trên cây trạm riêng để không lệch số đếm. Model `I60XL`, `H68VL` thuộc dòng VTM, `CDMP5500` thuộc CDM, `CM200` không có dòng (`apps/api/src/migrations/0011_seed_m3_equipment_catalog.sql:9,24–27`). Mức SLA lấy id từ `GET /sla/levels`. Máy có module dựng bằng `POST /equipment/import-modules` với `buildMinimalTextXlsx`, theo `e2e/real/audit.spec.ts:228–244`. Hàm `createEquipment` của `audit.fixture.ts:231` cố định nhiều trường nên không dùng. Khách hàng và chi nhánh dựng bằng `createCustomer`, `createBranch` của `customers.fixture.ts:38,45`, không dùng bản của `audit.fixture.ts` vì bản đó đưa tên vào câu lỗi.

#### 11. Bẫy

- Không ép mã thành số, không tính lại tổng hay lọc lại sau phân trang.
- `GET` tra mã khớp **chính xác**, lọc danh sách khớp **một phần**. Không dùng lẫn hai API.
- Không tự gom id trạm con ở web, không gửi nhiều `station_id`, không lọc lại theo trạm sau khi nhận. Máy chủ lo phần trạm con, cháu (#164).
- Không nhập gì từ `pages/tickets/`, `pages/samples/`, kể cả một hàm định dạng: `test:build` sẽ đỏ (`build-no-mock.test.ts:179–197`).
- `enabled: false` không xóa dữ liệu trong cache. Trước khi khởi tạo và khi bị từ chối phải tự coi là không có dữ liệu.
- `refetch()` vẫn chạy khi truy vấn bị tắt. Nút thử lại của nguồn bị từ chối phải đi qua `denied.retry()`, dùng `toSourceState(...).retry`.
- `Select` của Mantine nhớ nhãn cũ khi nguồn mất. Dùng `withCurrentOption`.
- `CustomerPicker` có ô chữ riêng, đã chặn Enter. Vẫn không lồng nó vào `<form>` của ba ô mã.
- `Badge` dùng `component="span"`, nút không gửi biểu mẫu có `type="button"`. Khóa đếm có `_one`, `_other`.
- Không ghi mã đang tìm vào URL, `history.state`, `localStorage`, log hay tên tệp ảnh.
- Dữ liệu tự dựng. Mọi so sánh có thể in dữ liệu dùng `expectSafe`, `expectExactIdSet`.
- Khóa `samples:equipment.columns.equipmentType` của bản mẫu ghi "Dòng máy" cho loại máy. Không chép sang màn thật, không sửa bản mẫu trong task này.

#### 12. Các bước

Mỗi bước: viết ca, chạy đỏ, viết mã, chạy xanh, commit.

1. Client: kiểu, ba hàm, export. Ca 12-C1 đến C4.
2. `equipment-filters.ts`. Ca 12-F1 đến F9.
3. Phần dữ liệu của `test/helpers/equipment.tsx` (`ME_ID`, `makeEquipment`, `makeLookupItem`, `equipmentSession`), rồi `useEquipmentLookup`. Ca 12-W1 đến W3.
4. Bản dịch, phần còn lại của `test/helpers/equipment.tsx`, `useEquipmentCatalogs`, `EquipmentFilters`, `EquipmentListPage`, route. Ca 12-1 đến 12-14, cả 12-8b. Chạy `pnpm --filter @vpm/web test:build` ngay sau bước này.
5. `EquipmentLookup`, gắn vào trang. Ca 12-L1 đến L6.
6. Ca bất đồng bộ 12-S1 đến S12, cả S3b, S3c, S8b.
7. E2E 12-E1 đến E10, ảnh, `pnpm check:test-safety`, lệnh B, mở PR vào `dev`.

**Kiểm tra xong** Trong lúc làm chỉ chạy tệp liên quan: `pnpm --filter @vpm/web exec vitest run <tệp> -t "<ID>:"`, `pnpm --filter @vpm/api-client exec vitest run test/equipment.test.ts`, `pnpm --filter @vpm/web e2e:real equipment.spec.ts`. Trước khi mở PR chạy B và `pnpm check:test-safety`. PR có bảng `ID | tệp:dòng ca | điều kiện đã bỏ (tệp:dòng) | dòng FAIL thật`.

**Ảnh** Bộ lọc đang có lọc, danh sách có máy thiếu mức SLA, bốn kết quả tra nhanh, ô bị khóa do thiếu quyền. Hai khổ 1440×900 và 390×844, đủ vi/en. Không chụp giá.

#### 13. Để lại cho task sau

| Task | Phần để lại | Task 12 chuẩn bị sẵn |
|---|---|---|
| 13 | Mở chi tiết từ dòng và từ kết quả tra, nút tạo máy, trang `/thiet-bi/:id` | `EquipmentLookup.onOpen`, `useListView` giữ trang và lọc khi Back, `EquipmentListPage` chưa truyền `actions` |
| 13 | Hai hộp sửa dùng lại nguồn danh mục, nhãn, ngày | `useEquipmentCatalogs`, `EquipmentCatalogs`, `catalogLabel`, `withCurrentOption`, `FilterOption`, `formatDateOnly`, khóa dịch `equipment:lookup.open`, `lookup.openItem`. Kiểm thử: `makeEquipment`, `CATALOG_ITEMS`, `renderEquipment`, `createEquipmentViaApi`, `openEquipmentPage` |
| 13 | Khi thêm hộp tạo vào EQ-01, việc lùi trang phải chờ thêm hộp đóng và GET sau ghi | Điều kiện lùi trang ở mục 5. 13B thêm `modal === null` và `useSettledQuery` như `CustomersPage.tsx:133,150–152` |
| 13 | Khóa `getEquipment`, `getEquipmentModules`, `getEquipmentContacts`, `getEquipmentTickets`, `getEquipmentLog` | Cùng nhóm `['equipment']`, nên lệnh ghi của Task 13 làm mới luôn danh sách và tra nhanh |
| 13 | Giá, mật khẩu BIOS | Không hiện gì ở EQ-01 (giá: quyết định 2, mục 14) |
| 14 | Nút xuất Excel, `exportEquipment`, tải Blob, nhập tệp | `appliedQuery` trong `EquipmentListPage` và `toEquipmentExportQuery`. Task 14 gọi `exportEquipment(http, toEquipmentExportQuery(appliedQuery), signal)` ngay trong tệp này. Tệp xuất khi lọc trạm cũng gồm trạm con, cháu nhờ #164 |

Task 12 không gắn liên kết hay nút nào dẫn tới `/thiet-bi/:id`, `/thiet-bi/nhap` hoặc màn tạo ticket.

#### 14. Quyết định của chủ dự án

**23/12/2026**

1. **Lọc trạm gồm cả trạm con, cháu**, trong phạm vi trạm của người xem. API đã sửa ở #164, đã có trên `dev`. Xuất Excel dùng chung điều kiện lọc nên cũng theo quy tắc này. Ca 12-2, 12-E10.
2. **EQ-01 không hiện giá**, kể cả với người có `equipment.view_sensitive`. Ca 12-14.
3. **Chưa lọc máy trống trạng thái.** Máy đó vẫn hiện khi không lọc trạng thái. Ca 12-13, 12-E2.

**24/12/2026.** Không quyết định nào làm đổi việc của Task 12:

| Quyết định | Quan hệ với Task 12 |
|---|---|
| QĐ-b: nhật ký của máy hiện giá cũ và mới cho người được xem giá | Chỉ ở EQ-02 (Task 13). EQ-01 vẫn không hiện giá |
| QĐ-e: xuất tệp có giá thì ghi nhật ký | Issue #171, máy chủ. `toEquipmentExportQuery` không đổi |
| QĐ-f: GĐ1 chưa cho KTV, trưởng nhóm KTV xem nhật ký và xuất dữ liệu | EQ-01 của Task 12 không có nhật ký hay nút xuất. Đặc tả 3.3 đã sửa ở #172 |
| #167: PUT liên hệ của máy gửi `{ contact_ids, base_contact_ids }`, PUT máy gửi `base_version` | EQ-01 không ghi máy. Chỉ cần `version: 1` trong dữ liệu giả |
| QĐ-a, QĐ-c, QĐ-d (nhập Excel), #154 (lịch làm việc) | Không liên quan |

**Câu hỏi cho chủ dự án** Không còn.

### Task 13 – EQ-02 chi tiết, tạo, sửa thiết bị, BIOS và liên hệ

**Phức tạp.** FR-M2-03, FR-M3-01, 04, 05, D3, D37, D46–D49, Q4. Phần máy chủ đã gộp đủ vào `dev`: **13V** (#167) và **13N** (#173). Còn hai PR web: **13A** (client, hook, hai hộp sửa) làm trước (Task 12 đã gộp), **13B** (màn EQ-02, nối EQ-01, e2e) làm sau 13A.

**Quyết định của chủ dự án 23/12/2026** áp cho cả bản này:

- **QĐ1.** Không có ô giá trên màn EQ-01, EQ-02 (xem, tạo, sửa). Bốn giá vẫn ở CSDL, tệp Excel nhập và xuất, quyền xem như cũ. BIOS giữ như kế hoạch.
- **QĐ2.** Chặn hai người ghi đè. Sửa máy: gửi `base_version`. Liên hệ của máy: gửi `base_contact_ids` (tập id lúc mở hộp), **không** dùng `version` của máy. Lệch thì 409 `STALE_VERSION`. Đã có trên `dev`.
- **QĐ3.** PUT không gửi giá thì giữ nguyên, gửi `null` rõ ràng mới xóa. Người không được xem giá vẫn không được gửi giá. Đã có trên `dev`.
- **QĐ4.** Máy đang gắn mức SLA đã ngừng vẫn sửa được ô khác khi giữ nguyên mức đó. Chỉ cấm gán mới mức đã ngừng. Đã có trên `dev` cho PUT.

**Quyết định 24/12/2026** có liên quan tới Task 13:

- **QĐ-a.** Nhập Excel: máy gắn mức SLA đã ngừng mà ô mức SLA để trống thì cho qua, giữ nguyên mức; ô ghi đúng tên mức đã ngừng mà máy **đang gắn** cũng cho qua (chốt thêm 24/12/2026). Gán mới mức đã ngừng vẫn `SLA_LEVEL_INVALID`. Đã có trên `dev` (#173).
- **QĐ-b.** Nhật ký của máy hiện giá cũ và giá mới cho người có quyền xem giá. Đây là ngoại lệ duy nhất của QĐ1 trên EQ-02. Máy chủ đã làm đúng như vậy.
- **QĐ-f.** KTV và trưởng nhóm KTV chưa được xem nhật ký và xuất dữ liệu ở GĐ1. Đặc tả 3.3 đã ghi (#172). Mã không phải đổi, xem mục 14.

QĐ-c, QĐ-d (nhập Excel) thuộc Task 14. QĐ-e (ghi nhật ký khi xuất tệp có giá) làm ở #171.

**Đã đối chiếu** `dev` tại `ba8ba2f` (24/12/2026), đã có 10A, 10B, #164, 13V (#167), 13N (#173), đặc tả 3.3 (#172) và SLA-02 (#175). Task 12 (#180) và #177 (#178) đã gộp: tên và số dòng của Task 12 đối chiếu với `dev` tại `b2866c4` (xem bảng Task 12 ở mục 2). `M3/` là `apps/api/src/modules/m3-equipment/`. Đường dẫn khác theo Ràng buộc chung.

#### 1. Đọc trước

- K1–K10, dòng EQ-02 của bảng route, Q4, Quy ước tệp cho Task 6–14, cả **Giao thức mở sửa và lưu có `base_version`**.
- `docs/thiet-ke/giao-dien/khung-crud.md` mục 3.2, 3.3, 3.6 và **3.7 (ranh giới bí mật)**.
- Đặc tả mục 3.3 (đoạn "Trường nhạy cảm của thiết bị"), 5.3, 6.2 ("Phiên bản bản ghi"), 6.3.
- Màn mẫu trên `dev`: `pages/customers/{CustomerDetailPage,BranchesPanel,BranchFormModal,ContactsPanel,useRecordModal,WriteFeedback}`.

#### 2. Hiện trạng, dùng lại

| Thứ | Chỗ | Ghi chú |
|---|---|---|
| `runScopedWrite`, `useScopedWrite`, `useScopedWriteState`, `acknowledgeScopedReload` | `queries/scoped-write.ts:117–156,244` | Không truyền `lockId` thì không khóa, không có pha |
| `useScopedQuery`, `useSessionReady` | `queries/scoped-query.ts:25`, `session/useSessionReady.ts:41` | Tự kiểm quyền và thế hệ. **Cấm dùng cho BIOS** |
| `useDeniedQuery`, `toSourceState`, `useLatestRecord`, `SourceError`, `missingPermissionText` | `pages/users/` | |
| `isStaleVersionError` | `api/stale-version.ts:4` | Chỉ xét mã lỗi, nên dùng được cho cả 409 của liên hệ, vốn không có `details` |
| `AuditTable`, `auditKeys` | `components/AuditTable.tsx:55–74`, `queries/audit.ts:7` | Nhận `columns`. Bỏ `entity_id` vì luôn là máy đang xem. Rỗng thì tự hiện câu `audit:empty` nói về bộ lọc, nên phải bọc `ListStates` (mục 6) |
| `useListPreferences`, `ListPreferences` | `queries/preferences.ts:211`, `components/ListPreferences.tsx:23` | `EQ-02` hợp lệ theo `SCREEN_CODE_RE` (`packages/shared/src/schemas/me.ts:6`) |
| `FormModalShell`, `ListStates`, `ResponsiveRecords`, `AdminAlert` | `components/admin/` | |
| `mapApiErrorToForm(t, error, { fields, codeToField })` | `i18n/form-errors.ts:15–57` | 409 **không** đi qua `codeToField`, chỉ nhận `details.field` |
| `EQUIPMENT_SENSITIVE_FIELDS` | `packages/shared/src/catalog.ts:68` | Bốn khóa giá. Màn chỉ dùng để biết phiên này có được xem phần nhạy cảm không, không hiện giá |
| `formatUserDateTime(value, fallback)` | `pages/users/user-helpers.ts:4` | Không nhập gì từ `pages/tickets/`: `build-no-mock.test.ts:179–197` cấm trong bản thường |
| `nav:equipmentDetail` vi và en | `i18n/{vi,en}/nav.json:17` | Không sửa `nav.json` |

**Của Task 10, đã có trên `dev`**

| Thứ | Chỗ | Ghi chú |
|---|---|---|
| `useRecordModal<T>({ queryKey, query, isDenied, write })` | `pages/customers/useRecordModal.ts` | Trả `modal, saved, dismissSaved, submitError, hasConflict, isSaving, isLocked, needsReload, open, close, latestLoaded, submit`. `T` đang đòi `{ id; name }`. Chỉ coi `STALE_VERSION` là xung đột (dòng 176), 13A thêm tham số `isConflict` (mục 5.2). `saved` có ngay khi PUT 200, trước khi GET đọc lại xong |
| `useFieldErrors(fields, submitError)` | `pages/customers/useFieldErrors.ts` | `clear(...fields)` nhận nhiều ô. Chưa nhận `codeToField` |
| `SavedNotice({ name, needsReload, onReload, onDismiss, action? })`, `ConflictAlert`, khóa dịch `customers:sync.*`, `customers:contact.*` | `pages/customers/WriteFeedback.tsx`, `i18n/{vi,en}/customers.json` | `needsReload` đúng thì hiện dải vàng, sai mà có `name` thì hiện dải xanh |
| `CustomerWriteBase`, `useListContacts(customerId, query?, enabled?)`, `customersKeys.listContacts`, `useListBranches` | `queries/customers.ts` | `useListContacts` tự kiểm `customer.view`, lọc bằng `q`. `useListBranches` **không** tự kiểm quyền |
| `CustomerPicker` | `components/CustomerPicker.tsx:28–41` | Tự kiểm `customer.view` |
| `makeContact(overrides)`, `advanceClock`, `choose`, `settle`, `NOT_HANDLED`, `apiError`, `pageShows`, `Captured`, `CustomerHandler` | `test/helpers/customers.tsx` | Dùng lại, không khai lại |

**Của Task 12, đã gộp, đối chiếu với `dev` tại `b2866c4`.** Trước khi viết mã, mở lại tệp trên `dev` và so chữ ký. Khác thì dừng, hỏi trưởng nhóm.

| Thứ | Chỗ | Ghi chú |
|---|---|---|
| `catalogLabel(items \| undefined, code, language)`, `withCurrentOption(options, value \| null, fallbackLabel)`, `FilterOption`, `formatDateOnly(value \| null, fallback)`, `EQUIPMENT_PAGE_SIZE` | `pages/equipment/equipment-filters.ts` | |
| `useEquipmentCatalogs(enabled): EquipmentCatalogs` | `pages/equipment/useEquipmentCatalogs.ts` | `Record<EquipmentCatalogGroup, SourceState<CatalogItemDto[]>>`, chỉ bốn nhóm `EQUIPMENT_STATUS`, `SERVICE_STATUS`, `EQUIPMENT_TYPE`, `EQUIPMENT_LINE`. **Không có `OS`** |
| `EquipmentLookup({ catalogs, onOpen? })` | `pages/equipment/EquipmentLookup.tsx` | `catalogs` bắt buộc. Có `onOpen` thì mỗi kết quả có nút "Mở chi tiết". Trang đang dựng `<EquipmentLookup catalogs={catalogs} />`, chưa truyền `onOpen` |
| `EquipmentListPage` | `pages/equipment/EquipmentListPage.tsx` | `FILTERS_PENDING` chỉ có `source`, `error`, **chưa có `query`**. Lùi trang khi `isPastLastPage && equipmentQuery.fetchStatus === 'idle'`. Vùng nút ở tiêu đề là `<Group wrap="wrap" gap="xs">` đang chứa `ListPreferences`. `ResponsiveRecords` chưa có `actions` |
| `EquipmentFilters` | `pages/equipment/EquipmentFilters.tsx` | Mẫu cặp `useDeniedQuery` và hook cho trạm, chi nhánh, mức SLA. `SourceSelect` trong đó **không** xuất |
| `equipmentKeys.listEquipment`, `lookupEquipment` | `queries/equipment.ts` | |
| Khóa dịch `equipment:fields.*`, `filters.inactive`, `filters.branchNeedsCustomer`, `list.noSla`, `emptyValue`, `lookup.open`, `lookup.openItem`, `lookup.actionsHeader` | `i18n/{vi,en}/equipment.json` | `filters.inactive` là "{{label}} (đã ngừng dùng)" |
| `ME_ID`, `makeEquipment`, `makeLookupItem`, `CATALOG_ITEMS`, `mockEquipmentApi`, `equipmentSession`, `renderEquipment`, `setupEquipmentTests`, `LIST_KEY`, `rowIds`, `waitForRows`, `control`, `cell`, `lookUp`, `waitForLookup` | `test/helpers/equipment.tsx` | `mockEquipmentApi` **ném lỗi** với mọi lệnh ghi (trừ `PUT /me/preferences`) và route lạ, kể cả `/catalog/OS`. `renderEquipment` chỉ dựng `/thiet-bi` và `/tai-khoan`, không nhận đường dẫn |
| `createEquipmentViaApi`, `openEquipmentPage`, `readEquipmentRowIds` | `e2e/real/equipment.fixture.ts` | Đã có mã, khớp tại `b2866c4`. Chữ ký lấy từ Task 12 mục 10 trong `docs/plans/gd1/1-4-giao-dien-quan-tri.md:2237–2242` |

#### 3. Hợp đồng máy chủ đã kiểm

| Hợp đồng | Chỗ |
|---|---|
| `GET /equipment/:id`, `/modules`, `/contacts`, `/log`, `/tickets` cần `equipment.view`. `POST`, `PUT /:id` cần `equipment.manage`. `PUT /:id/contacts` cần `contact.manage`. `GET /:id/bios-password` cần `equipment.view_sensitive` | `M3/equipment.controller.ts:156–239` |
| Mọi route con ngoài phạm vi trạm trả 404 `NOT_FOUND`, giống máy không có | `M3/equipment.service.ts:184–204` |
| PUT **thay toàn bộ**. Bỏ khóa tùy chọn thì schema điền `null`, trừ bốn giá và BIOS (vẫn là vắng mặt). Schema tạo có 30 khóa: 25 khóa thường, `bios_password`, bốn giá. Schema sửa thêm `base_version` bắt buộc. Khóa lạ bị 400 (`strictObject`) | `packages/shared/src/schemas/equipment.ts:127–166` |
| PUT máy lệch `base_version`: 409 `STALE_VERSION`, có `details.current_version`. Kiểm ngay sau phép 404 của máy, trước phép kiểm trạm mới | `M3/equipment.service.ts:912–926`, `common/record-version.ts` |
| `version` có trong danh sách và chi tiết, mọi phiên đều thấy. Có đổi thật thì tăng 1, kể cả chỉ đổi giá hay BIOS | `M3/equipment-dto.ts:82`, `M3/equipment.service.ts:1025–1061,1099` |
| Bốn giá chỉ **có khóa** trong DTO khi phiên không phải `APP` và có `equipment.view_sensitive` | `M3/equipment.service.ts:97–99`, `M3/equipment-dto.ts:87–92` |
| Người thiếu quyền nhạy cảm hoặc phiên `APP` gửi bất kỳ khóa giá hay BIOS, kể cả `null`: 403, trước cả phép kiểm phiên bản. Không gửi thì giữ | `M3/equipment.service.ts:73–78,904–910` |
| Người **đủ** quyền mà bỏ khóa giá nào thì giữ giá đó, `null` mới xóa. Bỏ khóa BIOS: giữ. BIOS `null` hoặc `''`: xóa | `M3/equipment.service.ts:993–1023` |
| Nhập Excel luôn gửi đủ bốn giá khi người nhập được xem, ô trống lấy giá cũ. Có đổi thật thì tăng `version`, không đòi `base_version` | `M3/equipment-import.service.ts:1193–1201`, `M3/equipment.service.ts:573–579,689` |
| BIOS không bị cắt khoảng trắng, tối đa 256 ký tự | `schemas/equipment.ts:61` |
| Đọc BIOS ghi một dòng `BIOS_PASSWORD_VIEWED` mỗi lần, kể cả khi chưa đặt (trả `null`). Phiên `APP` luôn 403 | `M3/equipment.service.ts:1143–1179` |
| Trạm mới không có hoặc ngoài phạm vi: 404 `NOT_FOUND`, **không** có `details.field`, cùng mã với máy ngoài phạm vi | `M3/equipment.service.ts:747,921–926` |
| Trùng S/N: 409 `CONFLICT`, `details.field = 'serial_no'` | `M3/equipment.service.ts:849,1105–1110` |
| Đổi khách khi máy còn liên hệ: 422 `EQUIPMENT_HAS_CONTACTS`, `details.field = 'customer_id'`. Người khác vừa gắn liên hệ thì `version` không đổi, nên lỗi này đến thẳng, không qua 409 | `M3/equipment.service.ts:932–946` |
| `BRANCH_NOT_OF_CUSTOMER`, `CUSTOMER_NOT_FOUND`, `SLA_LEVEL_INVALID`: 422, không có `details.field` | `M3/equipment.service.ts:928–961` |
| PUT giữ mức SLA đã ngừng đang gán thì qua, gán mới thì 422 | `M3/equipment.service.ts:955–961`, `apps/api/test/m3/equipment.e2e.test.ts:993–1062` |
| Nhập Excel: ô mức SLA trống, hoặc ghi đúng tên mức máy đang gắn, thì giữ mức đó, kể cả đã ngừng (QĐ-a). Gán mới mức đã ngừng: `SLA_LEVEL_INVALID` | `M3/equipment-import.service.ts:700–733`, ca 13N-1 đến 13N-3 ở `apps/api/test/m3/import-equipment.e2e.test.ts:1347,1348,1404` |
| Mã danh mục đã ngừng nhưng đang dùng thì được giữ. Sai thì 422 có `details.field` | `M3/equipment.service.ts:963–991` |
| `PUT /contacts` thay cả tập. `contact_ids` tối đa 200, `base_contact_ids` bắt buộc, tối đa 1000, cả hai bỏ trùng, không xét thứ tự | `schemas/equipment.ts:170–176` |
| `PUT /contacts` khóa dòng máy `FOR UPDATE`, rồi so `base_contact_ids` với tập đang lưu. Lệch: 409 `STALE_VERSION`, **không** có `details`. Khớp mới xét id khác khách: 422 `CONTACT_NOT_OF_CUSTOMER`. Tập không đổi: 200, 0 nhật ký. Trả `ContactDto[]` | `M3/equipment.service.ts:1206–1299`, `common/record-version.ts` (`assertBaseIdSet`) |
| Gắn, gỡ liên hệ, nhập liên hệ và nhập module bằng Excel **không** tăng `version` của máy, không đụng dòng `equipment`. Nhập liên hệ cũng khóa dòng máy `FOR UPDATE` | `M3/equipment.service.ts:1253–1297`, `M3/equipment-import.service.ts:355–373,1553–1564,1858–1861`, ca 13V-6, 13V-8 ở `apps/api/test/m3/record-version.e2e.test.ts:303,344` |
| Không có route xóa liên hệ, sửa liên hệ không đổi khách. Vì vậy `CONTACT_NOT_OF_CUSTOMER` từ màn này chỉ xảy ra khi **khách của máy** vừa đổi | `apps/api/src/modules/m2-customers/` không có `@Delete`, `schemas/customers.ts:170–173` |
| Nhật ký gồm ba loại `equipment`, `equipment_module`, `equipment_contact`. Đủ quyền thì thấy giá cũ và mới (QĐ-b). Thiếu quyền thì che giá cả hai vế thành `***`, vế `null` giữ `null`. BIOS luôn che | `M3/equipment.service.ts:51,1301–1321`, `M3/equipment-dto.ts:175–198` |
| `updated_at` trong DTO chỉ chính xác đến **giây** | `packages/shared/src/time.ts:7–20` |

**Chỗ lệch giữa yêu cầu cũ của Task 13 và mã**

| Yêu cầu hoặc giả định cũ | Mã thật | Xử lý trong bản này |
|---|---|---|
| Hiện giá, "được phép sửa giá thì gửi đủ bốn giá" | – | **Bỏ theo QĐ1.** Màn không bao giờ gửi khóa giá, giá được giữ nhờ QĐ3 |
| Máy và liên hệ chung `version` | Máy so `version`, liên hệ so tập id. Sửa bên này không làm bên kia xung đột | Hai hộp có bản gốc riêng. Khóa ghi trên màn vẫn chung, vì lý do khác (mục 5.2, 7.2) |
| Đổi khách của máy khi hộp liên hệ đang mở thì nhận 409 | Đổi khách được thì máy không còn liên hệ. Hộp mở lúc máy chưa có liên hệ có `base_contact_ids` rỗng, vẫn khớp, nên lỗi là 422 `CONTACT_NOT_OF_CUSTOMER` | Hộp liên hệ coi mã này như xung đột: mời tải bản mới (mục 5.2, S11) |
| `GET /equipment/:id/tickets` dùng được ngay | `apps/web/test/build-no-mock.test.ts:62` cấm mọi chuỗi `/tickets` trong bản thường, nên `test:build` đỏ khi màn dùng hàm này | Sửa phép kiểm ở bước đầu của 13B, mã ở mục 5.5 |
| Một PR | Khoảng 30 tệp web | Hai PR web, mục 4. Phần máy chủ đã gộp riêng (#167, #173) |
| Liên hệ lấy từ `contacts` của DTO **hoặc** GET riêng | Cả hai trả đủ tập id, đều dùng làm `base_contact_ids` được (`M3/equipment.service.ts:170–182,1196–1204`). Chi tiết đọc máy và liên hệ trong cùng một giao dịch `repeatable read` (`:460–475`), nên khách của máy và liên hệ luôn khớp nhau | Chỉ dùng `detail.contacts`: hộp cần cả `customer_id` để tìm liên hệ, và màn chỉ có một nguồn phải đọc lại. Bỏ hàm và khóa `getEquipmentContacts` khỏi màn. Route đó vẫn được kiểm bằng API ở 13-E2 |
| "Phiên APP có quyền" trên web | `MeDto` không cho biết loại phiên | Coi là được dùng phần BIOS khi **vừa** có quyền **vừa** thấy đủ bốn khóa giá trong DTO (dấu hiệu máy chủ cho phiên này xem phần nhạy cảm) |

#### 4. Tách PR và tệp

Mỗi tệp thuộc đúng một PR. 13A chưa có màn để xem, nên ảnh và e2e nằm hết ở 13B.

**Đã gộp trên `dev`, không làm lại:** 13V (#167: migration `0015`, shared, `audit-diff`, `equipment.service.ts`, `equipment-dto.ts`, dữ liệu mẫu, đặc tả 6.2, 6.3, 9.1) và 13N (#173: `equipment-import.service.ts`, ca kiểm của nó, đặc tả 6.3).

**PR 13A – client, hook, hai hộp sửa**

| Tệp | Việc |
|---|---|
| `client/endpoints/equipment-detail.ts`, `client/index.ts`, `packages/api-client/test/equipment-detail.test.ts` | Tám hàm ở mục 5.2 |
| `queries/equipment-detail.ts`, `queries/equipment-detail.test.tsx` | Khóa, bốn hook đọc, ba hook ghi, hook đọc BIOS |
| `pages/equipment/equipment-form.ts`, `equipment-form.test.ts` | Logic thuần |
| `pages/equipment/useOsCatalog.ts` | Nguồn danh mục `OS` |
| `pages/equipment/EquipmentFormModal.tsx`, `EquipmentFormModal.test.tsx` | Hộp tạo, sửa máy |
| `pages/equipment/EquipmentContactsModal.tsx`, `EquipmentContactsModal.test.tsx` | Hộp gắn, gỡ liên hệ |
| `pages/customers/useRecordModal.ts`, `useRecordModal.test.tsx` (mới) | **Chỉ** hai việc: `T` còn đòi `{ id: number }`, thêm tham số tùy chọn `isConflict` (mục 5.2). Nơi gọi cũ không đổi |
| `pages/customers/useFieldErrors.ts` | Thêm tham số thứ ba, tùy chọn. Nơi gọi cũ không đổi |
| `i18n/{vi,en}/equipment-form.json` | Mục 9 |
| `test/helpers/equipment-form.tsx` | Trợ giúp Vitest |

**PR 13B – màn và nối EQ-01**

| Tệp | Việc |
|---|---|
| `pages/equipment/{EquipmentDetailPage,EquipmentInfoPanels,BiosPasswordDialog,EquipmentContactsPanel,EquipmentModulesPanel,EquipmentHistoryPanels,EquipmentLogPanel}.tsx` | Mới |
| `pages/equipment/{EquipmentDetailPage,EquipmentDetailPage.sync,BiosPasswordDialog,EquipmentPanels}.test.tsx` | Mới, mỗi tệp dưới khoảng 700 dòng |
| `pages/equipment/equipment-detail-columns.ts` | Mới |
| `apps/web/test/build-no-mock.test.ts` | Bỏ hai chuỗi cấm `'/tickets'`, `'/me/tickets'` (dòng 62–63), thay bằng `findTicketApiMatches` (mục 5.5). Giữ `'/reports/tickets'` (dòng 61). Task 15 dùng lại hàm này |
| `pages/equipment/EquipmentListPage.tsx`, `EquipmentListPage.open.test.tsx` (mới) | Nút mở dòng, `onOpen` của tra nhanh, nút và hộp tạo (mục 6, "Nối EQ-01") |
| `routes/management/equipment-detail.tsx` | Mới, mảng một phần tử |
| `i18n/{vi,en}/equipment-detail.json` | Mục 9 |
| `test/helpers/equipment-detail.tsx`, `e2e/real/{equipment-detail.spec,equipment-detail.fixture}.ts` | Mới |

Không sửa ở 13A, 13B: `test/helpers/{equipment,customers}.tsx`, kiểm thử của Task 12 (trừ khi gặp bẫy cuối mục 12), `queries/{equipment,customers,org,sla,preferences,scoped-query,scoped-write}.ts`, `components/**`, `pages/users/**`, `SessionProvider`, router, menu, `routes/management/equipment.tsx`, `errors.json`, `common.json`, `nav.json`, fixture chung, shared, máy chủ. Buộc phải sửa thì dừng và hỏi.

#### 5. Giao diện mã đã chốt

**5.1 Máy chủ**

Hiện trạng trên `dev` (#167, #173), màn dựa vào, không sửa:

```ts
// packages/shared/src/schemas/equipment.ts:162–176
export const updateEquipmentSchema = createEquipmentSchema.extend({ base_version: baseVersionSchema });
export type UpdateEquipmentInput = z.infer<typeof updateEquipmentSchema>;
export const updateEquipmentContactsSchema = z.strictObject({
  contact_ids: z.array(positiveIntId).max(200),
  base_contact_ids: z.array(positiveIntId).max(1000),   // tập id đang gắn lúc mở hộp, không phải version
});
export type UpdateEquipmentContactsInput = z.infer<typeof updateEquipmentContactsSchema>;
// EquipmentListItemDto có version: number (:225). LookupItem không có. PUT liên hệ trả ContactDto[].

// apps/api/src/common/record-version.ts
export function assertBaseVersion(label: string, baseVersion: number | null, currentVersion: number | null): void;
export function assertBaseIdSet(label: string, baseIds: readonly number[], currentIds: readonly number[]): void;
```

| Đường ghi | Đang chạy thế nào |
|---|---|
| Sửa máy | 401, 403 (quyền, trường nhạy cảm) → 400 → 404 → **409 `base_version`** → trạm mới 404 → luật 422 → không đổi thì trả bản hiện tại → tăng `version` |
| Sửa liên hệ của máy | 401, 403 → 400 → 404 → **409 tập id** → 422 khác khách → không đổi thì trả bản hiện tại → ghi. `version`, `updated_at` của máy giữ nguyên |
| Nhập Excel thiết bị | Không kiểm bản gốc. Có đổi thật thì tăng `version`. Giữ mức SLA đã ngừng máy đang gắn (QĐ-a) |
| Nhập Excel liên hệ, module, xem BIOS | Không tăng `version` |

`updateRowInTx` (nhập Excel) vẫn coi giá vắng mặt là `null` (`M3/equipment.service.ts:588–594`). Hiện vô hại vì nơi gọi duy nhất luôn gửi đủ bốn giá, chỉ ghi vào bẫy.

**5.2 Client và hook (13A)**

```ts
// client/endpoints/equipment-detail.ts. Xuất cả tám hàm qua client/index.ts
export function getEquipment(http: Http, id: number, signal?: AbortSignal): Promise<EquipmentDetailDto>;
export function getEquipmentModules(http: Http, id: number, signal?: AbortSignal): Promise<EquipmentModuleNodeDto[]>;
export function getEquipmentTickets(http: Http, id: number, query: PageQuery, signal?: AbortSignal): Promise<Page<never>>;
export function getEquipmentLog(http: Http, id: number, query: PageQuery, signal?: AbortSignal): Promise<Page<AuditLogDto>>;
export function getEquipmentBiosPassword(http: Http, id: number): Promise<EquipmentBiosPasswordDto>;
export function createEquipment(http: Http, input: CreateEquipmentInput): Promise<EquipmentDetailDto>;      // createEquipmentSchema.parse
export function updateEquipment(http: Http, id: number, input: UpdateEquipmentInput): Promise<EquipmentDetailDto>;   // updateEquipmentSchema.parse
export function updateEquipmentContacts(http: Http, id: number, input: UpdateEquipmentContactsInput): Promise<ContactDto[]>;
// getEquipmentTickets viết liền một chuỗi: `/equipment/${encodeURIComponent(String(id))}/tickets`, trang và cỡ trang đi qua opts.query. Không tách
// phần đầu ra helper kiểu customerPath(id): bản đóng gói sẽ thành `${x(e)}/tickets` và bị findTicketApiMatches bắt (mục 5.5).
// Hai hàm ghi máy gửi đúng kết quả parse. Khóa BIOS vắng mặt ở đầu vào thì vắng mặt trong JSON. Màn không bao giờ đưa khóa giá vào.

// queries/equipment-detail.ts
export const EQUIPMENT_CREATE_LOCK_ID = 'equipment-create';
export function equipmentLockId(id: number): string;             // `equipment:${id}`, dùng chung cho sửa máy và gắn liên hệ vì chung nguồn đọc (chi tiết máy)
export const EQUIPMENT_CANCEL_KEYS = [['equipment']] as const;
export const EQUIPMENT_INVALIDATION_KEYS = [['equipment'], ['audit']] as const;

export const equipmentDetailKeys: {
  getEquipment: (userId: number | null, id: number) => readonly ['equipment', 'getEquipment', number | null, number];
  getEquipmentModules: (userId: number | null, id: number) => readonly ['equipment', 'getEquipmentModules', number | null, number];
  getEquipmentTickets: (userId: number | null, id: number, query: PageQuery) => readonly ['equipment', 'getEquipmentTickets', number | null, number, PageQuery];
  getEquipmentLog: (userId: number | null, id: number, query: PageQuery) => readonly ['equipment', 'getEquipmentLog', number | null, number, PageQuery];
};

// Bốn hook đọc: useSessionReady({ permission: 'equipment.view' }) rồi useScopedQuery
export function useGetEquipment(id: number, enabled?: boolean): UseQueryResult<EquipmentDetailDto, Error>;
export function useGetEquipmentModules(id: number, enabled?: boolean): UseQueryResult<EquipmentModuleNodeDto[], Error>;
export function useGetEquipmentTickets(id: number, query: PageQuery, enabled?: boolean): UseQueryResult<Page<never>, Error>;
export function useGetEquipmentLog(id: number, query: PageQuery, enabled?: boolean): UseQueryResult<Page<AuditLogDto>, Error>;

export interface EquipmentCreateHandle extends CustomerWriteBase {
  create: (params: { input: CreateEquipmentInput; expectedScope: number }) => Promise<ScopedWriteResult<EquipmentDetailDto>>;
}
export interface EquipmentUpdateHandle extends CustomerWriteBase {
  update: (params: { input: UpdateEquipmentInput; expectedScope: number }) => Promise<ScopedWriteResult<EquipmentDetailDto>>;
}
export interface EquipmentContactsUpdateHandle extends CustomerWriteBase {
  update: (params: { base: EquipmentDetailDto; input: UpdateEquipmentContactsInput; expectedScope: number }) => Promise<ScopedWriteResult<EquipmentDetailDto>>;
  // trả { ...base, contacts: <phản hồi> }, chỉ để SavedNotice nêu S/N. Không ghi vào cache
}
export function useEquipmentCreate(): EquipmentCreateHandle;                              // equipment.manage
export function useEquipmentUpdate(id: number): EquipmentUpdateHandle;                    // equipment.manage
export function useEquipmentContactsUpdate(id: number): EquipmentContactsUpdateHandle;    // contact.manage

export type BiosReadResult =
  | { status: 'succeeded'; biosPassword: string | null }
  | { status: 'error'; error: unknown }
  | { status: 'stale' };
export function useReadBiosPassword(id: number): {
  scopeGenAtRender: number;
  read: (params: { expectedScope: number }) => Promise<BiosReadResult>;                   // equipment.view_sensitive
};
```

| Hàm | Quy tắc |
|---|---|
| Ba hook ghi | Theo khuôn `useCustomerWrite` (`queries/customers.ts`, hàm không xuất nên viết lại trong tệp mới): `refreshSession: 'never'`, đúng `lockId`, hai danh sách khóa trên, sau `await` so lại thế hệ, lệch thì trả `stale` |
| **Khóa ghi chung** cho máy và liên hệ | Hai bản ghi không còn chung phiên bản, nhưng hai hộp lấy bản gốc từ **cùng một GET chi tiết**. Giữ quy ước ở `queries/customers.ts`: mỗi nguồn đọc một khóa. Tách khóa thì vừa đổi khách xong, chưa đọc lại, vẫn mở được hộp liên hệ với khách cũ và chắc chắn gặp 422. Tách cũng gần như không lợi gì: GET lỗi thì `query.isSuccess` sai, cả hai hộp vẫn khóa. Khóa này chỉ chặn trong một tab, hai người khác nhau do máy chủ chặn |
| Lỗi 403, 404 của `useEquipmentUpdate`, `useEquipmentContactsUpdate`, `read`, và 422 `EQUIPMENT_HAS_CONTACTS` của `useEquipmentUpdate` | Sau phép so thế hệ, gọi `void queryClient.invalidateQueries({ queryKey: equipmentDetailKeys.getEquipment(userId, id), exact: true })` rồi trả `error`. Máy đã ra ngoài phạm vi thì GET này nhận 404 và màn tự đóng. Với 422, khối liên hệ phía sau hiện liên hệ người khác vừa gắn |
| 409 và 422 `CONTACT_NOT_OF_CUSTOMER` | Hook **không** tự đọc lại: `useRecordModal` đã làm khi `isConflict` đúng. Làm cả hai nơi thì thành hai GET |
| `read` | Gọi `runScopedWrite<null>` **không** `lockId`, cùng hai danh sách khóa. Trong `request`, chép mật khẩu vào biến cục bộ của lần gọi rồi trả `null`. Lõi không bao giờ thấy mật khẩu. Không dùng `useQuery`, `useMutation`. Sau `await` so lại thế hệ như ba hook ghi, lệch thì trả `stale`, không kèm mật khẩu. `busy`, `session_refresh_failed` không thể xảy ra, gộp vào `stale` |
| `useOsCatalog(enabled: boolean): SourceState<CatalogItemDto[]>` | Cặp `useDeniedQuery(['org', 'listCatalog', userId, 'OS', { include_inactive: true }])` và `useListCatalog('OS', { include_inactive: true }, enabled && deniedError === null)` |

```ts
// pages/customers/useFieldErrors.ts
export interface UseFieldErrorsOptions {
  codeToField?: Readonly<Record<string, string>>;
  textByCode?: Readonly<Record<string, string>>;     // mã lỗi → khóa i18n, thay câu mặc định tại ô
}
export function useFieldErrors<F extends string>(fields: readonly F[], submitError: unknown, options?: UseFieldErrorsOptions): {
  general: string | null; errorOf: (field: F) => string | null; clear: (...cleared: F[]) => void;   // clear như hiện nay
  setClientErrors: Dispatch<SetStateAction<Partial<Record<F, string>>>>;
};
```

Đổi khách gọi `clear('customer_id', 'branch_id')`, vì chi nhánh cũng bị bỏ. `codeToField` chuyển thẳng cho `mapApiErrorToForm`. `textByCode` chỉ thay chữ của ô đã được gán lỗi, không đổi `general`.

```ts
// pages/customers/useRecordModal.ts
export interface UseRecordModalOptions extends UseReloadAckOptions {
  isConflict?: (error: unknown) => boolean;          // lỗi nào nghĩa là bản gốc đã cũ. Mặc định isStaleVersionError
}
export function useRecordModal<T extends { id: number }>(options: UseRecordModalOptions): {
  modal: RecordModalTarget<T> | null; saved: T | null; dismissSaved: () => void; submitError: unknown;
  hasConflict: boolean; isSaving: boolean; isLocked: boolean; needsReload: boolean;
  open: (next: { kind: 'create' } | { kind: 'edit'; base: T }) => void;
  close: (openSeq: number) => void; latestLoaded: (openSeq: number) => void;
  submit: (origin: RecordSubmitOrigin, send: (expectedScope: number) => Promise<ScopedWriteResult<T>>) => Promise<void>;
};
// Thân hàm chỉ đổi một chỗ: `targetId !== null && isStaleVersionError(result.error)` thành `targetId !== null && isConflict(result.error)`
```

Chỉ hộp liên hệ của máy truyền `isConflict: isContactsConflict` (mục 5.3). Hộp máy và mọi nơi gọi cũ dùng mặc định.

**5.3 Logic thuần `pages/equipment/equipment-form.ts` (13A)** Không React, không i18n.

```ts
export const EQUIPMENT_TEXT_FIELDS = ['serial_no', 'terminal_no', 'model', 'manufacturer', 'distributor', 'contract_no',
  'software_version', 'firmware_version', 'os_version', 'note'] as const;
export const EQUIPMENT_DATE_FIELDS = ['install_date', 'service_date', 'relocation_date', 'manufacture_date', 'ship_date',
  'warranty_start', 'warranty_end'] as const;
export const EQUIPMENT_CATALOG_FIELDS = ['equipment_type', 'equipment_status', 'service_status', 'os'] as const;
export const EQUIPMENT_REF_FIELDS = ['customer_id', 'branch_id', 'station_id', 'sla_level_id'] as const;
export type EquipmentTextField = (typeof EQUIPMENT_TEXT_FIELDS)[number];
export type EquipmentDateField = (typeof EQUIPMENT_DATE_FIELDS)[number];
export type EquipmentCatalogField = (typeof EQUIPMENT_CATALOG_FIELDS)[number];
export type EquipmentRefField = (typeof EQUIPMENT_REF_FIELDS)[number];
export type EquipmentFormField = EquipmentTextField | EquipmentDateField | EquipmentCatalogField | EquipmentRefField
  | 'bios_password';
export const EQUIPMENT_FORM_FIELDS: readonly EquipmentFormField[];     // 26 tên: 30 khóa của createEquipmentSchema trừ bốn khóa giá

export type BiosDraft = { mode: 'keep' } | { mode: 'set'; value: string } | { mode: 'clear'; confirmed: boolean };
export interface EquipmentDraft {
  text: Record<EquipmentTextField, string>;
  dates: Record<EquipmentDateField, string>;                            // '' hoặc 'YYYY-MM-DD'
  codes: Record<EquipmentCatalogField, string | null>;
  refs: Record<EquipmentRefField, number | null>;
  bios: BiosDraft | null;                                               // null: không được dùng phần BIOS, không gửi khóa
}

export function hasSensitiveAccess(canViewSensitive: boolean, dto: EquipmentListItemDto): boolean;
export function emptyEquipmentDraft(canViewSensitive: boolean): EquipmentDraft;
export function draftFromEquipment(dto: EquipmentDetailDto, canViewSensitive: boolean): EquipmentDraft;
export function changeCustomer(draft: EquipmentDraft, customerId: number | null): EquipmentDraft;
export function buildEquipmentCreate(draft: EquipmentDraft): CreateEquipmentInput;
export function buildEquipmentUpdate(draft: EquipmentDraft, base: EquipmentDetailDto): UpdateEquipmentInput;
export function validateEquipmentDraft(draft: EquipmentDraft, kind: 'create' | 'edit', badDates: ReadonlySet<EquipmentDateField>):
  Partial<Record<EquipmentFormField, string>>;                          // giá trị là khóa i18n
export function buildContactsInput(selectedIds: readonly number[], base: EquipmentDetailDto): UpdateEquipmentContactsInput;
export function isContactsConflict(error: unknown): boolean;
```

| Hàm | Quy tắc |
|---|---|
| Mẫu | `pages/customers/branch-form.ts`: `validate…` dựng thân từ nháp rồi chạy schema shared, ánh xạ `issue.path[0]` sang khóa i18n |
| `hasSensitiveAccess` | `canViewSensitive` và `Object.hasOwn(dto, khóa)` đúng cho **cả bốn** khóa giá |
| `emptyEquipmentDraft` | Mọi ô trống. `bios` là `keep` khi có quyền, `null` khi không. Trạng thái máy để trống, không tự chọn `IN_USE` (D48) |
| `draftFromEquipment` | `bios` là `keep` khi `hasSensitiveAccess`, `null` khi không. Không chép giá vào nháp |
| `changeCustomer` | Id khác id trong nháp thì `branch_id` về `null`. Cùng id thì trả nguyên nháp |
| `buildEquipmentUpdate` | Luôn đủ 25 khóa thường và `base_version` của **bản gốc**. **Không bao giờ có khóa giá**, kể cả khi DTO có. BIOS: `null` hoặc `keep` không có khóa, `set` gửi nguyên văn, `clear` gửi `null` |
| `buildEquipmentCreate` | Đủ 25 khóa thường, không có khóa giá. BIOS chỉ có khóa khi `set`. Hai hàm `build…` chỉ được gọi khi `validateEquipmentDraft` không có lỗi. Ba ô bắt buộc (`equipment_type`, `customer_id`, `station_id`) còn `null` thì ném lỗi lập trình |
| Ô chữ | Qua một hàm `textOrNull` chung: cắt khoảng trắng, trống thành `null`. `serial_no` trống giữ `''` để schema báo lỗi. **BIOS không đi qua hàm này** |
| Ô ngày | `''` thành `null` khi dựng thân, còn lại gửi nguyên |
| `validateEquipmentDraft` | Trả lỗi của **mọi** ô cùng lúc, giá trị là khóa `equipment-form:errors.*`. Bước 1, kiểm trước: `equipment_type`, `customer_id`, `station_id` là `null` thì `required`; ô trong `badDates` thì `dateInvalid`; BIOS theo dòng dưới. Bước 2: thay giá trị giữ chỗ hợp lệ cho các ô đã lỗi ở bước 1 (mã `'X'`, id `1`, ngày `null`, bỏ khóa BIOS), dựng bằng `buildEquipmentCreate` rồi chạy `createEquipmentSchema.safeParse`, chỉ thêm lỗi cho ô chưa có: `too_small` là `required`, `too_big` là `tooLong`, mã khác là `dateInvalid` ở ô ngày và `invalid` ở ô còn lại. Không dùng schema sửa: `base_version` không phải ô nhập |
| BIOS trong `validateEquipmentDraft` | `set` rỗng (`value === ''`): `biosRequiredCreate` khi `kind === 'create'`, `biosRequired` khi `'edit'`. `set` quá 256: `biosTooLong`. `clear` chưa xác nhận: `biosConfirm`. `clear` khi `kind === 'create'`: `invalid`. Chuỗi chỉ có khoảng trắng là hợp lệ |
| `buildContactsInput` | `contact_ids` là `selectedIds` bỏ trùng, xếp tăng. `base_contact_ids` là id của `base.contacts`, xếp tăng, **không** lấy từ lựa chọn đang sửa. Không có `base_version`: `strictObject` sẽ trả 400 |
| `isContactsConflict` | `isStaleVersionError(error)`, hoặc `ApiRequestError` có `code === 'CONTACT_NOT_OF_CUSTOMER'`. Mã sau nghĩa là khách của máy đã đổi, danh sách đang chọn không còn dùng được |

**5.4 Hai hộp (13A)**

```ts
// pages/equipment/EquipmentFormModal.tsx
export type EquipmentFormSubmitPayload =
  | { kind: 'create'; openSeq: number; input: CreateEquipmentInput }
  | { kind: 'edit'; openSeq: number; id: number; input: UpdateEquipmentInput };
export interface EquipmentFormModalProps {
  target: RecordModalTarget<EquipmentDetailDto>;
  catalogs: EquipmentCatalogs;                         // từ trang, không tự đọc
  os: SourceState<CatalogItemDto[]>;
  conflict: (LatestRecord<EquipmentDetailDto> & { reload: () => void }) | null;
  isSubmitting: boolean;
  submitError: unknown;
  onLatestLoaded: () => void;
  onClose: () => void;
  onSubmit: (payload: EquipmentFormSubmitPayload) => void;
}
export function EquipmentFormModal(props: EquipmentFormModalProps): ReactElement;

// pages/equipment/EquipmentContactsModal.tsx
export interface EquipmentContactsSubmitPayload { openSeq: number; base: EquipmentDetailDto; input: UpdateEquipmentContactsInput }
export interface EquipmentContactsModalProps {
  target: Extract<RecordModalTarget<EquipmentDetailDto>, { kind: 'edit' }>;
  conflict: (LatestRecord<EquipmentDetailDto> & { reload: () => void }) | null;
  isSubmitting: boolean;
  submitError: unknown;
  onLatestLoaded: () => void;
  onClose: () => void;
  onSubmit: (payload: EquipmentContactsSubmitPayload) => void;
}
export function EquipmentContactsModal(props: EquipmentContactsModalProps): ReactElement;
```

Hai hộp giữ bản gốc và nháp trong **một** state khởi tạo một lần từ `target`, như `BranchFormModal`. `target` đổi trong cùng lượt mở thì không ảnh hưởng. "Tải bản mới" thay cả hai trong một lần đặt state.

Hộp máy chụp cờ `submittedWithChangedStation` **ngay trước khi gọi `onSubmit`**, sau khi `validateEquipmentDraft` không còn lỗi (chụp sớm hơn thì lần bấm Lưu bị chặn vì lỗi nhập vẫn đổi cờ, làm lỗi 404 của lần gửi trước hiện lại thành lỗi chung): `true` khi tạo, hoặc `draft.refs.station_id !== base.station_id`. `codeToField` ở mục 8 dùng cờ này, không tính theo nháp đang gõ. Tính theo nháp thì chọn lại trạm cũ sẽ đẩy lỗi 404 cũ lên thành lỗi chung.

**5.5 Màn (13B)**

```ts
// pages/equipment/EquipmentDetailPage.tsx
export function parseEquipmentId(raw: string | undefined): number | null;   // chỉ /^[1-9]\d*$/ và <= 2_147_483_647, như isValidRouteId (routes/route-access.ts:18)
export function EquipmentDetailPage(): ReactElement;                        // id sai: <NotFoundPage />. Đúng: <EquipmentDetail key={id} equipmentId={id} />

// pages/equipment/EquipmentInfoPanels.tsx. Hai khối thuần hiển thị, không đọc API
export interface EquipmentPanelProps { equipment: EquipmentDetailDto; catalogs: EquipmentCatalogs; os: SourceState<CatalogItemDto[]> }
export function EquipmentBasicPanel(props: EquipmentPanelProps & { showBios: boolean; onReadBios: () => void }): ReactElement;
export function EquipmentInstallPanel(props: { equipment: EquipmentDetailDto }): ReactElement;

// pages/equipment/BiosPasswordDialog.tsx
export function BiosPasswordDialog(props: { equipmentId: number; onClose: () => void }): ReactElement;

// Khối liên hệ đọc equipment.contacts. Hộp và useRecordModal nằm ở trang
export function EquipmentContactsPanel(props: { equipment: EquipmentDetailDto; isLocked: boolean; onManage: () => void }): ReactElement;

// Ba khối tự đọc nguồn của mình, một khối tĩnh
export function EquipmentModulesPanel(props: { equipmentId: number }): ReactElement;
export function EquipmentTicketsPanel(props: { equipmentId: number }): ReactElement;      // EquipmentHistoryPanels.tsx
export function EquipmentPartsPanel(): ReactElement;                                     // EquipmentHistoryPanels.tsx, 0 GET
export function EquipmentLogPanel(props: { equipmentId: number }): ReactElement;

// pages/equipment/equipment-detail-columns.ts
export const EQ02_CONTACT_COLUMNS = ['title', 'duty', 'mobile_phone', 'office_phone', 'email'] as const;   // tên luôn hiện, không nằm trong tùy chọn
export const EQ02_LOG_COLUMNS = ['at', 'user_id', 'source', 'entity', 'field', 'old_value', 'new_value'] as const;
export const EQ02_COLUMNS: readonly string[];        // `contacts.<cột>` rồi `log.<cột>`
export const EQ02_LOG_PAGE_SIZE = 20;

// routes/management/equipment-detail.tsx: một phần tử
{ path: '/thiet-bi/:id', component: EquipmentDetailPage, titleKey: 'nav:equipmentDetail', access: { permission: 'equipment.view' } }   // không có nav
```

Tên cột liên hệ là tên trường của `ContactDto` (`schemas/customers.ts:176–190`). Hai bảng dùng `useListPreferences({ screenCode: 'EQ-02', tableKey: 'contacts' | 'log', allowedColumns: EQ02_COLUMNS, allowedFilters: {} })`. Phải khai cột của **cả hai** bảng, vì lần lưu tùy chọn bỏ mọi cột không khai (như `CU02_COLUMNS`). Không nhập `isValidRouteId` vào trang: `route-access.ts` nhập `managementRoutes`, mà `managementRoutes` nhập trang, thành vòng.

Trang giữ `biosOpen: boolean`, dựng `BiosPasswordDialog` khi `biosOpen`. Ngay trong lúc dựng, `biosOpen && !showBios` thì `setBiosOpen(false)`, nên hộp mất cùng lúc với quyền và có quyền trở lại cũng không tự mở.

**Xóa cache khi chi tiết 403/404.** Chỉ có một cách, đặt trong `EquipmentDetail`:

```ts
const detailDenied = useDeniedQuery(equipmentDetailKeys.getEquipment(userId, equipmentId));
const isDenied = detailDenied.deniedError !== null;
const detailQuery = useGetEquipment(equipmentId, !isDenied);
// Nhật ký giữ giá cũ và mới (QĐ-b), nên phải xóa cả nhóm, không chỉ khóa chi tiết.
useEffect(() => {
  if (isDenied) queryClient.removeQueries({ queryKey: ['equipment'] });
}, [isDenied, queryClient]);
```

| Điều cần biết | Căn cứ |
|---|---|
| Không lọc `type: 'inactive'`, không gọi ngay lúc bắt lỗi | Lúc bắt lỗi các khối con còn sống. Xóa lúc đó thì lần dựng sau của khối con tạo truy vấn mới và GET lại |
| Trong `useEffect` thì an toàn | Lần dựng có `isDenied` đã thay cả trang bằng `ErrorState`, nên khối con đã gỡ và `useGetEquipment` đã tắt trước khi effect chạy |
| Xóa truy vấn còn observer không gây GET hay lỗi | `query-core` 5.108.7: `removeQueries` chỉ gọi `queryCache.remove`, `query.destroy()` hủy im lặng (`queryClient.ts:402–411`, `query.ts:441–445`). Observer chỉ GET lại ở lần dựng sau khi `enabled` (`queryObserver.ts:837–854,945–957`), nên bấm thử lại ra đúng một GET |
| 403 do mất quyền | `SessionProvider` đọc lại phiên và xóa cả cache khi quyền đổi. 404 (máy sang trạm khác) thì không, nên effect này là chỗ dọn duy nhất |

**Phép kiểm đường `/tickets`** trong `apps/web/test/build-no-mock.test.ts`:

```ts
/** Chỉ cho đường lịch sử ticket của một máy, viết liền trong một template literal. */
const ALLOWED_TICKET_BEFORE = /`\/equipment\/\$\{[^{}`]{1,80}\}$/;
const ALLOWED_TICKET_AFTER = /^`/;

function findTicketApiMatches(dir: string): Array<{ file: string; token: string }> {
  const token = '/tickets';
  const hits: Array<{ file: string; token: string }> = [];
  for (const file of collectFiles(dir)) {
    const text = readFileSync(file).toString('latin1');
    for (let at = text.indexOf(token); at !== -1; at = text.indexOf(token, at + token.length)) {
      const before = text.slice(Math.max(0, at - 120), at);
      const after = text.slice(at + token.length, at + token.length + 1);
      if (!ALLOWED_TICKET_BEFORE.test(before) || !ALLOWED_TICKET_AFTER.test(after)) {
        hits.push({ file: path.relative(dir, file), token });
      }
    }
  }
  return hits;
}
```

Hàm quét mọi tệp của bản đóng gói, như `findForbiddenByteMatches`. Ca bản thường (dòng 203 trở đi) thêm `expect(findTicketApiMatches(prodOutDir)).toEqual([])`. Vế trước đòi dấu huyền mở đầu ngay trước `/equipment/`, vế sau đòi dấu huyền đóng ngay sau `/tickets`, nên đường con, đường có `?` ghép tay hay nối chuỗi đều bị bắt. Bản thường đỏ vì `getEquipmentTickets` thì sửa cách viết của hàm đó, **không** nới hai biểu thức.

#### 6. Giao diện đã chốt

**Trang EQ-02, từ trên xuống:** tiêu đề là S/N kèm nhãn trạng thái máy và nút "Sửa thiết bị", **một** `SavedNotice` dùng chung cho hai hộp, dải lỗi nền (chỉ khi `source.isFailed && !needsReload`), rồi bảy khối:

| # | Khối (`data-testid`) | Nội dung | Nguồn |
|---|---|---|---|
| 1 | Cơ bản `equipment-basic` | S/N, Terminal No., loại, dòng máy, model, hãng, nhà phân phối, khách hàng, chi nhánh, trạm, trạng thái máy, trạng thái dịch vụ, mức SLA, số hợp đồng, phần mềm, firmware, HĐH và phiên bản, số module, ghi chú, cập nhật lúc. Khi `showBios`: dòng "Mật khẩu BIOS: đã đặt / chưa đặt" và nút "Xem mật khẩu BIOS" | Chi tiết |
| 2 | Lắp đặt `equipment-install` | Sáu mục: năm ngày đơn (lắp đặt, bắt đầu dịch vụ, di dời, sản xuất, xuất hàng) và một dòng "Bảo hành" từ–đến theo `equipment:lookup.warrantyRange`. Trống cả hai đầu thì một dấu "—" | Chi tiết |
| 3 | Liên hệ `equipment-contacts` | Danh sách liên hệ, nút "Gắn liên hệ" khi có `contact.manage` | Chi tiết |
| 4 | Cây module `equipment-modules` | `ul`/`li` lồng nhau, đủ trường của `EquipmentModuleNodeDto` trừ `ticket_id`, trống ghi "—" | `/modules` |
| 5 | Thay linh kiện `equipment-parts` | Câu "Chưa có dữ liệu. Phần này có từ giai đoạn 3." **Không** gọi API | – |
| 6 | Lịch sử ticket `equipment-tickets` | Trạng thái trống | `/tickets` |
| 7 | Nhật ký thay đổi `equipment-log` | `AuditTable` bọc trong `ListStates`, 20 dòng một trang | `/log` |

- Giá trị `null` hiện "—", trừ mức SLA là "Chưa có mức SLA" và trạng thái máy là "Chưa khai trạng thái". Số module `0` hiện `0`.
- **Không có giá ở sáu khối đầu và hai hộp (QĐ1)**, kể cả với `ADMIN`. Không có câu nhắc về giá. Riêng khối nhật ký hiện đúng dữ liệu máy chủ trả: người có quyền xem giá thấy giá cũ và mới, người khác thấy `***` (QĐ-b). Màn không tự lọc hay tự che, vì lọc ở màn sẽ sai số trang.
- `showBios = hasSensitiveAccess(can('equipment.view_sensitive'), equipment)`. Sai thì **không dựng** chỉ báo BIOS và nút. Không hiện "không có quyền", không suy gì từ `has_bios_password`.
- Khối 4, 6, 7 chỉ dựng sau khi chi tiết đã có dữ liệu. Mỗi khối có trạng thái tải, lỗi, thử lại riêng.
- Trang có hai `useRecordModal<EquipmentDetailDto>` cùng `queryKey` là khóa chi tiết và cùng `isDenied`: `equipmentRecord` với `useEquipmentUpdate(id)`, `contactsRecord` với `useEquipmentContactsUpdate(id)` và `isConflict: isContactsConflict`. Hai `useLatestRecord` cũng đọc khóa đó. `isDenied` thì cả hai hộp đóng.
- `SavedNotice` chung, vì khóa ghi chung nên `needsReload` của hai bên luôn bằng nhau, kể cả với người không có `equipment.manage`:

```tsx
<SavedNotice
  name={(contactsRecord.saved ?? equipmentRecord.saved)?.serial_no ?? null}
  needsReload={equipmentRecord.needsReload}
  onReload={source.retry}
  onDismiss={() => { equipmentRecord.dismissSaved(); contactsRecord.dismissSaved(); }}
/>
```

- Chưa có dữ liệu thì `SavedNotice` vẫn dựng trên `LoadingState` hoặc `ErrorState`, như `CustomerDetailPage.tsx:66–88`: khóa ghi có thể đang chờ từ lần lưu trước.
- Mở hộp nào thì gọi `dismissSaved()` của hộp **kia** trước khi `open`, để thông báo không nêu bản đã lưu trước đó.
- Nút "Sửa thiết bị" khi `can('equipment.manage')`, khóa theo `equipmentRecord.isLocked`. Nút "Gắn liên hệ" khóa theo `contactsRecord.isLocked`. Nút "Xem mật khẩu BIOS" chỉ đọc, không theo khóa ghi. Không có nút xóa máy.
- Danh mục và `OS` đọc ở trang: `useEquipmentCatalogs(sessionReady)`, `useOsCatalog(sessionReady)`.
- `parseEquipmentId` trả `null`: `<NotFoundPage />` như bộ định tuyến, **0 GET**. Trong ứng dụng thật, `router.tsx:365` đã chặn id sai trước khi tới trang. Vì vậy `/thiet-bi/moi` cũng ra "không tìm thấy", không cần đăng ký route.

**Ba khối tự đọc nguồn** (`EquipmentModulesPanel`, `EquipmentTicketsPanel`, `EquipmentLogPanel`) cùng một khuôn:

- Cặp `useDeniedQuery(khóa của khối)` và hook đọc với `enabled = deniedError === null`, đưa qua `toSourceState`, bọc bằng `ListStates` với `error = deniedError ?? query.error`.
- `useEffect` theo `deniedError`: khác `null` thì `void queryClient.invalidateQueries({ queryKey: khóa chi tiết, exact: true })`. Máy cũng mất thì chi tiết nhận 404 và trang dọn cả nhóm (mục 5.5).
- `EquipmentLogPanel`: `isLoading = source.isPending || isPastLastPage`, `isEmpty = items.length === 0`, `emptyMessage = t('equipment-detail:log.empty')`. Trang vượt trang cuối và GET đã nghỉ thì về trang cuối.

**Hộp tạo, sửa máy** `FormModalShell size="xl"`, chia nhóm bằng `Fieldset`: Nhận dạng, Khách hàng và trạm, Trạng thái và dịch vụ, Các mốc ngày, Phần mềm, Mật khẩu BIOS (chỉ khi `draft.bios !== null`), Ghi chú.

| Ô | Điều khiển và luật |
|---|---|
| Mười ô chữ | `TextInput`, `note` là `Textarea`. Không đặt `maxLength`, quá dài thì báo tại ô. `serial_no` có dấu bắt buộc |
| Bốn ô danh mục | `Select`, có "Không chọn" trừ `equipment_type`. Bỏ mã đã ngừng, trừ mã của bản gốc (nhãn qua `equipment:filters.inactive`, là "(đã ngừng dùng)"). Nguồn chưa sẵn sàng: khóa đúng ô, giữ giá trị, `SourceError` có thử lại |
| `customer_id` | `CustomerPicker`, `fallbackLabel` là `base.customer.name` **chỉ khi** `draft.refs.customer_id === base.customer_id`, còn lại `null`. Truyền luôn tên cũ thì ô chọn khách mới có thể hiện tên khách cũ. Đổi khách gọi `changeCustomer`. Bản gốc còn liên hệ thì có gợi ý "Phải gỡ hết liên hệ trước khi đổi khách hàng", không khóa ô. Gợi ý theo bản gốc của hộp, nên có thể thiếu khi người khác vừa gắn: lúc đó lỗi 422 tại ô nói thay (S18) |
| `branch_id` | Nhãn của `base.branch` cũng chỉ dùng khi `branch_id` còn là của bản gốc. `Select` từ `useListBranches(customer_id)`, có "Không chọn". Chưa chọn khách thì khóa, `description` là `equipment:filters.branchNeedsCustomer` |
| `station_id` | `Select searchable` từ `useListStations`. Bỏ trạm đã ngừng, trừ trạm của bản gốc, kèm nhãn "(đã ngừng dùng)" |
| `sla_level_id` | `Select` từ `useListSlaLevels`, lựa chọn đầu "Chưa có mức SLA" gửi `null`. Mức đã ngừng chỉ có khi là mức của bản gốc, nhãn thêm "(đã ngừng dùng)". Giữ nguyên thì lưu được (QĐ4) |
| Bảy ô ngày | `TextInput type="date"`. Lúc gửi đọc `ref.validity.badInput`, ô nào sai thì vào `badDates`, không gửi `null` thay |
| BIOS | `SegmentedControl` Giữ nguyên / Đặt mới / Xóa. Hộp tạo chỉ có Không đặt (`mode: 'keep'`) / Đặt mới. `styles` cho `root` và `label` có `minHeight: tokens.spacing['touch-target']`, như `SEGMENT_STYLES` của `EquipmentLookup.tsx`. "Xóa" chỉ có khi `has_bios_password`, kèm ô đánh dấu xác nhận. "Đặt mới" là `PasswordInput`, `autoComplete="new-password"`, gợi ý "Khoảng trắng cũng được tính". Lỗi `bios_password` gắn vào `PasswordInput` khi `set`, vào ô đánh dấu khi `clear`. Đổi lựa chọn thì gọi `errors.clear('bios_password')` |

- **Thiếu quyền tham chiếu (Q4):** thiếu `customer.view` thì ô khách và chi nhánh khóa, nhãn lấy từ DTO, 0 GET khách, chi nhánh. Thiếu `sla.manage` thì ô mức SLA khóa, 0 GET mức. Dưới ô có `missingPermissionText`. Giá trị vẫn được gửi lại nguyên. Ở hộp **tạo**, thiếu `customer.view` thì không tạo được vì khách là bắt buộc: ẩn nút tạo ở EQ-01. Thiếu `sla.manage` thì tạo máy với mức SLA trống.
- Trạm, chi nhánh, mức SLA đọc trong hộp bằng cặp `useDeniedQuery` và hook như `EquipmentFilters` của Task 12. `useListBranches` không tự kiểm quyền, nên `enabled` phải có `can('customer.view')`. Trên EQ-01, hộp tạo và bộ lọc cùng theo dõi khóa trạm, mức SLA: chấp nhận được, mỗi bên giữ dấu từ chối riêng và tự thử lại.

**Hộp liên hệ** `FormModalShell size="lg"`, `generalError` là `translateApiError(t, submitError)` khi không ở trạng thái xung đột. Phần trên là "Đã gắn (n)", mỗi dòng có nút gỡ. Phần dưới là tìm và thêm: ô tìm, danh sách `useListContacts(customerId, { page, page_size: 50, q })` (bỏ `q` khi trống), nút "Thêm" từng dòng, phân trang. Danh sách bọc bằng `ListStates`, cặp với `useDeniedQuery(customersKeys.listContacts(...))` để 403, 404 xóa tên, số điện thoại khỏi cache. Trang vượt trang cuối thì về trang cuối, dùng `useSettledQuery` như `ContactsPanel`.

- Lựa chọn là `Map<number, ContactDto>` trong state, nên sang trang hay tìm lại không mất.
- Đủ 200 thì khóa nút thêm và báo. Không có thay đổi thì vẫn cho lưu, máy chủ trả bản hiện tại.
- Thiếu `customer.view`: ẩn phần tìm, hiện `missingPermissionText`, vẫn gỡ được. 0 GET liên hệ của khách.
- Bản gốc gồm `customer_id` và `contacts` của **cùng một** chi tiết lúc mở hộp. GET nền không thay bản gốc. Máy đổi ô khác thì bản gốc này vẫn đúng, lưu được.
- Tìm theo `customer_id` của **bản gốc trong hộp**. "Tải bản mới" thay bản gốc, danh sách đã gắn, và đưa ô tìm, trang về đầu. Máy đã sang khách khác thì từ đó tìm theo khách mới.
- `q`, tên, số điện thoại không vào URL, `useListPreferences`, log.

**Hộp BIOS**

```ts
type BiosView = { phase: 'idle' | 'loading' } | { phase: 'shown'; value: string | null } | { phase: 'failed'; error: unknown };
```

- Mở hộp **chưa** đọc. Có câu "Mỗi lần xem đều được ghi vào nhật ký" và nút "Hiện mật khẩu". Bấm mới gửi GET.
- `shown`: `<Text component="pre">` với `white-space: pre-wrap`, giữ khoảng trắng đầu cuối. `null` hiện "Máy chưa đặt mật khẩu BIOS".
- `view` chỉ nằm trong state của hộp. Không đưa vào cha, ref toàn cục, cache, URL, log, thuộc tính `data-*`.
- Không có nút sao chép, không tự ẩn sau vài giây (đặc tả không yêu cầu).

**Nối EQ-01 (13B)** Sửa đúng bảy điểm ở `EquipmentListPage`, theo mẫu `CustomersPage.tsx:55–64,125–152`:

1. `FILTERS_PENDING` thêm `query: { status: 'pending', fetchStatus: 'fetching', dataUpdatedAt: 0, isSuccess: false }`. Khi đã khởi tạo lọc thì `query` là `equipmentQuery`. Tách ra `{ source: list, error: listError, query: listQuery }`. Truyền `listQuery` vào `useRecordModal`, không truyền thẳng `equipmentQuery`: truy vấn đang tắt vẫn trả bản cũ trong cache nên nút tạo mở được trên khóa chưa phải của màn.
2. Hộp tạo và nguồn `OS`:

```tsx
const record = useRecordModal<EquipmentDetailDto>({
  queryKey: equipmentKeys.listEquipment(userId, appliedQuery), query: listQuery, isDenied, write: useEquipmentCreate(),
});
const os = useOsCatalog(sessionReady && record.modal !== null);   // chỉ tải khi mở hộp, để mở EQ-01 không thêm GET nào
```

   `EquipmentFormModal` dựng ngoài `ListStates`, khi `record.modal !== null`, `key={modal.openSeq}`, `conflict={null}`, `catalogs` và `os` của trang.
3. Lùi trang: giữ `equipmentQuery.fetchStatus === 'idle'` và thêm `settledList !== undefined && record.modal === null` (đủ cả ba, bỏ `fetchStatus` thì ca 12-8b đỏ), với `settledList = useSettledQuery(equipmentKeys.listEquipment(userId, appliedQuery))`. Ca 12-8, 12-8b phải còn xanh.
4. `actions` của danh sách: nút `equipment:lookup.open`, nhãn trợ năng `equipment:lookup.openItem`, `actionsHeader` là `equipment:lookup.actionsHeader`. Bấm thì `navigate('/thiet-bi/<id>')`, thêm mục lịch sử nên Back về đúng trang và lọc (`useListView('EQ-01')`).
5. `EquipmentLookup` thêm `onOpen` dùng cùng hàm.
6. Nút "Tạo thiết bị" trong `Group` ở tiêu đề, khi `can('equipment.manage') && can('customer.view')`, khóa khi `record.isLocked`.
7. `useEffect` theo `record.saved`: khác `null` thì `navigate('/thiet-bi/<saved.id>')`. `SavedNotice name={null} needsReload={record.needsReload} onReload={list.retry}` ở EQ-01 chỉ để báo "đã lưu nhưng chưa tải lại được".

#### 7. Pha và thao tác

Áp dụng cả bảng trạng thái chung của Task 6–14.

**7.1 Đọc trang và khối**

| Pha | Trang | Khối con | Nút sửa, gắn liên hệ |
|---|---|---|---|
| Phiên chưa sẵn sàng | Khung chờ | Không dựng | Không có |
| Chi tiết đang tải lần đầu | `LoadingState` | Không dựng, 0 GET con | Không có |
| Chi tiết lỗi lần đầu (5xx, mạng) | `ErrorState`, thử lại gọi đúng GET chi tiết | Không dựng | Không có |
| Có dữ liệu | Đủ khối | Mỗi khối tự tải | Bật khi khóa ghi là `idle` |
| Đọc lại nền | Giữ dữ liệu | Giữ | Bật, hộp đang mở giữ nguyên nháp |
| Chi tiết lỗi nền 5xx | Giữ dữ liệu, thêm dải lỗi | Giữ | Hai nút khóa đến khi đọc lại được. Hộp đang mở vẫn lưu được. Nút xem BIOS không khóa |
| Chi tiết 403/404 sau khi đã có dữ liệu | Thay cả trang bằng `ErrorState`. Đóng mọi hộp, bỏ nháp, bỏ mật khẩu đang hiện. Sau khi các khối đã gỡ, `useEffect` xóa cả nhóm `['equipment']` khỏi cache (mục 5.5) | Gỡ, cache không còn nhật ký, module | Không có |
| Một khối con 403/404 | Giữ | Khối đó xóa dữ liệu, hiện lỗi. Gọi `invalidateQueries` đúng khóa chi tiết để biết cả máy có mất không | – |
| Một khối con 5xx | Giữ | Khối đó báo lỗi, thử lại riêng, khối khác không đổi | – |
| Đổi `:id` | Dựng lại theo `key` | Dựng lại | Hộp, nháp, trang nhật ký của máy cũ mất |
| Trang nhật ký vượt trang cuối | – | Về trang cuối | – |

**7.2 Ghi máy và ghi liên hệ** (hai bản gốc riêng, hai `useRecordModal`, một khóa ghi vì chung nguồn đọc)

"Lệch bản gốc" ở hộp máy là 409. Ở hộp liên hệ là 409 hoặc 422 `CONTACT_NOT_OF_CUSTOMER`.

| Pha | Mở hộp | Sửa nháp | Lưu | Đóng | Hiện |
|---|---|---|---|---|---|
| `idle`, chưa mở | Được | – | – | – | – |
| Đang nhập | – | Được | Được | Được, bỏ nháp | – |
| Lỗi kiểm tại màn | – | Được, sửa ô nào xóa lỗi ô đó | Được, 0 lệnh ghi khi còn lỗi | Được | Mọi ô sai cùng lúc |
| Đang gửi | Khóa | Khóa | Khóa, bấm lặp chỉ có một lệnh | Khóa | "Đang lưu..." |
| Lỗi 4xx, 5xx | – | Được, nháp còn nguyên | Được | Được | Mục 8 |
| Mất mạng khi gửi | – | Được | Được. Máy chủ có thể đã ghi: lần gửi lại với `base_version` hoặc `base_contact_ids` cũ nhận 409 và chuyển sang xung đột. Tạo máy thì nhận 409 trùng S/N | Được | Câu lỗi mạng chung |
| Lệch bản gốc, đang tải bản mới | – | Giữ, không gửi được | Khóa | Được | `ConflictAlert`, nút khóa |
| Lệch bản gốc, bản mới sẵn sàng | – | Giữ | Khóa đến khi bấm "Tải bản mới" | Được | Bấm thì bản gốc và nháp thay **cùng lúc**. Hộp máy: BIOS về `keep`. Hộp liên hệ: danh sách đã gắn, khách để tìm, ô tìm và trang đều theo bản mới |
| Lệch bản gốc, tải bản mới lỗi | – | Giữ | Khóa | Được | "Tải lại" |
| Lưu xong, chờ đọc lại | Khóa | – | – | – | "Đã lưu". Cả "Sửa thiết bị" lẫn "Gắn liên hệ" chờ GET chi tiết mới: sửa lại cùng hộp cần `version` hoặc tập id mới, mở hộp kia cần khách và liên hệ mới |
| Lưu xong, đọc lại lỗi | Khóa | – | – | – | Đúng một thông báo "Đã lưu nhưng chưa tải lại được" có S/N, nút chỉ gọi GET, không ghi lại |
| Tạo xong | – | – | – | – | Sang `/thiet-bi/<id mới>`. Quay lại EQ-01 thì GET mới mở khóa tạo |

**Người khác vừa làm gì, thì bấm Lưu ở hộp đang mở ra sao** (theo mã máy chủ ở mục 3)

| Người khác vừa | Hộp sửa máy | Hộp liên hệ |
|---|---|---|
| Sửa ô của máy, không đổi khách | 409, xung đột | Lưu được, phần của người kia còn nguyên |
| Đổi khách của máy (chỉ được khi máy hết liên hệ) | 409, xung đột | Bản gốc có liên hệ: 409. Bản gốc rỗng và có chọn liên hệ: 422 `CONTACT_NOT_OF_CUSTOMER`, xử lý như xung đột. Bản gốc rỗng và không chọn ai: 200, không ghi gì |
| Gắn, gỡ liên hệ | Không đổi khách: lưu được, liên hệ của người kia còn nguyên. Có đổi khách mà máy còn liên hệ: 422 tại ô khách hàng | 409, xung đột |
| Nhập Excel thiết bị làm đổi máy | Như dòng 1 hoặc 2 | Như dòng 1 hoặc 2 |
| Nhập Excel liên hệ có liên kết mới | Như dòng 3 | 409, xung đột |
| Nhập Excel module, xem BIOS, sửa tên hay số điện thoại của liên hệ | Lưu được | Lưu được |

**7.3 Đọc BIOS**

| Pha | Bấm "Hiện mật khẩu" | Đóng hộp | Đổi phạm vi, đổi người, gỡ màn |
|---|---|---|---|
| `idle` | Gửi một GET, sang `loading` | Đóng | Đóng |
| `loading` | Bỏ qua (chặn bằng ref) | Được. Phản hồi về sau bị bỏ. Máy chủ vẫn đã ghi nhật ký | Đóng, bỏ phản hồi |
| `shown` | Không có nút | Xóa giá trị khỏi state và DOM | Xóa |
| `failed` | Thành "Thử lại", gửi GET mới | Đóng | Đóng |

**7.4 Bất đồng bộ** Mỗi dòng là một ca ở mục 11.

| Mã | Tình huống | Kết quả đúng |
|---|---|---|
| S1 | A và B cùng mở hộp sửa, B lưu trước, A lưu | A nhận xung đột, không ghi. Tải bản mới, sửa lại, lưu được với `base_version` mới |
| S2 | A mở hộp sửa, B nhập Excel đổi giá của máy đó, A lưu ô khác | A nhận xung đột, dù màn không hiện giá. Tải bản mới, lưu lại được, giá của B còn nguyên |
| S3 | A và B cùng mở hộp liên hệ, B gắn X, A gắn Y | A nhận xung đột vì tập id đã khác. X không mất. Tải bản mới, thêm Y, lưu được cả hai |
| S4 | A mở hộp sửa máy và không đổi khách, B gắn liên hệ. Hoặc A mở hộp liên hệ, B sửa ghi chú của máy | A lưu được ngay, không có `ConflictAlert`. Phần của B còn nguyên |
| S5 | GET nền về bản mới khi hộp đang mở | Nháp, `base_version` và `base_contact_ids` của hộp không đổi |
| S6 | Đóng hộp X trong khi chờ tải bản mới, mở lại hộp | Kết quả của lượt cũ không tác động hộp mới |
| S7 | PUT thành công sau khi đã rời màn | Không đổi state. Quay lại thì đọc GET mới rồi mới mở khóa |
| S8 | PUT hoặc POST về sau khi đổi người hay phạm vi | Không thông báo, không điều hướng, không ghi cache |
| S9 | Chi tiết 404 khi hộp sửa đang mở | Đóng hộp, bỏ nháp, trang báo không tìm thấy |
| S10 | PUT trả 404 | GET chi tiết được gọi lại. Cũng 404 thì như S9. Vẫn 200 thì lỗi ở ô trạm nếu vừa đổi trạm, còn lại là lỗi chung |
| S11 | Khách của máy đổi khi hộp liên hệ đang mở. Nhánh a: bản gốc rỗng, A chọn liên hệ của khách cũ. Nhánh b: bản gốc có liên hệ | a: 422 `CONTACT_NOT_OF_CUSTOMER`. b: 409. Cả hai hiện `ConflictAlert`, không ghi gì. Tải bản mới: bỏ lựa chọn cũ, tìm liên hệ của khách mới |
| S12 | BIOS về sau khi đã đóng hộp, rồi mở lại | Hộp mới ở `idle`, DOM không có mật khẩu |
| S13 | BIOS về sau khi đổi người trên cùng tab | DOM và cache không có mật khẩu |
| S14 | BIOS 403 vì vừa bị thu quyền | Báo lỗi trong hộp. Chi tiết được đọc lại, DTO hết khóa giá thì phần BIOS biến mất, hộp đóng |
| S15 | Rời máy 1 sang máy 2 khi GET máy 1 chưa về | Màn chỉ hiện máy 2 |
| S16 | Chi tiết 404 sau khi đã hiện, người dùng bấm Back | EQ-01 đọc lại, không hiện máy đã mất từ cache |
| S17 | A vừa được cấp quyền xem giá ở máy chủ, màn chưa biết, A lưu ghi chú | Lưu được, bốn giá còn nguyên (QĐ3) |
| S18 | A mở hộp sửa máy chưa có liên hệ và đổi khách, B vừa gắn liên hệ | 422 `EQUIPMENT_HAS_CONTACTS` tại ô khách, nháp còn nguyên, không phải xung đột. Chi tiết được đọc lại, khối liên hệ hiện liên hệ của B. A chọn lại khách cũ (và chi nhánh, vì đổi khách đã bỏ chi nhánh) thì lưu được, vì `version` không đổi |
| S19 | A vừa lưu đổi khách, GET chi tiết chưa về, bấm "Gắn liên hệ" | Nút khóa. GET về rồi mới mở, hộp tìm theo khách mới |

#### 8. Chỗ hiện của từng lỗi

`codeToField` của hộp máy: `SLA_LEVEL_INVALID → sla_level_id`, `BRANCH_NOT_OF_CUSTOMER → branch_id`, `CUSTOMER_NOT_FOUND → customer_id`. Thêm `NOT_FOUND → station_id` **chỉ khi** cờ `submittedWithChangedStation` của lần gửi đó là `true` (mục 5.4).

| Mã | Khi nào | Chỗ hiện |
|---|---|---|
| 400 `VALIDATION_FAILED` có `issues` | Lọt kiểm tại màn | Tại ô, ô lạ thì lỗi chung |
| 409 `CONFLICT`, `field: serial_no` | Trùng S/N | Ô S/N, câu "Số S/N này đã có", qua `textByCode: { CONFLICT: 'equipment-form:errors.serialTaken' }` |
| 409 `STALE_VERSION` | Hộp máy: lệch `base_version`. Hộp liên hệ: lệch `base_contact_ids` | `ConflictAlert` đầu hộp đó, hộp kia không ảnh hưởng |
| 422 `CATALOG_CODE_UNKNOWN`, `CATALOG_CODE_INACTIVE` | Danh mục đổi sau khi mở hộp | Ô theo `details.field` |
| 422 `EQUIPMENT_HAS_CONTACTS` | Đổi khách khi còn liên hệ, kể cả liên hệ người khác vừa gắn | Ô khách hàng, chi tiết được đọc lại |
| 422 `CUSTOMER_NOT_FOUND`, `BRANCH_NOT_OF_CUSTOMER` | Khách hoặc chi nhánh vừa đổi | Ô khách, chi nhánh |
| 422 `SLA_LEVEL_INVALID` | Gán **mới** một mức vừa bị ngừng sau khi mở hộp | Ô mức SLA |
| 422 `CONTACT_NOT_OF_CUSTOMER` | Khách của máy vừa đổi, hộp mở lúc máy chưa có liên hệ (S11 nhánh a) | `ConflictAlert` đầu hộp liên hệ, như 409 |
| 404 `NOT_FOUND` | Trạm mới ngoài phạm vi, hoặc máy không còn | S10 |
| 403 `FORBIDDEN` khi ghi | Vừa bị thu quyền | Lỗi chung, giữ nháp |
| 429, 5xx, mạng | – | Lỗi chung của hộp, hộp BIOS thì trong hộp |
| 403, 404 khi đọc | – | Bảng 7.1 |

**Từng ô khi nhập sai**

| Ô | Lỗi tại màn (khóa trong `equipment-form:errors`) |
|---|---|
| `serial_no` | `required`, `tooLong` |
| `equipment_type`, `customer_id`, `station_id` | `required` |
| Chín ô chữ còn lại | `tooLong` |
| `equipment_status`, `service_status`, `os`, `branch_id`, `sla_level_id` | Chỉ có lỗi từ máy chủ, hiện tại ô |
| Bảy ô ngày | `dateInvalid` |
| `bios_password` | `biosRequired` (hộp sửa), `biosRequiredCreate` (hộp tạo), `biosTooLong`, `biosConfirm` |

#### 9. Bản dịch

Chữ chung dùng lại: `customers:sync.*`, `equipment:filters.inactive` (nhãn "(đã ngừng dùng)"), `equipment:filters.branchNeedsCustomer`, `equipment:lookup.{open,openItem,actionsHeader,warrantyRange}`, `equipment:emptyValue`, `customers:picker.*`, `customers:contact.fields.*`, `customers:contact.filters.*` (ô tìm và gợi ý nhập từ 3 chữ số), `customers:contact.empty.noMatches`, `customers:list.pagination.*`, `common:*`, `errors:*`. Hai tệp mới tự được nạp theo tên. Không chép chữ từ `samples:*`. Nhãn trạng thái và trạm viết đúng như `equipment:fields.*` của EQ-01.

`i18n/vi/equipment-form.json` (13A):

```json
{
  "createTitle": "Tạo thiết bị", "editTitle": "Sửa thiết bị",
  "groups": { "identity": "Nhận dạng", "place": "Khách hàng và trạm", "status": "Trạng thái và dịch vụ", "dates": "Các mốc ngày",
    "software": "Phần mềm", "bios": "Mật khẩu BIOS", "note": "Ghi chú" },
  "fields": {
    "serial_no": "Số S/N", "terminal_no": "Terminal No.", "equipment_type": "Loại máy", "model": "Model", "manufacturer": "Hãng sản xuất",
    "distributor": "Nhà phân phối", "customer_id": "Khách hàng", "branch_id": "Chi nhánh", "station_id": "Trạm",
    "equipment_status": "Trạng thái thiết bị", "service_status": "Trạng thái dịch vụ", "sla_level_id": "Mức SLA", "contract_no": "Số hợp đồng",
    "install_date": "Ngày lắp đặt", "service_date": "Ngày bắt đầu dịch vụ", "relocation_date": "Ngày di dời", "manufacture_date": "Ngày sản xuất",
    "ship_date": "Ngày xuất hàng", "warranty_start": "Bảo hành từ", "warranty_end": "Bảo hành đến", "software_version": "Phiên bản phần mềm",
    "firmware_version": "Phiên bản firmware", "os": "Hệ điều hành", "os_version": "Phiên bản hệ điều hành", "note": "Ghi chú",
    "bios_password": "Mật khẩu BIOS"
  },
  "none": "Không chọn", "noSla": "Chưa có mức SLA", "sourceLoading": "Đang tải danh sách...",
  "sourceError": "Không tải được danh sách này. Giá trị hiện tại vẫn được giữ.",
  "currentValue": "Giá trị hiện tại",
  "customerHasContacts": "Máy đang có liên hệ. Phải gỡ hết liên hệ trước khi đổi khách hàng.",
  "bios": { "keep": "Giữ nguyên", "unset": "Không đặt", "set": "Đặt mới", "clear": "Xóa", "newValue": "Mật khẩu BIOS mới",
    "spaceHint": "Khoảng trắng cũng được tính.", "confirmClear": "Tôi muốn xóa mật khẩu BIOS của máy này" },
  "contacts": { "title": "Gắn liên hệ cho máy", "selected_one": "Đã gắn {{count}} liên hệ", "selected_other": "Đã gắn {{count}} liên hệ",
    "selectedEmpty": "Chưa gắn liên hệ nào.", "add": "Thêm", "remove": "Gỡ",
    "addContact": "Thêm liên hệ {{name}}", "removeContact": "Gỡ liên hệ {{name}}", "added": "Đã chọn", "customerEmpty": "Khách hàng này chưa có liên hệ nào.",
    "limit": "Mỗi máy gắn tối đa {{max}} liên hệ." },
  "errors": { "required": "Vui lòng nhập trường này.", "tooLong": "Nội dung vượt quá độ dài cho phép.", "invalid": "Giá trị chưa hợp lệ.",
    "dateInvalid": "Ngày chưa đúng.",
    "biosRequired": "Nhập mật khẩu mới, hoặc chọn Giữ nguyên.", "biosRequiredCreate": "Nhập mật khẩu mới, hoặc chọn Không đặt.", "biosTooLong": "Mật khẩu tối đa 256 ký tự.",
    "biosConfirm": "Đánh dấu xác nhận trước khi xóa.", "serialTaken": "Số S/N này đã có." }
}
```

`i18n/en/equipment-form.json`:

```json
{
  "createTitle": "Create machine", "editTitle": "Edit machine",
  "groups": { "identity": "Identity", "place": "Customer and station", "status": "Status and service", "dates": "Dates",
    "software": "Software", "bios": "BIOS password", "note": "Note" },
  "fields": {
    "serial_no": "Serial No.", "terminal_no": "Terminal No.", "equipment_type": "Machine type", "model": "Model", "manufacturer": "Manufacturer",
    "distributor": "Distributor", "customer_id": "Customer", "branch_id": "Branch", "station_id": "Station",
    "equipment_status": "Equipment status", "service_status": "Service status", "sla_level_id": "SLA level", "contract_no": "Contract No.",
    "install_date": "Install date", "service_date": "Service start date", "relocation_date": "Relocation date", "manufacture_date": "Manufacture date",
    "ship_date": "Ship date", "warranty_start": "Warranty from", "warranty_end": "Warranty to", "software_version": "Software version",
    "firmware_version": "Firmware version", "os": "Operating system", "os_version": "OS version", "note": "Note",
    "bios_password": "BIOS password"
  },
  "none": "None", "noSla": "No SLA level", "sourceLoading": "Loading list...",
  "sourceError": "Could not load this list. The current value is kept.",
  "currentValue": "Current value",
  "customerHasContacts": "This machine has contacts. Remove all of them before changing the customer.",
  "bios": { "keep": "Keep", "unset": "Not set", "set": "Set new", "clear": "Clear", "newValue": "New BIOS password",
    "spaceHint": "Spaces are part of the password.", "confirmClear": "I want to clear the BIOS password of this machine" },
  "contacts": { "title": "Machine contacts", "selected_one": "{{count}} contact attached", "selected_other": "{{count}} contacts attached",
    "selectedEmpty": "No contacts attached.", "add": "Add", "remove": "Remove",
    "addContact": "Add contact {{name}}", "removeContact": "Remove contact {{name}}", "added": "Selected", "customerEmpty": "This customer has no contacts yet.",
    "limit": "A machine can have at most {{max}} contacts." },
  "errors": { "required": "This field is required.", "tooLong": "This text is too long.", "invalid": "This value is not valid.",
    "dateInvalid": "This date is not valid.",
    "biosRequired": "Enter a new password, or choose Keep.", "biosRequiredCreate": "Enter a new password, or choose Not set.", "biosTooLong": "The password can have at most 256 characters.",
    "biosConfirm": "Tick the box before clearing.", "serialTaken": "This S/N already exists." }
}
```

`equipment-detail.json` (13B). Nhãn trường của máy dùng lại `equipment-form:fields.*`, riêng dòng máy, số module, bảo hành, cập nhật lúc dùng `equipment:fields.{equipment_line,module_count,warranty,updated_at}`. Của liên hệ dùng lại `customers:contact.fields.*`.

| Khóa | vi | en |
|---|---|---|
| `edit`, `create` | Sửa thiết bị. Tạo thiết bị | Edit machine. Create machine |
| `noStatus` | Chưa khai trạng thái | Status not set |
| `basic.title`, `install.title` | Thông tin cơ bản. Lắp đặt và bảo hành | Basic information. Installation and warranty |
| `contacts.title`, `contacts.manage`, `contacts.empty` | Liên hệ. Gắn liên hệ. Máy chưa có liên hệ nào. | Contacts. Manage contacts. This machine has no contacts. |
| `modules.title`, `modules.empty` | Cây module. Máy chưa có dữ liệu module. | Module tree. This machine has no module data. |
| `modules.fields.sparepart_code`, `description`, `brand`, `model_type`, `serial_no`, `factory_serial_no` | Mã linh kiện. Mô tả. Hãng. Kiểu. Số S/N. S/N nhà máy | Part code. Description. Brand. Type. S/N. Factory S/N |
| `modules.fields.hardware_version`, `software_version`, `made_date`, `warranty` | Phiên bản phần cứng. Phiên bản phần mềm. Ngày sản xuất. Bảo hành | Hardware version. Software version. Made date. Warranty |
| `parts.title`, `parts.empty` | Thay linh kiện. Chưa có dữ liệu. Phần này có từ giai đoạn 3. | Part replacements. No data yet. Available from phase 3. |
| `tickets.title`, `tickets.empty` | Lịch sử ticket. Chưa có ticket nào. | Ticket history. No tickets yet. |
| `log.title`, `log.empty` | Nhật ký thay đổi. Chưa có thay đổi nào. | Change log. No changes yet. |
| `bios.state.set`, `bios.state.unset` | Đã đặt. Chưa đặt | Set. Not set |
| `bios.view`, `bios.title`, `bios.reveal` | Xem mật khẩu BIOS. Mật khẩu BIOS. Hiện mật khẩu | View BIOS password. BIOS password. Reveal password |
| `bios.logged`, `bios.none` | Mỗi lần xem đều được ghi vào nhật ký. Máy chưa đặt mật khẩu BIOS. | Every view is recorded in the log. No BIOS password is set. |

#### 10. Trợ giúp kiểm thử mới

```ts
// test/helpers/equipment-form.tsx (13A). makeEquipment, CATALOG_ITEMS nhập từ './equipment' của Task 12, makeContact từ './customers' (đã có)
export const PRICES: Readonly<Record<EquipmentSensitiveField, number>>;           // { 100, 0, 99.5, 12.25 }, tự dựng
export function makeEquipmentDetail(overrides?: Partial<EquipmentDetailDto>): EquipmentDetailDto;   // KHÔNG có khóa giá
export function makeSensitiveDetail(overrides?: Partial<EquipmentDetailDto>): EquipmentDetailDto;   // có đủ bốn khóa giá
export const OS_ITEMS: CatalogItemDto[];                                          // nhóm OS, có ít nhất một mã đã ngừng
export function readyCatalogs(): { catalogs: EquipmentCatalogs; os: SourceState<CatalogItemDto[]> };
export function biosCanary(): string;                                             // chuỗi ngẫu nhiên mỗi lần, có khoảng trắng hai đầu
export function cacheHolds(client: QueryClient, text: string): boolean;           // tìm trong cả query cache và mutation cache

// test/helpers/equipment-detail.tsx (13B)
export interface DetailMockOptions {
  details?: EquipmentDetailDto[];                                                  // máy chủ đang giữ, mặc định [makeEquipmentDetail()]
  equipment?: EquipmentListItemDto[];                                              // danh sách của EQ-01, mặc định lấy từ details
  customerContacts?: ContactDto[]; modules?: EquipmentModuleNodeDto[]; log?: AuditLogDto[]; bios?: string | null;
  created?: EquipmentDetailDto;                                                    // phản hồi của POST, thêm vào details. Mặc định id 900
  handler?: CustomerHandler;                                                       // chạy trước mọi thứ, để ca nào cần thì trả lỗi khác hoặc treo
}
export function mockEquipmentDetailApi(options?: DetailMockOptions): {
  requests: Captured[]; gets: (path: string) => Captured[]; writes: () => Captured[];   // writes: PUT, POST, trừ /me/preferences
  setDetail: (next: EquipmentDetailDto) => void;                                   // người khác vừa sửa: thay bản cùng id máy chủ đang giữ
};
export function renderEquipmentDetail(options?: { path?: string; session?: FakeSessionController; queryClient?: QueryClient }):
  ReturnType<typeof renderEquipment>;                                             // path mặc định '/thiet-bi/101'

// e2e/real/equipment-detail.fixture.ts (13B)
export function getEquipmentViaApi(apiCall: ApiCallFn, session: RealSession, id: number): Promise<EquipmentDetailDto>;
export function putBodyOfEquipment(dto: EquipmentDetailDto, patch?: Partial<UpdateEquipmentInput>): UpdateEquipmentInput;   // 25 khóa thường và base_version. Giá, BIOS chỉ có khi nằm trong patch
export function putEquipmentViaApi(apiCall: ApiCallFn, session: RealSession, id: number, body: UpdateEquipmentInput): Promise<EquipmentDetailDto>;
export function putContactsViaApi(apiCall: ApiCallFn, session: RealSession, id: number, body: UpdateEquipmentContactsInput): Promise<ContactDto[]>;   // base_contact_ids lấy từ getEquipmentViaApi(...).contacts
export function openEquipmentDetail(page: PwPage, id: number): Promise<void>;
export function importPricesViaExcel(apiCall: ApiCallFn, session: RealSession,
  row: { serial_no: string; customer_name: string; station_name: string; prices: Readonly<Record<EquipmentSensitiveField, string>> }): Promise<void>;
// POST /equipment/import, multipart như e2e/real/audit.spec.ts:228–244 (mode 'ALL_OR_NOTHING', dry_run 'false'), tệp dựng bằng buildMinimalTextXlsx.
// Tiêu đề: 'Số seri (S/N)', 'Khách hàng', 'Trạm dịch vụ', 'Giá niêm yết', 'Giá bán', 'Giá quyết toán', 'Giá vốn' (M3/import-columns.ts:11–43). Khác 200, hoặc không đúng
// imported_rows === 1 && errors.length === 0, thì ném câu cố định: máy chủ trả 200 cả khi dòng bị từ chối.
```

**`mockEquipmentDetailApi`** gọi `mockEquipmentApi({ equipment, handler })` của Task 12, nên danh mục, trạm, khách, chi nhánh, mức SLA, tra nhanh và tùy chọn EQ-01 có sẵn. `handler` truyền vào chạy `options.handler` trước, rồi tới các route sau, còn lại trả `NOT_HANDLED`:

| Route | Trả |
|---|---|
| `GET /equipment/:id`, `/modules`, `/tickets`, `/log`, `/bios-password` | Dữ liệu đang giữ. `/tickets` là trang rỗng. `/log` cắt trang theo query. Id lạ: 404 `NOT_FOUND` |
| `PUT /equipment/:id` | `base_version` khác `version`: 409 có `details.current_version`. Đổi khách khi còn liên hệ: 422 `EQUIPMENT_HAS_CONTACTS`, `details.field = 'customer_id'`. Đạt thì ghi và tăng `version` |
| `PUT /equipment/:id/contacts` | `base_contact_ids` khác tập id đang giữ: 409 không `details`. Id không thuộc khách của máy: 422 `CONTACT_NOT_OF_CUSTOMER`. Đạt thì ghi, **không** tăng `version` |
| `POST /equipment` | `created` |
| `GET /catalog/OS` | `OS_ITEMS` |
| `GET /customers/:id` | Khách 20 hoặc 21, tên như danh sách. Ô khách gọi route này khi khách đang chọn không có trong trang |
| `GET /customers/:id/contacts` | `customerContacts` của khách đó, lọc `q`, cắt trang |
| `/me/preferences` với `screen_code` là `EQ-02` | Giữ riêng, không lẫn với EQ-01 |

Ở 13A chưa có tệp này. `EquipmentFormModal.test.tsx` và `EquipmentContactsModal.test.tsx` gọi thẳng `mockEquipmentApi({ handler })`, `handler` tự trả `GET /customers/:id` và `GET /customers/:id/contacts`. Riêng 13-M15, `handler` còn phải trả `GET /customers` có `q` với danh sách **không có khách 21**: mock gốc trả cứng cả 20 và 21, không lọc theo `q`, nên không vào được nhánh `fallbackLabel`. Danh mục và `OS` đưa qua props bằng `readyCatalogs()`.

Mọi GET tự xử lý phải gọi `advanceClock()` (từ `./customers`): `mockEquipmentApi` chỉ tăng giờ cho GET do chính nó trả, mà khóa ghi chỉ mở khi bản đọc **mới hơn** lần ghi. Thiếu lời gọi này thì nút khóa mãi.

`renderEquipmentDetail` tự dựng theo mẫu `renderEquipment`: mọi `managementRoutes` có `path.startsWith('/thiet-bi')` và `/tai-khoan`, `key={scopeSeq}`. Không sửa hai tệp trợ giúp của Task 10, 12.

So sánh có thể in giá, BIOS, tên hay số điện thoại luôn qua `expectSafe`, chỉ báo câu cố định.

#### 11. Tiêu chí đạt

Mỗi đối chứng tạm bỏ đúng **một** điều kiện của mã sản phẩm, không sửa đầu vào của ca. Một ca ghi hai đối chứng thì chạy hai lượt riêng, bỏ từng cái. `[Hồi quy]`, `[Bố cục]` không cần đối chứng. Ca ghi `[Hồi quy]` vì có nhiều lớp cùng chặn thì cột cuối nêu ca chứng minh từng lớp.

**13V, 13N – ca đã có trên `dev` (#167, #173), màn dựa vào, không viết lại.** Mã ca lấy theo tên trong mã. Không ghi khác thì ở `apps/api/test/m3/record-version.e2e.test.ts`.

| Ca trong mã | Chứng minh | Chỗ |
|---|---|---|
| 13V-1, 13V-2, 13V-9 | Bắt đầu từ 1, đổi thật tăng 1, không đổi giữ nguyên, thiếu `base_version` 400, cũ thì 409 | `:208–212` |
| 13V-3 | Hai PUT đồng thời: một 200, một 409. Khóa dòng chỉ được chứng minh khi chạy PostgreSQL thật (CI), PGlite chỉ chứng minh phép so | `:214–217` |
| 13V-4 | 409 đi trước 404 của trạm mới. Máy ngoài phạm vi 404, 403 trường nhạy cảm đi trước 409 | `:222–270` |
| 13V-5, 13V-7 | Chỉ đổi giá hay BIOS cũng tăng. Người không xem được giá vẫn thấy `version` mới. Nhật ký không có `version` | `:219,272–301` |
| 13V-6 | Nhập thiết bị tăng khi đổi thật. Nhập module và **liên hệ không tăng** | `:303–341` |
| 13V-8, 13V-9 | `PUT /contacts` lệch tập thì 409 không `details`, 409 đi trước 422, không xét thứ tự và trùng, **`version` không đổi**. Hai lần lưu đồng thời: một 200, một 409. Thiếu `base_contact_ids` 400 | `:343–399` |
| 13V-10 | QĐ3 | `:401`, `sensitive.e2e.test.ts:1476`, `packages/shared/test/record-version.test.ts` |
| 13V-11 | QĐ4 cho PUT | `equipment.e2e.test.ts:993` |
| 13V-12 | Migration `0015` | `record-version-migration.test.ts:71,94` |
| Không mang mã 13V | 403 khi gửi giá, BIOS mà thiếu quyền. Nhật ký che và không che giá (QĐ-b). Nhập Excel để trống ô giá thì giữ | `sensitive.e2e.test.ts:1339,456`, `import-equipment.e2e.test.ts:3442–3456` |
| 13N-1, 13N-3 | QĐ-a: ô mức SLA trống, hoặc ghi đúng tên mức đã ngừng đang gắn, thì nhập được, giữ mức, nhật ký chỉ có dòng `model` | `import-equipment.e2e.test.ts:1346–1402` |
| 13N-2 | Gán mới mức đã ngừng bằng Excel: `SLA_LEVEL_INVALID`, không ghi gì | `import-equipment.e2e.test.ts:1404` |

Chưa có ca máy chủ cho hai tình huống giao nhau của máy và liên hệ. Mã đã đúng, nên màn kiểm bằng 13-E11 (`[Hồi quy]`, máy chủ thật), không mở thêm PR máy chủ.

**PR 13A – logic, client, hook**

| Ca | Khẳng định | Tầng kiểm/helper | Đối chứng |
|---|---|---|---|
| 13-F1 | `EQUIPMENT_FORM_FIELDS` đúng bằng tập khóa của `createEquipmentSchema` trừ `EQUIPMENT_SENSITIVE_FIELDS` | `equipment-form.test.ts` | Bỏ một tên |
| 13-F2 | Sửa một ô, DTO **có** bốn giá: đủ 25 khóa và `base_version` của bản gốc. `[Hồi quy]` không có khóa giá hay `bios_password` nào (`Object.hasOwn`) | `equipment-form.test.ts` | Bỏ `base_version: base.version` |
| 13-F3 | DTO thiếu khóa giá: `bios` là `null`, không có khóa BIOS | cùng tệp | `hasSensitiveAccess` chỉ xét quyền |
| 13-F4 | Chỉ thiếu một trong bốn khóa giá: coi như không được xem | cùng tệp | Đổi "cả bốn" thành "có một" |
| 13-F5 | BIOS: `keep` không có khóa, `set` giữ khoảng trắng hai đầu, `clear` gửi `null` | cùng tệp, `biosCanary` | Đưa giá trị `set` qua `textOrNull` |
| 13-F6 | Tạo máy: không có khóa giá, khóa BIOS chỉ có khi `set` | cùng tệp | Bỏ điều kiện `mode === 'set'` quanh khóa BIOS |
| 13-F7 | Đổi khách: chi nhánh về `null`. Chọn lại đúng khách cũ: giữ | cùng tệp | Bỏ điều kiện khác id |
| 13-F8 | Nhiều ô sai cùng lúc (S/N trống, chưa chọn khách, Terminal No. quá dài, một ngày trong `badDates`): trả đủ mọi lỗi, đúng khóa `required`, `tooLong`, `dateInvalid` | cùng tệp | Bỏ phần ghép `badDates`. Rồi bỏ phép kiểm trước ba ô bắt buộc (ra `invalid` thay `required`) |
| 13-F8b | `set` rỗng: hộp tạo ra `biosRequiredCreate`, hộp sửa ra `biosRequired`. Chuỗi toàn khoảng trắng hợp lệ | cùng tệp | Bỏ vế `kind === 'create'` |
| 13-F9 | `buildContactsInput`: `base_contact_ids` đúng bằng tập id của bản gốc dù lựa chọn đã thêm và gỡ, không có khóa `base_version` | cùng tệp, `expectExactIdSet` | Lấy `base_contact_ids` từ `selectedIds` |
| 13-F10 | `isContactsConflict`: đúng với `STALE_VERSION` và `CONTACT_NOT_OF_CUSTOMER`, sai với 409 `CONFLICT`, 422 khác, lỗi mạng | cùng tệp | Bỏ vế `CONTACT_NOT_OF_CUSTOMER` |
| 13-C1 | Tám hàm đúng phương thức, đường dẫn, query. `updateEquipment` nhận `serial_no: '  SN-01  '`, `terminal_no: '   '` thì thân PUT đã chuẩn hóa. Đối tượng dư `equipment_line` thì ném lỗi, 0 yêu cầu | `equipment-detail.test.ts` (api-client) | Bỏ `.parse` trong `updateEquipment` |
| 13-W1 | Bốn khóa đúng dạng, có `userId`, có query ở hai danh sách phân trang | `equipment-detail.test.tsx`, `k7` | Bỏ `userId` khỏi khóa |
| 13-W2 | Thiếu quyền: 0 GET, 0 ghi. `useEquipmentContactsUpdate` cần `contact.manage`, không cần `equipment.manage` | `session` | Đổi quyền của hook liên hệ |
| 13-W3 | Ghi xong làm mới `equipment` và `audit`, không đụng `customers` | `query` | Bỏ `['audit']` |
| 13-W4 | Vừa lưu đổi khách của máy, chưa đọc lại chi tiết: ghi liên hệ của máy đó trả `busy`, 0 PUT. Đọc lại xong thì ghi được. Máy khác vẫn ghi được | `createDeferred` | Tách `lockId` riêng cho liên hệ |
| 13-W5 | `it.each` PUT máy 403, 404, 422 `EQUIPMENT_HAS_CONTACTS`; PUT liên hệ 403, 404; `read` 403, 404: GET chi tiết được gọi lại đúng một lần. PUT máy 500 thì không gọi lại | `equipment-detail.test.tsx` | Bỏ `invalidateQueries` của từng hook. Rồi bỏ `EQUIPMENT_HAS_CONTACTS` khỏi các mã phải đọc lại |
| 13-W6 | `read` trả đúng giá trị. `[Hồi quy]` `cacheHolds` là `false` lúc đang đọc và sau khi đọc | `biosCanary`, `cacheHolds` | Bỏ dòng chép mật khẩu vào biến cục bộ trong `request` |
| 13-W7 | Đổi thế hệ **bên trong spy của `queryClient.invalidateQueries`** (bước cuối của lõi, sau lần lõi tự kiểm): `read` trả `stale`, không có khóa `biosPassword`. Đổi sớm hơn thì lõi đã chặn, ca không chứng minh gì | `setScopeGeneration` của `createFakeSession` | Bỏ phép so thế hệ sau `await` trong `read` |
| 13-W8 | Như 13-W7 cho ba hook ghi (`it.each`): trả `stale`, không có `data` | cùng cách, mẫu 10-W1.4 | Bỏ phép so thế hệ sau `await` trong khuôn ghi chung của tệp |
| 13-R1 | `useRecordModal` có `isConflict` nhận 422 `CONTACT_NOT_OF_CUSTOMER`: `hasConflict` đúng, `submitError` là `null`, đọc lại đúng `queryKey`. Không truyền `isConflict` thì lỗi đó là `submitError`, còn `STALE_VERSION` vẫn là xung đột | `pages/customers/useRecordModal.test.tsx` | Thay `isConflict(result.error)` bằng `isStaleVersionError(result.error)` |

**PR 13A – hai hộp**

| Ca | Khẳng định | Tầng kiểm/helper | Đối chứng |
|---|---|---|---|
| 13-M1 | Hộp sửa hiện đúng giá trị của 25 ô. Lưu không sửa gì gửi đúng bản gốc | `EquipmentFormModal.test.tsx` | Bỏ một ô khỏi `draftFromEquipment` |
| 13-M2 | Không được dùng phần BIOS: không có nhóm "Mật khẩu BIOS" trong DOM, thân gửi không có khóa BIOS | cùng tệp | Cho `draftFromEquipment` luôn trả `bios: { mode: 'keep' }` |
| 13-M3 | Thiếu `customer.view`: 0 GET khách, chi nhánh, ô khóa, hiện tên từ DTO, vẫn gửi đủ id cũ | cùng tệp | Bỏ điều kiện quyền của nguồn chi nhánh |
| 13-M4 | Thiếu `sla.manage`: dưới ô nêu đúng quyền thiếu, không ghi "đang tải", lưu vẫn gửi `sla_level_id` cũ. `[Hồi quy]` ô khóa và 0 GET mức: hook tự kiểm quyền, nguồn chưa sẵn sàng cũng khóa ô | cùng tệp | Bỏ nhánh `missingPermissionText` của ô mức SLA |
| 13-M5 | Nguồn danh mục lỗi: ô đó khóa, ô khác không, giữ giá trị, thử lại mở được | cùng tệp | Bỏ điều kiện khóa ô khi nguồn chưa sẵn sàng |
| 13-M6 | Mã, trạm, mức đã ngừng chỉ có khi bản gốc đang dùng, kèm nhãn | cùng tệp | Bỏ lọc `active` |
| 13-M7 | `it.each` mã lỗi ở mục 8: lỗi hiện đúng ô. 409 S/N hiện câu riêng | cùng tệp | Bỏ một dòng `codeToField` |
| 13-M8 | 404 khi không đổi trạm: lỗi chung. Khi đổi trạm: tại ô trạm. Sau đó chọn lại trạm cũ: lỗi ở ô mất và **không** hiện lỗi chung | cùng tệp | Bỏ điều kiện cờ, luôn ánh xạ `NOT_FOUND`. Rồi tính theo nháp đang gõ thay cờ đã chụp |
| 13-M9 | Ngày nhập dở (`badInput`): báo tại ô, 0 lệnh ghi | cùng tệp, `Object.defineProperty(input, 'validity', { configurable: true, value: { badInput: true } })` | Bỏ phần đọc `validity.badInput` |
| 13-M10 | Xóa BIOS chưa đánh dấu: lỗi gắn với ô đánh dấu, 0 lệnh ghi. Đổi sang "Giữ nguyên" thì lỗi mất. Máy chưa đặt BIOS: không có lựa chọn "Xóa" | cùng tệp | Bỏ kiểm `confirmed`. Rồi bỏ điều kiện `has_bios_password` |
| 13-M11 | "Tải bản mới" thay cả nháp lẫn `base_version`, BIOS về "Giữ nguyên" | cùng tệp | Chỉ thay nháp, giữ bản gốc cũ |
| 13-M14 | Dựng lại với `target.base` mới trong **cùng** lượt mở: nháp không đổi, lần lưu vẫn gửi `base_version` lúc mở hộp | cùng tệp, `rerender` | Dựng thân từ `target.base` thay bản gốc trong state |
| 13-M15 | Đổi khách sang khách 21, rồi tìm lại để danh sách không còn khách 21: ô khách không hiện tên khách cũ | cùng tệp | Bỏ điều kiện `draft.refs.customer_id === base.customer_id` quanh `fallbackLabel` |
| 13-M12 | Máy đang gắn mức SLA đã ngừng: ô hiện mức đó kèm nhãn, sửa ghi chú rồi lưu gửi đúng `sla_level_id` cũ. Mức đã ngừng khác không có trong danh sách | cùng tệp | Bỏ ngoại lệ mức của bản gốc khỏi phép lọc |
| 13-M13 | `[Hồi quy]` DTO có bốn giá mang số nhận dạng: hộp tạo và hộp sửa không có số đó, không có ô giá | cùng tệp, `PRICES`, `expectSafe` | – |
| 13-K1 | Chọn ở trang 1, sang trang 2, tìm lại: lựa chọn còn đủ | `EquipmentContactsModal.test.tsx`, `expectExactIdSet` | Lấy lựa chọn từ trang đang hiện |
| 13-K2 | Dựng lại với `target.base` đã có liên hệ mới, cùng lượt mở: lưu vẫn gửi cả tập đang chọn và `base_contact_ids` lúc mở hộp | cùng tệp, `rerender`, `expectExactIdSet` | Lấy `target.base` thay bản gốc trong state |
| 13-K3 | Thiếu `customer.view`: không có phần tìm, hiện quyền thiếu, gỡ được. `[Hồi quy]` 0 GET liên hệ của khách: `useListContacts` tự kiểm quyền | cùng tệp | Bỏ điều kiện ẩn phần tìm |
| 13-K4 | Đủ 200: nút thêm khóa, có câu báo | cùng tệp | Bỏ giới hạn |
| 13-K5 | "Tải bản mới" với máy đã sang khách khác: danh sách đã gắn theo bản mới, lựa chọn cũ bỏ hết, GET liên hệ kế tiếp dùng khách mới, trang 1, không còn từ khóa. Lần lưu sau gửi `base_contact_ids` của bản mới | cùng tệp | Tìm theo `target.base.customer_id` thay bản gốc trong state |
| 13-K6 | Danh sách liên hệ của khách nhận 403 khi đã hiện: DOM và cache không còn tên, số điện thoại của danh sách đó, phần đã gắn còn nguyên | cùng tệp, `cacheHolds` | Bỏ `useDeniedQuery` của danh sách |

**PR 13B – màn**

| Ca | Khẳng định | Tầng kiểm/helper | Đối chứng |
|---|---|---|---|
| 13-1 | Bảy khối, giá trị `null` ra "—" hoặc câu riêng, số module `0` ra `0` | `EquipmentDetailPage.test.tsx` | Dùng `value \|\| '—'` cho số module |
| 13-2 | `it.each` `abc`, `0`, `01`, `-1`, `1.5`, `2147483648`, `99999999999`, `moi`: trang không tìm thấy, 0 GET | cùng tệp | Bỏ phép so biểu thức số. Rồi bỏ phép so với 2147483647 |
| 13-3 | Chi tiết chưa xong: 0 GET ba nguồn con. Khối linh kiện không gọi API nào | cùng tệp, `gets` | Dựng khối con ngay |
| 13-4 | Bốn tổ hợp quyền × khóa giá trong DTO: chỉ "có quyền và có khóa" mới có chỉ báo và nút BIOS | cùng tệp | Bỏ vế quyền, rồi bỏ vế khóa (hai lần chạy) |
| 13-4b | `[Hồi quy]` Đủ quyền, DTO có bốn giá mang số nhận dạng: khối cơ bản và lắp đặt không có số đó, không có chữ về giá | cùng tệp, `PRICES`, `expectSafe` | – |
| 13-5 | Cây module ba tầng đúng cha con, serial `null` ra "—" | `EquipmentPanels.test.tsx` | Dựng phẳng |
| 13-6 | Nhật ký không có cột `entity_id`, chỉ gửi `page`, `page_size`. Tùy chọn cột của hai bảng không lẫn nhau | cùng tệp | Bỏ `tableKey` |
| 13-6b | `[Hồi quy]` QĐ-b: dòng đổi giá có giá trị thật thì hiện cả cũ và mới, dòng máy chủ đã che thì hiện `***`. Không lọc dòng nào, tổng số đúng `total` | cùng tệp, `PRICES`, `expectSafe` | – |
| 13-7 | Một khối 5xx: khối đó hiện lỗi, khối khác còn nguyên, thử lại chỉ gọi khối đó | cùng tệp | Bỏ `error` truyền vào `ListStates` của khối |
| 13-8 | Nhật ký 403 sau khi đã hiện: DOM và `getQueryData(khóa nhật ký)` không còn dữ liệu, chi tiết được đọc lại đúng một lần | cùng tệp, `pageShows` | Bỏ `useDeniedQuery` của khối (cache còn dữ liệu). Rồi bỏ `useEffect` đọc lại chi tiết |
| 13-9 | EQ-01: nút chi tiết và nút của tra nhanh tới đúng id. `[Hồi quy]` Back về đúng trang và lọc | `EquipmentListPage.open.test.tsx` | Bỏ `actions` của danh sách. Rồi bỏ `onOpen` truyền vào `EquipmentLookup` |
| 13-10 | Nút tạo: cần cả `equipment.manage` lẫn `customer.view`. Tạo xong tới `/thiet-bi/<id trả về>` | cùng tệp | Bỏ vế `customer.view`. Rồi bỏ `useEffect` điều hướng |
| 13-10b | Mở EQ-01: 0 GET `/catalog/OS`. Mở hộp tạo: đúng một GET | cùng tệp, `gets` | Bỏ `record.modal !== null` khỏi `enabled` |
| 13-10c | Đang chờ tùy chọn đã lưu, cache có sẵn danh sách không lọc: nút tạo khóa. Có tùy chọn và danh sách rồi thì mở | cùng tệp, `createDeferred` | Truyền thẳng `equipmentQuery` vào `useRecordModal` |
| 13-10d | Ở trang 3 mở hộp tạo, GET nền về còn hai trang: chưa lùi trang, hộp còn nguyên. Đóng hộp thì về trang 2 | cùng tệp, `refetchInBackground` | Bỏ `record.modal === null` khỏi điều kiện lùi trang |
| 13-11 | PUT liên hệ 200 rồi GET chi tiết 500: đúng một thông báo vàng có S/N, không có thông báo xanh, thử lại chỉ gửi GET | `EquipmentDetailPage.test.tsx` | Truyền `needsReload={false}` |
| 13-12 | Lưu liên hệ, rồi lưu máy đổi S/N: chỉ một thông báo, nêu S/N mới | cùng tệp | Bỏ `dismissSaved` của hộp kia khi mở |
| 13-B1 | `[Hồi quy]` Mở hộp: 0 GET. Bấm hai lần trong **cùng một** `act`: đúng một GET (tách hai `act` thì nút đã mất, ref không được kiểm) | `BiosPasswordDialog.test.tsx` | Bỏ ref chặn bấm lặp |
| 13-B2 | `null` ra câu chưa đặt. `[Hồi quy]` giá trị hiện nguyên văn cả khoảng trắng | cùng tệp, `biosCanary` | Bỏ nhánh `value === null` |
| 13-B3 | Đóng hộp đang hiện mật khẩu: DOM không có canary. `[Hồi quy]` query cache, mutation cache, URL, `history.state` cũng không | `EquipmentDetailPage.test.tsx`, `cacheHolds` | Bỏ `setBiosOpen(false)` trong `onClose` |
| 13-B4 | 403, 404, 429, 500: lỗi trong hộp, thử lại được | `BiosPasswordDialog.test.tsx` | Bỏ nhánh đặt pha `failed` |
| 13-N1 | `findTicketApiMatches` cho qua đúng một dạng `` `/equipment/${e}/tickets` ``. Bắt (`it.each`, mỗi mẫu một tệp trong thư mục tạm) `/tickets`, `/tickets/${e}`, `/me/tickets`, `/customers/${e}/tickets`, `/equipment/${e}/tickets/export`, `/equipment/${e}/tickets?x=1`, `${p(e)}/tickets`, `"/equipment/"+e+"/tickets"`. Bản thường ra 0 | `build-no-mock.test.ts` | Bỏ vế `ALLOWED_TICKET_BEFORE`. Rồi bỏ vế `ALLOWED_TICKET_AFTER` |

**Bất đồng bộ** Tệp `EquipmentDetailPage.sync.test.tsx`. Điều khiển bằng `createDeferred`.

| Ca | Tình huống ở bảng 7.4 | Đối chứng |
|---|---|---|
| 13-S1 | S1: 0 thay đổi trước khi tải bản mới, lần lưu sau mang phiên bản mới | "Tải bản mới" chỉ thay nháp, không thay bản gốc |
| 13-S2 | `[Hồi quy]` S2: 409 khi bản mới chỉ khác `version` và giá. Vẫn hiện xung đột, không hiện giá | – (13-S1, 13-M13) |
| 13-S3 | S3: `ConflictAlert` ở hộp liên hệ, 0 thay đổi. Tải bản mới, thêm Y, lần lưu sau gửi đủ X và Y với `base_contact_ids` mới | "Tải bản mới" không thay bản gốc của hộp liên hệ |
| 13-S4 | `[Hồi quy]` S4, cả hai chiều: một PUT, 200, không có `ConflictAlert`, phần của B còn trong bản máy chủ giữ | – |
| 13-S5 | `[Hồi quy]` S5: hai lớp cùng giữ (bản gốc chốt ở `useRecordModal`, và trong state của hộp) | – (13-M14, 13-K2) |
| 13-S6 | `[Hồi quy]` S6: đóng hộp đã gỡ thành phần, nên bỏ `key` ca vẫn xanh | – (của `useRecordModal`) |
| 13-S7 | `[Hồi quy]` S7 | – (của `useRecordModal`) |
| 13-S8 | `[Hồi quy]` S8, cả tạo lẫn sửa: lõi ghi, `useRecordModal` và `key={scopeSeq}` cùng chặn | – (13-W8) |
| 13-S9 | S9: hộp mất, thử lại được 200 thì **không hộp nào tự mở lại**. Ngay khi trang báo không tìm thấy, cache không còn chi tiết, module và nhật ký mang `PRICES`, không có GET nào ngoài GET vừa bị từ chối. Bấm thử lại ra đúng một GET chi tiết | Bỏ `isDenied` truyền vào `useRecordModal`. Rồi bỏ `useEffect` xóa nhóm `['equipment']` |
| 13-S10 | S10, đủ ba nhánh | Bỏ `invalidateQueries` |
| 13-S11 | S11, cả hai nhánh | Nhánh a: bỏ `isConflict` truyền vào `useRecordModal` của hộp liên hệ. Nhánh b `[Hồi quy]` |
| 13-S12 | `[Hồi quy]` S12: đóng hộp đã gỡ thành phần | – (13-B3) |
| 13-S13 | `[Hồi quy]` S13: `read` trả `stale`, `key={scopeSeq}` gỡ màn | – (13-W7) |
| 13-S14 | S14: hết quyền thì phần BIOS mất và hộp đóng. Có quyền trở lại thì hộp không tự mở | Bỏ dòng đặt lại `biosOpen` khi `!showBios` |
| 13-S15 | S15: ở máy 1 mở hộp sửa và sang trang 2 nhật ký, điều hướng sang máy 2: không còn hộp, nhật ký ở trang 1. `[Hồi quy]` GET muộn của máy 1 không hiện | Bỏ `key={id}` |
| 13-S16 | S16: vào từ EQ-01, chi tiết 404, Back. Treo `GET /equipment`, kiểm **ngay trong lúc chờ** rằng DOM và cache không còn máy đã mất. Chờ GET xong mới kiểm thì cache tự được ghi đè, ca không chứng minh gì | Bỏ `useEffect` xóa nhóm `['equipment']` |
| 13-S17 | S17 | Không có ca riêng: máy chủ đã có 13V-10, phía màn là 13-F2 |
| 13-S18 | S18: lỗi ở ô khách, không có `ConflictAlert`, nháp còn, khối liên hệ hiện liên hệ của B. Chọn lại khách cũ rồi lưu được với `base_version` cũ | Bỏ `EQUIPMENT_HAS_CONTACTS` khỏi các mã phải đọc lại |
| 13-S19 | S19: nút khóa khi GET chưa về, mở được sau đó và GET liên hệ dùng khách mới | Tách `lockId` riêng cho liên hệ |

**E2E** `equipment-detail.spec.ts`

| Ca | Khẳng định | Tầng kiểm/helper | Đối chứng |
|---|---|---|---|
| 13-E1 | Từ trang 2 có lọc mở đúng máy, đủ bảy khối, Back về đúng trang và lọc. Từ tra nhanh cũng vậy | `createEquipmentViaApi`, `openEquipmentPage` | Vitest 13-9 |
| 13-E2 | Người trạm A có đủ quyền: màn và năm route đọc của máy trạm B đều 404. PUT, PUT liên hệ và BIOS cũng 404 | `loginWithPermissions`, `apiCall` | – `[Hồi quy]` |
| 13-E3 | Tạo máy trên màn, gán mức SLA, sửa về "Chưa có mức SLA", đọc lại API ra `null`. Trùng S/N báo tại ô | e2e | Vitest 13-M7 |
| 13-E4 | API: trạm ngoài phạm vi 404, chi nhánh khác khách 422, gán mới mức đã ngừng 422, đổi khách khi còn liên hệ 422. Lỗi cuối kiểm thêm trên màn | `apiCall`, `readErrorCode` | – `[Hồi quy]` |
| 13-E5 | COORD gắn hai liên hệ, gỡ một, đọc lại còn đúng một. COORD không có nút sửa máy, PUT máy 403 | `createContact` (`audit.fixture.ts:209`), `expectExactIdSet` | Vitest 13-W2 |
| 13-E6 | **QĐ1, QĐ3:** nhập bốn giá bằng Excel, `ADMIN` mở máy trên màn, sửa ghi chú, lưu. Đọc lại API: ghi chú mới, bốn giá và BIOS còn nguyên. Khối cơ bản, lắp đặt và hộp sửa không có chữ hay số giá nào. **QĐ-b:** nhập lại giá mới bằng Excel, khối nhật ký của `ADMIN` có đủ giá cũ và mới, của COORD là `***` | `importPricesViaExcel`, `getEquipmentViaApi`, `expectSafe` trên chữ của từng khối | Vitest 13-F2, API 13V-10 |
| 13-E7 | BIOS: đặt có khoảng trắng, xem đúng nguyên văn, có một dòng `BIOS_PASSWORD_VIEWED`. Sửa ô khác giữ, xóa có xác nhận thì hết | `fillSecret`, `safely`, `listEquipmentLog` qua `apiCall` | Vitest 13-F5 |
| 13-E8 | Đóng hộp BIOS rồi đăng nhập người khác trên cùng tab: trang không còn mật khẩu | `pageKeepsText` (`users.fixture.ts:499`) | Vitest 13-B3 |
| 13-E9 | Ba phiên COORD, WEB quản lý máy thiếu quyền nhạy cảm, APP có quyền: JSON không có khóa giá, nhật ký che cả hai vế. Đọc BIOS 403. Người có quyền ghi gửi một giá `null` hoặc BIOS: 403. Ghi thường: giá gốc còn nguyên | `loginWithPermissions({ clientType })` | – `[Hồi quy]` |
| 13-E10 | Thiếu `customer.view`, rồi thiếu `sla.manage`: sửa ghi chú lưu được, khách, chi nhánh, liên hệ, mức SLA không đổi, 0 GET nguồn bị cấm. Lặp lại với máy đang gắn mức SLA vừa bị ngừng, người thiếu `sla.manage`: vẫn lưu được (QĐ4) | `trackGets` | Vitest 13-M3, M4, M12 |
| 13-E11 | Hai ngữ cảnh trình duyệt. Cùng sửa một máy, rồi cùng sửa liên hệ: người sau thấy xung đột, tải bản mới, lưu được. Một người sửa ghi chú, một người gắn liên hệ: cả hai lưu được, đọc lại API còn đủ hai phần. Đổi khách khi hộp liên hệ (bản gốc rỗng) đang mở: xung đột, tải bản mới thấy liên hệ của khách mới | e2e, `getEquipmentViaApi`, `expectExactIdSet` | Vitest 13-S1, S3, S11. Phần hai người lưu hai nơi `[Hồi quy]` |
| 13-E12 | `[Bố cục]` Trang, hai hộp, hộp BIOS (dùng giá trị rỗng) ở bốn khổ, vi và en: không tràn, tới được nút cuối. Hai khổ điện thoại đo vùng bấm và cỡ chữ ô nhập từ 16px. Cây module năm tầng không tràn | `VIEWPORTS`, `expectNoOverflowInPageAndDialogs`, `expectAllTouchTargets`, `expectMobileInputFont` | – |

`listEquipmentLog` ở 13-E7 là GET `/equipment/:id/log` gọi thẳng bằng `apiCall`, không phải hàm mới.

#### 12. Bẫy

- Không dựng thân PUT từ DTO bằng `{ ...dto }`. Schema chặn khóa lạ, và khóa giá lọt vào sẽ gây 403 hoặc ghi đè giá mới bằng giá cũ.
- Không gửi giá `null` "cho đủ trường": `null` nghĩa là xóa giá (QĐ3).
- DTO của `ADMIN` vẫn có bốn khóa giá. Chỉ dùng `Object.hasOwn` để xét quyền, không đưa giá trị vào màn, nháp hay log. Giá chỉ hiện ở khối nhật ký (QĐ-b).
- `updateRowInTx` coi giá vắng mặt là xóa. Ai thêm nơi gọi mới ngoài nhập Excel phải gửi đủ bốn giá.
- Không suy quyền xem BIOS từ `has_bios_password`: DTO trả cờ này cho mọi người.
- Mật khẩu BIOS không được qua `useQuery`, `useMutation`, `setQueryData`, giá trị trả của `runScopedWrite`, tên ảnh, thông báo lỗi của kiểm thử.
- `type="date"` nhập dở trả `''`, dễ thành xóa ngày.
- Bản gốc của hộp liên hệ là `customer_id` và `contacts` của **cùng một** lần đọc chi tiết. `base_contact_ids` phải là tập id người dùng đã thấy lúc mở hộp. Lấy tập mới nhất trong cache lúc gửi thì phép kiểm mất tác dụng và xóa mất liên hệ người khác vừa gắn.
- `PUT /equipment/:id/contacts` không nhận `base_version`, gửi vào là 400. `ContactDto.version` là phiên bản của liên hệ, chỉ dùng khi sửa liên hệ ở CU-02, không liên quan việc gắn.
- 409 của liên hệ không có `details.current_version`. Không đọc khóa này để nhận ra xung đột.
- Không suy ra "máy không đổi" từ việc liên hệ lưu được, và ngược lại: hai bên không chặn nhau.
- Danh mục, `OS` đọc ở trang rồi truyền xuống hộp, không dựng `useDeniedQuery` lần hai cho cùng khóa trong một màn. Trường hợp trạm, mức SLA trên EQ-01: xem mục 6.
- Không xóa cache trong lúc các khối con còn dựng, không lọc `type: 'inactive'` (mục 5.5).
- Hộp đặt ngoài `ListStates` và ngoài khối, để lỗi nền không gỡ nháp.
- `navigate` sau khi tạo nằm trong `useEffect` theo `saved`, không nằm trong callback của PUT.
- Không tự thêm API thay linh kiện, nút xóa máy.
- Không chỉ xóa `'/tickets'` khỏi danh sách cấm của `build-no-mock.test.ts`: phải thay bằng `findTicketApiMatches`. Đỏ thì sửa cách viết `getEquipmentTickets`, không nới biểu thức.
- `mockEquipmentApi` ném lỗi với `/catalog/OS` và mọi lệnh ghi. Tệp kiểm mới dùng `mockEquipmentDetailApi`, tệp của Task 12 giữ nguyên.
- Giá trị đặc biệt của ô chọn ("Không chọn", "Chưa có mức SLA") phải nằm ngoài miền mã danh mục: dùng ký tự `@` như `ALL = '@all'` ở `EquipmentFilters.tsx`, không dùng `__all__`.
- Bảng rộng tối thiểu 1680 px (danh sách) và 1480 px (tra nhanh) để mã S/N không bị bẻ dòng. Thêm cột thao tác thì tăng thêm bề rộng cột đó, xem lại ảnh khổ 1440.
- Ca Vitest thao tác nhiều ô trên danh sách 50 dòng dễ quá hạn 5 giây trên CI: dựng danh sách ngắn khi thao tác, hoặc đặt hạn riêng cho ca đó. E2E đọc JSON qua `readJson` của `e2e/real/fixture.ts`.
- **Bốn chỗ chưa chạy thử khi viết kế hoạch.** Sai khác thì ghi vào PR, không đổi hành vi đã chốt:
  - `findTicketApiMatches` mới thử trên chuỗi mẫu và bản đóng gói chưa có `getEquipmentTickets`.
  - `importPricesViaExcel`: hàm đọc giá nhận chuỗi (`M3/equipment-import.service.ts:104`), nên ô chữ của `buildMinimalTextXlsx` có cơ sở dùng được.
  - S4 và S11 nhánh a suy từ mã máy chủ, chưa có ca máy chủ, chờ 13-E11.
  - `validity.badInput` ghi đè được trên ô ngày trơn của jsdom, chưa thử qua `TextInput` của Mantine (13-M9). Không được thì chuyển ca này sang e2e.
- Ca của Task 12 khẳng định danh sách không có cột thao tác hay nút mở phải sửa ở 13B: tại `b2866c4` chỉ có `EquipmentListPage.test.tsx:686` (ca 12-13 so danh sách tiêu đề cột), ghi rõ trong PR.

#### 13. Các bước

Mỗi bước: viết ca, chạy đỏ, viết mã, chạy xanh, commit.

**13A**

1. Tám hàm client. Ca 13-C1.
2. Phần dữ liệu của `test/helpers/equipment-form.tsx` (`PRICES`, `makeEquipmentDetail`, `makeSensitiveDetail`, `biosCanary`, `cacheHolds`, `OS_ITEMS`), rồi `equipment-form.ts`. Ca 13-F1 đến F10.
3. `queries/equipment-detail.ts`, `useOsCatalog.ts`. Ca 13-W1 đến W8.
4. `useRecordModal` (ca 13-R1), `useFieldErrors`. Chạy lại toàn bộ kiểm thử của `pages/customers`.
5. `i18n/{vi,en}/equipment-form.json`, `readyCatalogs`, `EquipmentFormModal`. Ca 13-M1 đến M15.
6. `EquipmentContactsModal`. Ca 13-K1 đến K6.

**13B**

1. `build-no-mock.test.ts`. Ca 13-N1. Làm trước tiên, vì từ lúc có route thì `getEquipmentTickets` mới vào bản đóng gói.
2. `i18n/{vi,en}/equipment-detail.json`, `equipment-detail-columns.ts`, `test/helpers/equipment-detail.tsx`.
3. `BiosPasswordDialog`. Ca 13-B1, B2, B4.
4. Các khối, `EquipmentDetailPage` và `routes/management/equipment-detail.tsx` (route nhập trang nên cùng bước). Ca 13-1 đến 13-8, 13-11, 13-12, 13-B3. Chạy `pnpm --filter @vpm/web test:build` ngay sau bước này.
5. Nối `EquipmentListPage`. Ca 13-9, 13-10 đến 13-10d. Chạy lại kiểm thử của Task 12.
6. Ca bất đồng bộ 13-S1 đến S19.
7. E2E 13-E1 đến E12, ảnh, `test:build`, mở PR.

**Kiểm tra xong** Trong lúc làm: `pnpm --filter @vpm/web exec vitest run <tệp> -t "<ID>:"`, `pnpm --filter @vpm/api-client exec vitest run test/equipment-detail.test.ts`. 13B: `pnpm --filter @vpm/web e2e:real equipment-detail.spec.ts`. Trước khi mở mỗi PR chạy B và `pnpm check:test-safety`. PR có bảng `ID | tệp:dòng ca | điều kiện đã bỏ (tệp:dòng) | dòng FAIL thật`.

**Ảnh** (13B) Bảy khối, cây module, hộp gắn liên hệ, màn thiếu quyền nhạy cảm, hộp xung đột. Khổ 1440×900 và 390×844, đủ vi/en. Chụp bằng phiên **không** có `equipment.view_sensitive`, nên không thể dính giá hay BIOS, kể cả ở khối nhật ký.

#### 14. Phụ thuộc và phần để lại

| Task | Nội dung |
|---|---|
| Đã có trên `dev` | 10A, 10B, #164, 13V (#167), 13N (#173), đặc tả 3.3 (#172), SLA-02 (#175) |
| Cần trước | 13A: không còn, Task 12 đã gộp (#180). 13B: 13A |
| 14 | Sửa tiếp `EquipmentListPage` (nút xuất). 13B để vùng nút ở tiêu đề thành một `Group` cho Task 14 thêm vào. Nhập thiết bị tăng `version`, nhập liên hệ **không** tăng nhưng làm hộp liên hệ đang mở nhận 409. QĐ-c, QĐ-d làm ở Task 14. |
| #171 | QĐ-e: ghi nhật ký khi xuất tệp có giá. Không nằm trong Task 13–15 |
| Quyền | QĐ-f đã vào đặc tả 3.3 (`docs/dac-ta-he-thong-vpm.md:246,248`, #172). Mã không phải đổi theo mặc định: hai vai trò này chưa có `equipment.view` (`apps/api/src/migrations/0004_seed_initial_roles.sql:14–21`). Lưu ý: khối nhật ký ở EQ-02 và nút xuất chỉ đòi `equipment.view` (`M3/equipment.controller.ts:98–109,202–210`), nên GĐ1 không được cấp quyền này cho KTV và trưởng nhóm KTV |
| 15 | Rà quyền EQ-02, ảnh và bản mẫu `/mau`. Phép kiểm `/tickets` làm ở 13B. Task 15 dùng lại hàm ở mục 5.5, không viết bản khác. Mẫu `/equipment/${e}/tickets/export` của ca B2 đã có trong 13-N1 |
| GĐ2, GĐ3 | Khối ticket nhận kiểu thật thay `Page<never>`. Khối linh kiện có API và cột `ticket_id` của module |

#### 15. Câu hỏi cho chủ dự án

Không còn câu nào. Câu về ô ghi tên mức đã ngừng đã chốt 24/12/2026: cho qua khi trùng mức máy đang gắn (QĐ-a).

### Task 14 – EQ-03 nhập ba loại tệp và xuất từ EQ-01

**Phức tạp.** FR-M1-09, FR-M3-03, FR-M3-07, D3, D52–D54, Q4. Hai PR nối tiếp: **14A** (lớp HTTP, hàm client, tải tệp, nút xuất ở EQ-01, fixture Excel), **14B** (màn EQ-03). 14A làm sau khi 13B gộp vào `dev`, 14B làm sau khi 14A gộp (#179 mà 14B dùng đã có trên `dev`, PR #186). Người viết `gemini-4-neon-high` hoặc Opus 5.6 high, trưởng nhóm chọn khi giao. Người soát khác họ model với người viết, gồm phần mã, giao diện và bảo mật.

**Quyết định của chủ dự án 23/12/2026** ảnh hưởng tới task này:

- **QĐ1.** Không có ô giá trên màn EQ-01, EQ-02. Bốn giá vẫn ở CSDL, tệp Excel nhập và xuất, quyền xem như cũ. EQ-01 không thêm chữ nào về giá ở nút xuất. Excel là **đường duy nhất** để người dùng nhập giá, và là chỗ xem giá ngoài nhật ký thay đổi.
- **QĐ2.** Sửa máy và liên hệ của máy có chặn ghi đè (409 `STALE_VERSION`). Nhập Excel không cần phiên bản gốc.
- **QĐ3.** PUT không gửi giá thì giữ nguyên. Nhờ vậy giá đã nhập từ Excel không mất khi sửa máy trên màn. Ca 14-E9.
- **QĐ4.** Máy đang gắn mức SLA đã ngừng vẫn sửa được ô khác trên màn. Phần nhập Excel theo QĐ-a.

**Quyết định của chủ dự án 24/12/2026:**

- **QĐ-a.** Nhập Excel: máy đang gắn mức SLA đã ngừng mà ô mức SLA để trống thì cho qua, giữ nguyên mức; ô ghi đúng tên mức đã ngừng mà máy **đang gắn** cũng cho qua (chốt thêm 24/12/2026). Gán mới mức đã ngừng vẫn `SLA_LEVEL_INVALID`. Máy chủ đã làm ở 13N (#173).
- **QĐ-c.** Nhập Excel được ghi đè phần người khác vừa sửa, hộp xác nhận nói rõ. Ô trống không ghi đè. Máy chủ đã đúng với nhập thiết bị. Nhập module: không áp, giữ theo FR-M3-03, D53 (thay toàn bộ cấu hình), hộp xác nhận nói rõ (chốt 24/12/2026).
- **QĐ-d.** Tệp có dòng lỗi thì mặc định dừng, không nhập dòng nào. Người dùng đổi được. Máy chủ không có mặc định (thiếu `mode` là 400), nên mặc định đặt ở màn, 14B.
- **QĐ-e.** Xuất tệp có giá thì ghi nhật ký. Máy chủ đã làm (#171, PR #182). Task 14 không ghi gì thêm.
- **QĐ-f.** KTV và trưởng nhóm KTV: giai đoạn 1 chưa được xem nhật ký và xuất dữ liệu. Quyền mặc định trên `dev` đã đúng. Đặc tả 3.3 đã ghi (#172).

**Đã đối chiếu** `dev` tại `d89e8b5` (24/12/2026), gồm Task 12 (#180), 13A (#184), 13V (#167), 13N (#173), #171, #183. Phần của 13B (PR #188) đã so lại tên và chữ ký tại `fe7e8fe` (25/12/2026), khớp hết. **(13B)** là đánh dấu thứ lấy từ PR đó. `M3/` là `apps/api/src/modules/m3-equipment/`, `X/` là `apps/api/src/common/excel/`. Đường dẫn khác theo Ràng buộc chung.

#### 1. Đọc trước

- K1–K10, dòng EQ-03 của bảng route, Q4, Quy ước tệp cho Task 6–14 và bảng trạng thái chung.
- `docs/thiet-ke/giao-dien/khung-crud.md` mục 3.2, 3.6, 3.7.
- Đặc tả FR-M1-09, FR-M3-03, FR-M3-07, D3, D52–D54, mục 3.3 (quyền xuất dữ liệu, trường nhạy cảm), mục 11.7 (tiêu đề tiếng Việt).
- Mã mẫu: `queries/roles.ts` (hook ghi), `pages/customers/` của 10A (khối báo sau ghi), `apps/api/test/excel/excel-import.test.ts` (dựng ô).

#### 2. Hiện trạng, dùng lại

| Thứ | Chỗ | Ghi chú |
|---|---|---|
| `createHttp`, `RequestOptions` | `packages/api-client/src/http.ts:8–14,95–170` | Luôn `JSON.stringify` thân và gán `Content-Type: application/json`. Nhánh thành công chỉ đọc JSON |
| Lỗi không phải JSON | cùng tệp, nhánh `!response.ok` | Thành `ApiRequestError(status, 'INTERNAL_ERROR')`, giữ `status` |
| `runScopedWrite`, `useScopedWrite`, `useScopedWriteState`, `acknowledgeScopedReload` | `queries/scoped-write.ts:117–156,244` | Lỗi thì **không** làm mới khóa nào. Thành công thì khóa ở `awaiting_reload` tới khi gọi `acknowledgeScopedReload` |
| `useSessionReady({ permission })` | `session/useSessionReady.ts:41` | `isReadyNow()` đọc phiên sống |
| 403 `FORBIDDEN` | `session/SessionProvider.tsx:402–411` | Đọc lại `/me` ở nền, màn giữ nguyên. Quyền đổi thì dựng lại cả cây, tệp và kết quả mất |
| `AdminAlert`, `FormModalShell`, `ResponsiveRecords` | `components/admin/` | `AdminAlert` bọc nội dung trong thẻ `p`: **không** đặt danh sách hay bảng bên trong |
| `translateApiError`, `translateImportIssue` | `i18n/api-error.ts:114–139,165–174` | Hàm sau chèn nguyên `column` vào câu |
| `missingPermissionText(t, permission)` | `pages/users/user-helpers.ts:62` | |
| `ImportResult`, `ImportErrorItem`, `ImportWarningItem`, `EXCEL_IMPORT_MODES` | `packages/shared/src/api.ts:79–123` | |
| `nav:equipmentImport` | `i18n/{vi,en}/nav.json` | Không sửa `nav.json` |
| `write-excel-file` 4.1.17, `read-excel-file` 9.3.29 | `apps/api/package.json` | Chỉ ở gói API. **Không thêm thư viện nào** |

Trong web chưa có chỗ nào dùng `FileInput`, `URL.createObjectURL`, `beforeunload`. Mantine 9.9.1 có sẵn `FileInput`.

**Lấy từ Task 12, 13.** Đều đã có trên `dev`. Thấy khác bảng này thì dừng, hỏi trưởng nhóm.

| Task | Thứ | Dùng để |
|---|---|---|
| 12 | `EquipmentExportQuery`, `toEquipmentExportQuery` ở `client/endpoints/equipment.ts` | Tham số xuất |
| 12 | `EquipmentListPage.tsx`: state `appliedQuery`, `filtersInitialized`; hàm `applyFilters`, `clearFilters` | Gắn nút xuất, xóa lỗi xuất |
| 12 | `test/helpers/equipment.tsx`: `mockEquipmentApi`, `equipmentSession`, `renderEquipment`, `setupEquipmentTests`, `makeEquipment` | Vitest của 14A |
| 12 | `e2e/real/equipment.fixture.ts`: `createEquipmentViaApi`, `openEquipmentPage`, `readEquipmentTotal` | E2e |
| 13B | `EquipmentListPage.tsx` có nút chi tiết, nút tạo máy, `onOpen`. Vùng nút ở tiêu đề là `<Group wrap="wrap" gap="xs">` gồm `ListPreferences` rồi nút tạo máy | Đặt nút xuất vào giữa hai thứ đó, không đổi phần khác |
| 13B **(13B)** | `e2e/real/equipment-detail.fixture.ts`: `openEquipmentDetail`, `getEquipmentViaApi`, `putEquipmentViaApi`, `putBodyOfEquipment` | Ca 14-E9, E14, E15 |
| #179 | `useReturnFocus(openSeq, fallbackRef)` ở `pages/sla/useReturnFocus.ts` | Trả tiêu điểm khi đóng hộp xác nhận (mục 6) |

**Đã có trên `dev`, dùng được ngay**

- Lọc trạm gồm trạm con, cháu ở cả danh sách và tệp xuất (#164).
- 13V (#167): `PUT /equipment/:id` bắt buộc `base_version` (`M3/equipment.service.ts:921`), không gửi giá thì giữ. `PUT /equipment/:id/contacts` gửi `{ contact_ids, base_contact_ids }`, so **tập id** hiện tại (`:1230`), lệch thì 409 `STALE_VERSION`, không dùng `version` của máy. Nhập thiết bị tăng `version` khi máy đổi thật (`:689`), nhập module và liên hệ thì không. Dùng cho tình huống 14-S11, ca 14-E9.

#### 3. Hợp đồng máy chủ đã kiểm

| Hợp đồng | Chỗ |
|---|---|
| `GET /equipment/import/template?kind=`, ba lệnh nhập cần `equipment.manage`. `GET /equipment/export` cần `equipment.view`. Tuyến tĩnh khai trước `:id`. Ba POST trả **200** | `M3/equipment.controller.ts:85–145` |
| Tên tệp: `vpm-<kind>-template.xlsx`, `vpm-equipment-export.xlsx` | `M3/equipment.controller.ts:94,107` |
| Biểu mẫu là `strictObject`. Module, liên hệ chỉ nhận `mode`, `dry_run`. **Gửi thêm `create_missing_branches` là 400** | `X/upload.ts:50–72` |
| Tệp tối đa 10 MB, 1 tệp, 5 trường. Quá cỡ: 413 `PAYLOAD_TOO_LARGE` | `X/upload.ts:7,30–38`, `apps/api/src/common/error.filter.ts` |
| Kiểm đuôi `.xlsx`, byte đầu tệp, giới hạn giải nén | `X/upload.ts:319–345` |
| Tối đa 20.000 dòng dữ liệu | `X/excel-import.ts:5` |
| Không đọc được, sai định dạng, quá số dòng: đều 400 `VALIDATION_FAILED`, **không** có gì để phân biệt | `X/excel-import.ts:135–139,192–198` |
| 400 `DUPLICATE_COLUMN` có `details.column`, `MISSING_COLUMN` có `details.columns[]`. Giá trị là **key tiếng Anh**, không phải tiêu đề | `X/excel-import.ts:160–181` |
| Ô số ở cột mã: lỗi dòng `CELL_MUST_BE_TEXT`, HTTP vẫn 200 | `X/excel-import.ts:217–226` |
| Tối đa 2 lượt nhập cùng lúc, **tính cả chạy thử**: 429 `RATE_LIMITED` | `M3/equipment-import.service.ts:51,275–285` |
| Chạy thử trong giao dịch chỉ đọc. Nhập thật một giao dịch, chờ khóa 5 giây (429 `RATE_LIMITED`, `details.reason = 'LOCK_TIMEOUT'`), tối đa 120 giây | `M3/equipment-import.service.ts:309–336`, `apps/api/src/db/pg-utils.ts:33–37` |
| Bật tạo chi nhánh mà thiếu `customer.manage`, hoặc tệp có **tiêu đề** cột giá, BIOS mà thiếu `equipment.view_sensitive`: 403 `FORBIDDEN`, không có `details`, kể cả khi mọi ô của cột trống | `M3/equipment-import.service.ts:398–428` |
| **Đúng QĐ-c.** Nhập thiết bị: ô trống giữ giá trị cũ, cả giá và BIOS. Ô có giá trị ghi đè. Không kiểm phiên bản. Giá trị cũ lấy từ dòng máy đã khóa `FOR UPDATE` trong lượt nhập thật, nên phần người khác vừa sửa ở ô trống không mất | `M3/equipment-import.service.ts:467–471,1166–1212` |
| `updated` đếm cả máy có trong tệp mà không đổi gì. Máy đó không tăng `version`, không có nhật ký | `M3/equipment-import.service.ts:1203–1212`, `M3/equipment.service.ts:651–653` |
| Địa chỉ, loại chi nhánh trong tệp chỉ dùng khi **tạo** chi nhánh. Chi nhánh đã có thì hai ô này bị bỏ qua, không ghi đè | `M3/equipment-import.service.ts:742–803` |
| Nhập module xóa hết module cũ của máy rồi thêm theo tệp. Ô trống trong tệp thành trống (FR-M3-03, D53). Chủ dự án giữ quy tắc này | `M3/equipment-import.service.ts:1457–1493` |
| **Đúng QĐ-d ở phần máy chủ.** `mode` bắt buộc, thiếu là 400. `ALL_OR_NOTHING` có một lỗi thì không ghi dòng nào, ở cả ba loại | `X/upload.ts:50–64`, `M3/equipment-import.service.ts:1020–1021,1440–1442,1786–1787` |
| **Đúng QĐ-a.** Ô mức SLA trống: giữ mức đang gắn, kể cả đã ngừng. Ô ghi tên mức đã ngừng: cho qua khi trùng mức đang gắn, khác thì `SLA_LEVEL_INVALID` | `M3/equipment-import.service.ts:700–733`, ca 13N-1 đến 13N-3 (`apps/api/test/m3/import-equipment.e2e.test.ts:1346–1404`) |
| Dựng xong tệp xuất, máy chủ kiểm lại phiên, quyền, phạm vi trạm **trước khi trả tệp**, có giá hay không. Mất quyền: 403 `FORBIDDEN`. Có máy trong tệp ra ngoài phạm vi: 409 `EXPORT_SCOPE_CHANGED`, không có `details`. Chờ khóa quá lâu: 429 `LOCK_TIMEOUT`. Phạm vi đổi mà mọi máy vẫn thuộc phạm vi thì vẫn trả tệp | `M3/equipment-export.service.ts:123–132`, `M3/equipment.service.ts:1146–1200` |
| Tệp có giá: ghi một dòng nhật ký `PRICE_EXPORTED` trong cùng giao dịch đó, chỉ có số dòng và bộ lọc | như trên |
| `BRANCH_VALUE_MISMATCH` so với giá trị đầu tiên **trong tệp**, không so với bản ghi đã có | `M3/equipment-import.service.ts:1020–1083`, D52 |
| Máy ngoài phạm vi: `OUT_OF_SCOPE` khi nhập máy, `REF_NOT_FOUND` khi nhập module, liên hệ | `M3/equipment-import.service.ts:597–607` |
| `EQUIPMENT_HAS_ERRORS` chỉ có ở `VALID_ONLY`, `column` là `null`, gắn vào các dòng **không lỗi** của máy có dòng lỗi | `M3/equipment-import.service.ts:1407–1427` |
| Module, liên hệ luôn trả `updated: 0`, `branches_created: []`, `warnings: []` | `M3/equipment-import.service.ts` |
| Liên hệ khớp theo tên và SĐT, khớp nhiều người: `REF_AMBIGUOUS`. Tối đa 200 liên hệ một máy | cùng tệp |
| Xuất tối đa 50.000 dòng, quá: 400 `VALIDATION_FAILED`. Tối đa 2 lượt cùng lúc: 429 | `M3/equipment-export.service.ts:16–33,61–64` |
| Cột giá trong tệp xuất chỉ có khi phiên không phải `APP` và có `equipment.view_sensitive`. BIOS không bao giờ có trong tệp xuất. Tệp **mẫu** có cả giá và BIOS khi đủ quyền | `M3/equipment-export.service.ts:55–58,73,111–117` |
| COORD mặc định có `equipment.view`, không có `equipment.manage`. TEAM_LEAD chỉ có `team.view`, ENG không có quyền nào, nên cả hai không vào được EQ-01 và gọi thẳng lệnh xuất là 403 (đúng QĐ-f) | `apps/api/src/migrations/0004_seed_initial_roles.sql:10–24` |

Máy chủ đã có kiểm thử cho 413, 429, quá 20.000 dòng và giới hạn xuất: `apps/api/test/m3/{import-equipment,import-modules,import-contacts,export}.e2e.test.ts`. Task 14 không sửa máy chủ.

**Chỗ lệch giữa yêu cầu cũ của Task 14 và mã**

| Yêu cầu hoặc giả định cũ | Mã thật | Xử lý trong bản này |
|---|---|---|
| `translateImportIssue(t, item)` là đủ để báo lỗi dòng | `column` là key tiếng Anh, người dùng thấy "cột serial_no" | Vẫn dùng hàm đó, truyền `{ ...item, column: nhãn cột }`. Nhãn đúng bằng tiêu đề tiếng Việt trong tệp, **ở cả hai ngôn ngữ** |
| Câu `BRANCH_VALUE_MISMATCH` đã có | Vi và en đang ghi "khác với dữ liệu hiện có", **sai nghĩa** so với D52 | 14B sửa đúng câu này ở `errors.json`. Tệp nằm ngoài danh sách cũ của task, trưởng nhóm đã đồng ý |
| Lệnh xuất chỉ lỗi trước khi dựng tệp | Từ #183 còn lỗi 403, 409, 429 **sau khi** dựng xong (người dùng đã chờ lâu) | Cùng một chỗ hiện lỗi, câu ở mục 8. Không tự gửi lại |
| Vượt 50.000 dòng thì hướng dẫn lọc hẹp | Câu chung của `VALIDATION_FAILED` không nói điều đó | Câu riêng ở EQ-01 |
| 429 | Câu chung là "Bạn thao tác quá nhanh", sai nghĩa khi hệ thống đang bận nhập, xuất | Câu riêng, trừ `LOCK_TIMEOUT` dùng `translateApiError` |
| "Xác nhận nhập thật cùng tệp" | Người dùng hay sửa tệp trong Excel giữa hai lượt. Trình duyệt khi đó báo lỗi đọc, hoặc gửi nội dung khác bản đã thử | Chép nội dung tệp vào bộ nhớ lúc bấm Chạy thử, nhập thật gửi đúng bản chép đó |
| Ô trống giữ giá trị cũ | Đúng, kể cả ô mức SLA (13N) | Không cần mã riêng |
| Khóa của `PUT /equipment/:id/contacts` | **Đã chốt `base_contact_ids`**, có trên `dev` từ #167 (`packages/shared/src/schemas/equipment.ts`, `updateEquipmentContactsSchema`) | Không ảnh hưởng mã Task 14 |
| Một PR | Khoảng 30 tệp, gồm lớp HTTP dùng chung và màn mới | Hai PR, mục 4 |
| Tên tệp e2e `excel.spec.ts` cho mọi ca | Mỗi tệp chỉ thuộc một PR | Ca xuất ở `excel-export.spec.ts` (14A), ca nhập ở `excel.spec.ts` (14B) |

#### 4. Tách PR và tệp

Mỗi tệp thuộc đúng một PR.

**PR 14A – tải tệp và xuất từ EQ-01**

| Tệp | Việc |
|---|---|
| `client/http.ts`, `packages/api-client/test/http.test.ts` | Thêm FormData, Blob. Chỉ thêm ca, không sửa ca cũ |
| `client/endpoints/excel.ts` (mới), `client/index.ts`, `packages/api-client/test/excel.test.ts` (mới) | Năm hàm ở mục 5.2, gồm cả ba hàm nhập cho 14B |
| `apps/web/src/api/save-blob.ts`, `save-blob.test.ts` | Mới |
| `queries/blob-download.ts`, `queries/blob-download.test.tsx` | Mới |
| `pages/equipment/EquipmentListPage.tsx` | Nút xuất và chỗ hiện lỗi |
| `pages/equipment/EquipmentListPage.export.test.tsx` | Mới. Không sửa tệp kiểm thử của Task 12, 13 |
| `i18n/{vi,en}/equipment.json` | Thêm nhóm `export` |
| `apps/api/test/helpers/web-excel.ts` (mới), `apps/api/test/helpers/web-server.ts` | Dựng, đọc sổ Excel qua IPC |
| `e2e/real/fixture.ts` | `serialization`, hai fixture, kiểu `ExcelCell` |
| `e2e/real/{excel-export.spec,download.fixture}.ts` | Mới. `download.fixture.ts` để 14B và Task 15 dùng lại |

**PR 14B – màn EQ-03**

| Tệp | Việc |
|---|---|
| `queries/excel.ts`, `queries/excel.test.tsx` | Mới |
| `pages/excel/{import-state,import-errors,import-file}.ts` và ba tệp `.test.ts` cùng tên | Mới, logic thuần |
| `pages/excel/{ExcelImportPage,ImportOptionsForm,ImportConfirmModal,ImportResultPanel}.tsx` | Mới |
| `pages/excel/{ExcelImportPage,ExcelImportPage.sync,ImportResultPanel}.test.tsx` | Mới, mỗi tệp dưới khoảng 700 dòng |
| `routes/management/excel.tsx` | Mới, mảng một phần tử |
| `i18n/{vi,en}/excel.json` | Mới, mục 9 |
| `i18n/{vi,en}/errors.json` | **Chỉ** sửa câu `BRANCH_VALUE_MISMATCH` |
| `apps/web/test/helpers/excel.tsx` | Mới, trợ giúp Vitest |
| `e2e/real/{excel.spec,excel.fixture}.ts` | Mới |

Không sửa ở cả hai PR: máy chủ (trừ trợ giúp kiểm thử ở bảng 14A), shared, `queries/{equipment,customers,scoped-write,scoped-query}.ts`, `components/**`, `SessionProvider`, router, menu, `nav.json`, `common.json`, `routes/management/equipment*.tsx`, trợ giúp kiểm thử của task khác, `playwright` và `vitest` config, `package.json`. Buộc phải sửa thì dừng và hỏi.

#### 5. Giao diện mã đã chốt

Tên, tham số và kiểu trả về giữ đúng như dưới.

**5.1 Lớp HTTP (14A)**

```ts
// client/http.ts. Chỉ thêm một trường, các trường khác không đổi
export interface RequestOptions {
  query?: Record<string, QueryValue>;
  body?: unknown;                        // FormData thì gửi nguyên, còn lại JSON như cũ
  signal?: AbortSignal;
  idempotencyKey?: string;
  authProbe?: boolean;
  responseType?: 'json' | 'blob';        // mặc định 'json'
}
```

| Điểm | Quy tắc |
|---|---|
| Thân | `body instanceof FormData`: `init.body = body`, **không** đặt `Content-Type`. Còn lại giữ nguyên hai dòng cũ |
| Thành công | Thứ tự xét: 204 trả `undefined` như cũ, rồi `responseType === 'blob'` trả `await response.blob()`, còn lại `await response.json()` |
| Lỗi | Không đổi. Khối `!response.ok` đứng trước, nên lỗi khi tải tệp vẫn đọc JSON và ra `ApiRequestError`, kể cả khi `responseType` là `'blob'` |
| 401, 403, CSRF, hủy, thế hệ | Không đổi một dòng nào |

**5.2 Hàm client (14A)**

```ts
// client/endpoints/excel.ts. Xuất tất cả qua client/index.ts
export const XLSX_MIME_TYPE = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
export const IMPORT_KINDS = ['equipment', 'modules', 'contacts'] as const;
export type ImportKind = (typeof IMPORT_KINDS)[number];

export interface ImportFileInput {
  file: Blob;
  fileName: string;                      // tên thật, máy chủ kiểm đuôi .xlsx
  mode: ExcelImportMode;
  dryRun: boolean;
}
export interface ImportEquipmentInput extends ImportFileInput {
  createMissingBranches: boolean;
}

export function exportEquipment(http: Http, query: EquipmentExportQuery, signal?: AbortSignal): Promise<Blob>;
export function downloadImportTemplate(http: Http, kind: ImportKind, signal?: AbortSignal): Promise<Blob>;
export function importEquipment(http: Http, input: ImportEquipmentInput, signal?: AbortSignal): Promise<ImportResult>;
export function importModules(http: Http, input: ImportFileInput, signal?: AbortSignal): Promise<ImportResult>;
export function importContacts(http: Http, input: ImportFileInput, signal?: AbortSignal): Promise<ImportResult>;
```

| Hàm | Quy tắc |
|---|---|
| `exportEquipment` | `GET /equipment/export`, `query: { ...query }`, `responseType: 'blob'`. Không tự thêm hay bỏ khóa: người gọi đưa kết quả của `toEquipmentExportQuery` |
| `downloadImportTemplate` | `GET /equipment/import/template`, `query: { kind }`, `responseType: 'blob'` |
| Ba hàm nhập | `POST` tới `/equipment/import`, `/equipment/import-modules`, `/equipment/import-contacts`. Form có `mode`, `dry_run` (`'true'` hoặc `'false'`), rồi `file` gắn bằng `form.append('file', input.file, input.fileName)` |
| `importEquipment` | **Luôn** gửi `create_missing_branches` là `'true'` hoặc `'false'` |
| `importModules`, `importContacts` | **Không bao giờ** gửi khóa `create_missing_branches`, kể cả khi đối tượng truyền vào thừa khóa đó |

**5.3 Tải tệp về máy (14A)**

```ts
// apps/web/src/api/save-blob.ts
export const OBJECT_URL_TTL_MS = 1_000;
export function saveBlob(blob: Blob, fileName: string): void;

// apps/web/src/queries/blob-download.ts
export type BlobDownloadResult =
  | { status: 'saved' }
  | { status: 'error'; error: unknown }
  | { status: 'stale' }
  | { status: 'busy' };
export interface BlobDownloadParams {
  request: (signal: AbortSignal) => Promise<Blob>;
  fileName: string;
}
export interface BlobDownloadHandle {
  isDownloading: boolean;
  download: (params: BlobDownloadParams) => Promise<BlobDownloadResult>;
}
export function useBlobDownload(permission: Permission): BlobDownloadHandle;
```

| Hàm | Quy tắc |
|---|---|
| `saveBlob` | Tạo object URL, tạo thẻ `a` có `href`, `download`, gắn vào `document.body`, `click()`, gỡ thẻ. Hẹn `URL.revokeObjectURL` sau `OBJECT_URL_TTL_MS`. Thu hồi trong `finally`, nên `click()` ném lỗi vẫn thu hồi |
| `useBlobDownload` | Dùng `useSessionReady({ permission })` và `getScopeGeneration` của `useSession`. Không đi qua TanStack Query, không để Blob trong cache hay state |

Trình tự của `download`, đúng thứ tự này:

1. `controllerRef.current !== null` thì trả `busy`. `!isReadyNow()` thì trả `stale`. Cả hai không gửi yêu cầu.
2. Tạo `AbortController`, ghi vào `controllerRef`, chụp `scope = getScopeGeneration()`, đặt `isDownloading = true`.
3. `blob = await request(controller.signal)`.
4. Nếu `controller.signal.aborted`, `getScopeGeneration() !== scope` hoặc `!isReadyNow()`: trả `stale`, **không** lưu tệp. Áp cho cả nhánh thành công lẫn nhánh lỗi.
5. `saveBlob(blob, fileName)`, trả `saved`. Lỗi thì trả `error`.
6. `finally`: chỉ xóa `controllerRef` và đặt `isDownloading = false` khi `controllerRef.current === controller`.

Khi gỡ màn: `useEffect(() => () => { controllerRef.current?.abort(); controllerRef.current = null; }, [])`.

**5.4 Fixture Excel (14A)**

```ts
// apps/api/test/helpers/web-excel.ts
export type ExcelCell = string | number | boolean | Date | null;
export function makeWorkbookBuffer(rows: readonly (readonly ExcelCell[])[]): Promise<Buffer>;
export function readWorkbookRows(file: Uint8Array): Promise<ExcelCell[][]>;

// apps/api/test/helpers/web-server.ts, thêm vào IpcRequest và IpcResponse
type IpcExcelRequest =
  | { id: number; type: 'makeWorkbook'; rows: ExcelCell[][] }
  | { id: number; type: 'readWorkbook'; file: Uint8Array };
type IpcExcelResponse =
  | { id: number; type: 'workbook'; file: Uint8Array }
  | { id: number; type: 'rows'; rows: ExcelCell[][] };

// e2e/real/fixture.ts
export type ExcelCell = string | number | boolean | Date | null;
// thêm vào RealTestFixtures
makeWorkbook: (rows: ExcelCell[][]) => Promise<Buffer>;
readWorkbook: (file: Buffer) => Promise<ExcelCell[][]>;
// thêm vào RealApiController cùng chữ ký
```

| Điểm | Quy tắc |
|---|---|
| Kiểu ô khi ghi | Chuỗi `{ value, type: String, format: '@' }`, số `{ value, type: Number }`, boolean `{ value, type: Boolean }`, ngày `{ value, type: Date, format: 'yyyy-mm-dd' }`, `null` là `null` |
| Ghi, đọc | `writeXlsxFile(rows).toBuffer()`, `readSheet(Buffer.from(file), { trim: false })`, nhập từ `write-excel-file/node`, `read-excel-file/node` |
| IPC | `spawn(..., { serialization: 'advanced', ... })`. Đầu nhận bọc `Buffer.from(...)` ở **cả hai** chiều |
| Lỗi | Hai nhánh mới tự bắt lỗi và trả câu cố định `'makeWorkbook failed'`, `'readWorkbook failed'`. Không để `safeErrorMessage` đưa `message` của thư viện ra ngoài, vì có thể kèm nội dung ô |
| Hàng đợi | Dùng hàng đợi tuần tự sẵn có. Không cần `currentApp`, nên chạy được cả trước `reset` |
| Kiểu `ExcelCell` | Khai ở cả hai nơi. Web e2e không nhập mã từ `apps/api` |

**5.5 Hook nhập (14B)**

```ts
// queries/excel.ts
export const IMPORT_LOCK_ID = 'equipment-import' as const;
export const IMPORT_CANCEL_KEYS = [['equipment'], ['customers'], ['audit']] as const;
export const IMPORT_INVALIDATION_KEYS = [['equipment'], ['customers'], ['audit']] as const;

export interface ImportRequest {
  kind: ImportKind;
  file: Blob;                            // bản chép trong bộ nhớ, không phải File gốc trên đĩa
  fileName: string;
  mode: ExcelImportMode;
  createMissingBranches: boolean;        // chỉ có nghĩa khi kind là 'equipment'
}
export type DryRunResult =
  | { status: 'succeeded'; data: ImportResult }
  | { status: 'error'; error: unknown }
  | { status: 'stale' };
export interface EquipmentImportHandle {
  scopeGenAtRender: number;
  syncState: ScopedSyncState;
  dryRun: (params: { request: ImportRequest; expectedScope: number; signal: AbortSignal }) => Promise<DryRunResult>;
  commit: (params: { request: ImportRequest; expectedScope: number }) => Promise<ScopedWriteResult<ImportResult>>;
  acknowledge: (expectedScope: number) => void;
}
export function isUnknownImportOutcome(error: unknown): boolean;
export function useEquipmentImport(): EquipmentImportHandle;      // quyền equipment.manage
```

| Hàm | Quy tắc |
|---|---|
| `isUnknownImportOutcome` | `false` khi là `ApiRequestError` có `status` từ 400 tới 499. Mọi thứ khác là `true`: mất mạng, 5xx, thân 200 đọc không được |
| `dryRun` | Gọi thẳng hàm client với `dryRun: true` và `signal`. **Không** qua `runScopedWrite`, không hủy hay làm mới khóa nào, vì không ghi. Trước khi gửi và sau khi nhận (cả lỗi) đều kiểm `!signal.aborted && isReadyNow() && getScopeGeneration() === expectedScope`, sai thì `stale` |
| `commit` | `runScopedWrite` với `lockId: IMPORT_LOCK_ID`, `ready: isReadyNow()`, `refreshSession: 'never'`, hai danh sách khóa trên, `dryRun: false`. **Không** truyền `signal`: hủy ở trình duyệt không làm máy chủ dừng ghi |
| `commit` khi không rõ kết quả | Lõi đưa khóa về `idle` với **mọi** lỗi do `request` ném ra (`scoped-write.ts`, `catch` của `runScopedWrite`), nên ném thẳng thì người đã rời màn mất cảnh báo. Vì vậy **trong** `request` truyền cho lõi: bắt lỗi, `isUnknownImportOutcome(error)` thì **trả** `{ ok: false as const, error }`, lỗi khác thì ném lại. Thành công trả `{ ok: true as const, data }`. Nhờ đó lõi tự hủy, chuyển khóa sang `awaiting_reload` và làm mới ba nhóm khóa đúng một lần, kể cả khi màn đã gỡ |
| `commit` trả kết quả | Ngay sau `await runScopedWrite(...)`, **trước khi** đổi kết quả: `deps.getScopeGeneration() !== expectedScope` thì trả `{ status: 'stale' }`, bỏ cả `data` lẫn `error` (`khung-crud.md` mục 3.8, mẫu `queries/equipment-detail.ts:164`). Chỉ so thế hệ, không kiểm `isSessionReady()` ở bước này. Cùng thế hệ thì: lõi trả `succeeded` với `ok: false`: hook trả `{ status: 'error', error }`. Với `ok: true`: trả `succeeded` kèm `data` và `writeCompletedAt`. Các trạng thái khác giữ nguyên. Hook không tự làm mới khóa: lõi đã làm |
| `acknowledge` | `acknowledgeScopedReload(userId, expectedScope, IMPORT_LOCK_ID)` |

`syncState` đọc bằng `useScopedWriteState(userId, scopeGenAtRender, IMPORT_LOCK_ID)`.

**5.6 Logic thuần của màn (14B)** Không React.

```ts
// pages/excel/import-file.ts
export const IMPORT_MAX_FILE_BYTES = 10 * 1024 * 1024;
export type ImportFileProblem = 'extension' | 'size' | 'empty';
export function checkImportFile(file: File): ImportFileProblem | null;
export function snapshotImportFile(file: File): Promise<File>;

// pages/excel/import-state.ts
export type ImportPhase = 'idle' | 'checking' | 'checked' | 'importing' | 'imported';
export type ImportFailure =
  | { step: 'read' }
  | { step: 'busy' }
  | { step: 'check'; error: unknown }
  | { step: 'commit'; error: unknown; unknownOutcome: boolean };
export interface ImportState {
  kind: ImportKind;
  mode: ExcelImportMode;
  createMissingBranches: boolean;
  file: File | null;
  fileProblem: ImportFileProblem | null;
  phase: ImportPhase;
  request: ImportRequest | null;         // chỉ khác null ở 'checked' và 'importing'
  result: ImportResult | null;           // chỉ khác null ở 'checked', 'importing', 'imported'
  failure: ImportFailure | null;
}
export type ImportAction =
  | { type: 'kindChanged'; kind: ImportKind }
  | { type: 'modeChanged'; mode: ExcelImportMode }
  | { type: 'createBranchesChanged'; value: boolean }
  | { type: 'fileChanged'; file: File | null }
  | { type: 'checkStarted' }
  | { type: 'checkSucceeded'; request: ImportRequest; result: ImportResult }
  | { type: 'checkFailed'; failure: Extract<ImportFailure, { step: 'read' | 'check' }> }
  | { type: 'checkDropped' }
  | { type: 'importStarted' }
  | { type: 'importSucceeded'; result: ImportResult }
  | { type: 'importFailed'; error: unknown; unknownOutcome: boolean }
  | { type: 'importDropped'; busy: boolean };
export const INITIAL_IMPORT_STATE: ImportState;   // equipment, ALL_OR_NOTHING, false, null, null, idle, null, null, null
export function importReducer(state: ImportState, action: ImportAction): ImportState;

export type CommitBlock = 'noRows' | 'noValidRows' | 'hasErrors';
export function commitBlockOf(state: ImportState): CommitBlock | null;
export function canCheck(state: ImportState): boolean;
export type ImportOutcome = 'nothing' | 'partial' | 'complete';
export function outcomeOf(result: ImportResult): ImportOutcome;

// pages/excel/import-errors.ts
export function importColumnLabel(t: TFunction, kind: ImportKind, column: string): string;
export function describeImportError(t: TFunction, error: unknown, context: { kind: ImportKind; step: 'check' | 'commit' }): string;
export function describeTemplateError(t: TFunction, error: unknown): string;
```

| Hàm | Quy tắc |
|---|---|
| `checkImportFile` | Tên không kết thúc bằng `.xlsx` (không phân biệt hoa thường): `extension`. `size === 0`: `empty`. `size > IMPORT_MAX_FILE_BYTES`: `size`. Đúng 10 MB thì cho qua. Đây chỉ là báo sớm, máy chủ mới quyết định |
| `snapshotImportFile` | `new File([await file.arrayBuffer()], file.name, { type: XLSX_MIME_TYPE })`. Lỗi đọc thì để ném ra |
| `importReducer`, bốn lệnh `…Changed` | Ở `checking`, `importing`: trả nguyên `state`. Còn lại: đổi trường, về `idle`, `request`, `result`, `failure` thành `null`. `kindChanged` còn bỏ `file`, `fileProblem` và tắt `createMissingBranches`. Chọn lại đúng loại đang chọn thì không đổi gì |
| `fileChanged` | Tính `fileProblem` bằng `checkImportFile`. Chọn lại **cùng tên tệp** vẫn là tệp mới, vẫn về `idle` |
| `checkStarted` | Chỉ khi `canCheck`. Xóa `request`, `result`, `failure` |
| `checkFailed`, `checkDropped` | Về `idle`. `checkDropped` không có thông báo |
| `importStarted` | Chỉ khi `phase === 'checked'` và `commitBlockOf` là `null` |
| `importSucceeded` | `imported`, thay `result`, `request` thành `null` |
| `importFailed` | `ApiRequestError` 429: về `checked`, **giữ** `request` và `result` để bấm lại. Còn lại: về `idle`, xóa cả hai. Luôn đặt `failure` |
| `importDropped` | Chưa gửi được gì: về `checked`, giữ nguyên. `busy` thì `failure = { step: 'busy' }` |
| `canCheck` | Có `file`, `fileProblem` là `null`, `phase` không phải `checking`, `importing` |
| `commitBlockOf` | Không ở `checked` thì trả `null` (nút không hiện). `total_rows === 0`: `noRows`. `mode` là `ALL_OR_NOTHING` và `errors.length > 0`: `hasErrors`. `valid_rows === 0`: `noValidRows`. Còn lại `null` |
| `outcomeOf` | `imported_rows === 0`: `nothing`. `errors.length > 0`: `partial`. Còn lại `complete`. **Không** dùng `valid_rows` |
| `importColumnLabel` | `t('excel:columns.<kind>.<column>', { defaultValue: column })`. Key lạ giữ nguyên |
| `describeImportError` | Theo bảng ở mục 8, xét từ trên xuống |

**5.7 Component (14B)**

```ts
export function ExcelImportPage(): ReactElement;

export interface ImportOptionsFormProps {
  state: ImportState;
  locked: boolean;                                    // đang chạy, hoặc lượt trước còn chạy
  canCreateBranches: boolean;                         // can('customer.manage')
  canViewSensitive: boolean;                          // can('equipment.view_sensitive')
  isDownloadingTemplate: boolean;
  templateError: unknown;                              // lỗi gốc, null là không có lỗi
  onKindChange: (kind: ImportKind) => void;
  onModeChange: (mode: ExcelImportMode) => void;
  onCreateBranchesChange: (value: boolean) => void;
  onFileChange: (file: File | null) => void;
  onDownloadTemplate: () => void;
  onCheck: () => void;
}
export function ImportOptionsForm(props: ImportOptionsFormProps): ReactElement;

export interface ImportConfirmModalProps {
  opened: boolean;
  request: ImportRequest;
  result: ImportResult;                               // kết quả chạy thử
  isSubmitting: boolean;
  onClose: () => void;
  onConfirm: () => void;
}
export function ImportConfirmModal(props: ImportConfirmModalProps): ReactElement;

export const ISSUES_PAGE_SIZE = 50;
export interface ImportResultPanelProps {
  kind: ImportKind;
  result: ImportResult;
  stage: 'check' | 'commit';
}
export function ImportResultPanel(props: ImportResultPanelProps): ReactElement;
```

**Trình tự của `ExcelImportPage`**

- `runningRef` khóa cả hai lệnh ngay trong lượt bấm, vì `phase` chỉ đổi ở lần dựng sau. `mountedRef` đặt `true` **trong** `useEffect` và `false` khi gỡ, để đúng cả với StrictMode.
- `handleCheck`: kiểm `runningRef`, `locked`, `canCheck` → `checkStarted` → `snapshotImportFile` (lỗi thì `checkFailed` với `{ step: 'read' }`) → dựng `ImportRequest` từ state lúc bấm → `dryRun` với `AbortController` của lượt → `checkSucceeded`, `checkFailed` hoặc `checkDropped`. Rời màn thì `abort()`.
- `handleConfirm`: kiểm `runningRef` → `importStarted` → `commit({ request: state.request, expectedScope })`. Dùng **nguyên** `state.request`, không dựng lại từ các ô.
- `commit` xong mà `mountedRef` còn `true`: `succeeded`, hoặc `error` có `isUnknownImportOutcome(error)`, thì gọi `acknowledge(expectedScope)` trước, rồi mới `importSucceeded` hoặc `importFailed`. **Không** gọi `acknowledge` khi `busy`, vì khóa lúc đó là của lượt khác.
- Đã gỡ màn thì **không** gọi `acknowledge`, không `dispatch`, để lần mở sau còn báo.
- Mọi nhánh kết thúc của `commit` khi màn còn (`succeeded`, `error` kể cả 429, `stale`, `busy`) đều gọi `setConfirmSeq(null)` cùng lúc với `dispatch`. Thiếu thì hộp không đóng, tiêu điểm không được trả, và hộp tự mở lại ở lần chạy thử sau.
- `locked` là `phase === 'checking' || phase === 'importing' || syncState.phase !== 'idle'`. Nó khóa **mọi** ô của `ImportOptionsForm`, kể cả ô tệp, và nút Chạy thử (`disabled={locked || !canCheck(state)}`). `handleCheck` cũng kiểm chính biến `locked` này. `handleConfirm` không gửi gì khi `syncState.phase !== 'idle'`.
- Lỗi tải mẫu giữ lỗi gốc kiểu `unknown`, dịch lúc dựng để đổi ngôn ngữ thì câu đổi theo. Xóa khi đổi loại hoặc khi tải lại.
- `stale` thì `importDropped({ busy: false })`, `busy` thì `importDropped({ busy: true })`. `session_refresh_failed` không thể xảy ra vì `refreshSession` là `'never'`, gộp vào `stale`.
- `expectedScope` là `scopeGenAtRender` chụp lúc bấm.
- Khi `phase === 'importing'`: gắn `beforeunload` có `preventDefault()`, gỡ khi xong.

#### 6. Giao diện đã chốt

**Route (14B)** Một phần tử: `path: '/thiet-bi/nhap'`, `component: ExcelImportPage`, `titleKey: 'nav:equipmentImport'`, `access: { permission: 'equipment.manage' }`, `nav: { order: 30, labelKey: 'nav:equipmentImport', icon: IconFileSpreadsheet }`. Đứng cạnh `/thiet-bi/:id` của Task 13 được, vì route tĩnh xét trước (`routes/route-access.ts:112–129`).

**Nút xuất ở EQ-01 (14A)** Đặt trong `Group` nút cạnh tiêu đề, giữa `ListPreferences` và nút tạo máy, `className="vpm-touch-control"`. Nhãn "Xuất Excel", đang tải thì `loading`. Bấm gọi `download({ request: (signal) => exportEquipment(http, toEquipmentExportQuery(appliedQuery), signal), fileName: 'vpm-equipment-export.xlsx' })`.

- Khóa khi `!filtersInitialized` hoặc đang tải. **Không** khóa khi danh sách rỗng, đang tải lại hay đang lỗi: xuất là yêu cầu riêng.
- Chữ gõ dở ở ba ô mã không được đưa vào tệp, vì chưa nằm trong `appliedQuery`.
- Lỗi hiện ngay dưới tiêu đề: `<Box data-testid="equipment-export-error"><AdminAlert variant="danger">…</AdminAlert></Box>`. `AdminAlert` không nhận `data-testid`, nên bọc `Box` như `pages/users/SourceError.tsx`, không sửa `AdminAlert`. State giữ lỗi gốc kiểu `unknown`, dịch lúc dựng. Mất khi xuất lại hoặc khi đổi lọc (xóa trong `applyFilters`, `clearFilters`). Đổi trang thì giữ, vì tệp không theo trang.
- Đổi lọc trong lúc đang tải thì tệp vẫn theo lọc **lúc bấm**, không hủy.
- Lỗi 409 `EXPORT_SCOPE_CHANGED`, 403 không tự tải lại danh sách, không tự xuất lại. 403 thì phiên đọc lại `/me` như mục 2.
- Xuất xong không làm mới khóa nào, kể cả tệp có giá: màn nhật ký tự đọc lại khi mở vì `staleTime` là 0.
- Không có chữ nào về giá ở EQ-01, với mọi quyền (QĐ1). Tệp có cột giá hay không do máy chủ quyết định theo quyền.

**Màn EQ-03, từ trên xuống**

| Khối | Nội dung |
|---|---|
| Tiêu đề | "Nhập thiết bị" (trùng `nav:equipmentImport`) và một câu mô tả |
| Báo lượt trước | Chỉ hiện khi có, mục 7 |
| Bước 1 | `SegmentedControl` ba loại. Danh sách gợi ý theo loại. Nút "Tải tệp mẫu", lỗi ngay dưới nút |
| Bước 2 | `FileInput` nhận `.xlsx`. `Radio.Group` chế độ. Riêng loại thiết bị có `Checkbox` tạo chi nhánh. Nút "Chạy thử" |
| Lỗi của lượt chạy | `<Box data-testid="import-failure"><AdminAlert variant="danger">…</AdminAlert></Box>`, cùng lý do như nút xuất |
| Kết quả | `ImportResultPanel`, `data-testid="import-result"`, thuộc tính `data-stage` là `check` hoặc `commit` |
| Nút nhập thật | Chỉ hiện ở `checked`. Bị khóa thì có câu lý do theo `commitBlockOf` |
| Sau khi nhập | Nút "Xem danh sách thiết bị" khi `can('equipment.view')`, câu nhắc muốn nhập tiếp thì chạy thử lại |

Ở khổ dưới 48em, `SegmentedControl` xếp dọc.

| Ô | Hiện và quy tắc |
|---|---|
| Loại tệp | Mặc định thiết bị |
| Tệp | `clearable`. Lỗi `fileProblem` hiện tại ô. Sau mỗi lần chọn gọi `resetRef.current?.()`, để chọn lại đúng tên tệp đó vẫn phát sự kiện |
| Chế độ | Mặc định `ALL_OR_NOTHING` (QĐ-d), người dùng đổi được. Mỗi lần mở màn lại về mặc định, không lưu lựa chọn cũ. Đổi loại tệp thì giữ chế độ đang chọn. Mỗi lựa chọn có một câu giải thích |
| Tạo chi nhánh | Chỉ có ở loại thiết bị, mặc định tắt. Thiếu `customer.manage`: khóa, mô tả `missingPermissionText(t, 'customer.manage')` |
| Chú thích cột nhạy cảm | Loại thiết bị và thiếu `equipment.view_sensitive`: câu `sensitiveHint`, nói rõ có **tiêu đề** cột là bị từ chối, kể cả khi cột trống |

**Kết quả** Tám trường của `ImportResult` đều có chỗ:

| Trường | Hiện |
|---|---|
| `total_rows`, `valid_rows` | Luôn hiện |
| `imported_rows`, `created`, `updated` | Lấy **nguyên** số của API. Chạy thử thì cả ba là 0 và khối có câu "Chưa ghi gì vào hệ thống". Nhãn `created` đổi theo loại. `updated` chỉ hiện với thiết bị, vì hai loại kia luôn là 0 |
| `branches_created` | Danh sách khách hàng, chi nhánh. Tiêu đề là "sẽ tạo" ở chạy thử, "đã tạo" ở nhập thật. Rỗng thì không hiện khối |
| `errors`, `warnings` | Hai khối riêng, có số lượng. Mỗi mục một dòng `translateImportIssue(t, { ...item, column: nhãn })`. Phân trang phía web 50 mục một trang, mỗi khối một trang riêng. `<Pagination>` theo mẫu `EquipmentListPage.tsx:354–366`: `classNames={{ control: 'vpm-touch-control' }}`, `getControlProps`, `getItemProps` dùng khóa `equipment:list.pagination.*`, `aria-label` của khối là `excel:result.errorsPages` hoặc `warningsPages` |

- Tiêu đề kết quả nhập thật theo `outcomeOf`: `complete` xanh, `partial` vàng, `nothing` vàng. Không bao giờ hiện xanh khi `imported_rows` là 0.
- Khối lỗi nằm **ngoài** `AdminAlert`. Không hiện `message` của máy chủ.
- `result` đổi thì hai số trang về 1: đặt `key` theo lượt chạy.

**Hộp xác nhận** `FormModalShell`, mở suốt lúc ghi, `isSubmitting` khóa nút đóng. Nội dung: tên tệp, loại, chế độ, tùy chọn chi nhánh, số dòng sẽ nhập (`valid_rows`), số dòng bị bỏ qua (`total_rows - valid_rows`), số chi nhánh sẽ tạo.

| Loại | Phần riêng |
|---|---|
| Thiết bị | Cảnh báo (QĐ-c): ô có giá trị sẽ ghi đè thông tin hiện có, kể cả phần người khác vừa sửa. Ô trống không ghi đè |
| Module | Cảnh báo thay **toàn bộ** cấu hình module của từng máy có trong tệp, kể cả phần người khác vừa nhập (QĐ-c), ô trống trong tệp sẽ thành trống, và `Checkbox` bắt buộc "Tôi đã gom đủ mọi module của từng máy". Chưa tích thì khóa nút gửi. Mở lại hộp thì bỏ tích |
| Liên hệ | Câu: liên hệ đang gắn với máy được giữ, chỉ thêm liên kết mới |

Cảnh báo module cũng hiện ở bước 1 ngay khi chọn loại module, trước khi chọn tệp.

Lượt nhập thật kết thúc bằng bất kỳ cách nào thì hộp đóng, kết quả hoặc lỗi hiện trên trang. Hộp là state riêng của trang, không nằm trong `ImportState`: `const [confirmSeq, setConfirmSeq] = useState<number | null>(null)`, mỗi lần mở là một số mới lấy từ `useRef` tăng dần. Chỉ dựng `ImportConfirmModal` khi `confirmSeq !== null && state.request !== null && state.result !== null`, `key={confirmSeq}`, `opened`. Đóng hộp thì tiêu điểm về nút "Nhập thật", nút không còn hoặc đang khóa thì về tiêu đề màn: `useReturnFocus(confirmSeq, headingRef)`, tiêu đề có `tabIndex={-1}`.

#### 7. Pha và thao tác

**Tải tệp** (nút xuất ở EQ-01 và nút tải mẫu ở EQ-03 dùng chung hook)

| Pha | Bấm tải | Đổi lọc hoặc đổi loại | Rời màn |
|---|---|---|---|
| Chưa khởi tạo lọc (chỉ EQ-01) | Khóa | Cho phép | – |
| Rảnh | 1 GET | Cho phép | – |
| Đang tải | Khóa. Bấm bằng mã cũng 0 GET thêm (`busy`) | Cho phép. Tệp vẫn theo lọc, loại lúc bấm | GET bị hủy, không lưu tệp, không báo lỗi |
| Lỗi | 1 GET mới, lỗi cũ mất | Lỗi cũ mất | – |
| Phiên đang xác thực lại | 0 GET (`stale`) | – | Cây màn bị gỡ |

**Màn EQ-03**

| Pha | Đổi loại, tệp, chế độ, tùy chọn | Chạy thử | Nhập thật | Rời màn |
|---|---|---|---|---|
| `idle`, chưa có tệp hoặc tệp sai | Cho phép | Khóa | Không có nút | Không giữ gì |
| `idle`, có tệp hợp lệ | Cho phép | 1 POST `dry_run=true` | Không có nút | Không giữ gì |
| `checking` | Khóa mọi ô | Khóa, bấm lần hai 0 POST | Không có nút | Hủy POST, không báo |
| `checked`, không bị chặn | Về `idle`, xóa kết quả | Chạy lại, xóa kết quả cũ | Mở hộp xác nhận | Kết quả mất |
| `checked`, bị `commitBlockOf` chặn | Như trên | Như trên | Khóa, có câu lý do | Kết quả mất |
| `importing` | Khóa mọi ô, hộp đang mở và khóa đóng | Khóa | Khóa, bấm lần hai 0 POST | Trình duyệt hỏi lại khi đóng tab, tải lại. Đi trong ứng dụng thì **không** chặn, lệnh vẫn chạy ở máy chủ |
| `imported` | Về `idle` | Cho phép, cùng tệp | Không có nút, phải chạy thử lại | Kết quả mất |
| Lỗi (`failure` khác `null`) | Lỗi mất | Cho phép | Chỉ còn khi lỗi là 429 hoặc `busy` | Lỗi mất |

**Khóa ghi khi mở lại màn** (theo `syncState`, chỉ xét khi `phase` khác `importing`)

| `syncState.phase` | Hiện | Chạy thử, nhập thật |
|---|---|---|
| `idle` | Không có gì | Theo bảng trên |
| `writing` | `previousRunning`: lượt nhập trước vẫn đang chạy | Khóa cả hai |
| `awaiting_reload` | `previousDone`: lượt trước đã kết thúc khi bạn rời trang (ghi xong, **hoặc** không rõ kết quả), kiểm danh sách và nhật ký. Nút "Đã hiểu" gọi `acknowledge` | Khóa tới khi bấm "Đã hiểu" |
| `refreshing_session`, `session_refresh_failed` | Không thể xảy ra (`refreshSession: 'never'`) | – |

**Phản hồi muộn, hai người cùng làm, đổi người, rời màn, mất quyền**

| ID | Tình huống | Hành động bắt buộc |
|---|---|---|
| 14-S1 | Bấm Chạy thử hai lần liền, kể cả trong lúc đang đọc tệp | 1 POST |
| 14-S2 | Bấm xác nhận hai lần liền | 1 POST `dry_run=false` |
| 14-S3 | Rời màn khi chạy thử đang chờ | `signal.aborted` là `true`, không báo lỗi, 0 lần làm mới khóa |
| 14-S4 | Rời màn khi nhập thật đang chờ, phản hồi về sau | Ba nhóm khóa được làm mới. Mở lại màn thấy `previousDone`, hai lệnh bị khóa tới khi "Đã hiểu" |
| 14-S5 | Rời màn khi nhập thật đang chờ, mở lại **trước** khi có phản hồi | Thấy `previousRunning`, mọi ô và nút Chạy thử bị khóa, 0 POST khi bấm. Phản hồi về thì đổi sang `previousDone` |
| 14-S6 | Đổi người hoặc phạm vi khi chạy thử hay nhập thật đang chờ | Cây dựng lại từ đầu, tệp và kết quả mất, phản hồi cũ không hiện, không làm mới khóa của người mới |
| 14-S7 | Tệp trên đĩa bị sửa hoặc xóa sau khi chạy thử | Nhập thật vẫn gửi đúng nội dung đã chạy thử |
| 14-S8 | Tệp bị sửa, xóa **trước** khi bấm Chạy thử nên trình duyệt không đọc được | 0 POST, câu `errors.read`, bảo chọn lại tệp |
| 14-S9 | Đã có kết quả chạy thử, nhập thật trả 403 (quyền vừa bị rút) | Kết quả và `request` bị xóa, hiện câu 403. Phiên đọc lại `/me`. Quyền đổi thì màn được gỡ, quyền không đổi thì màn còn nguyên các ô |
| 14-S10 | Nhập thật mất mạng, 5xx, hoặc thân trả lời hỏng | Không nói là đã hay chưa ghi. Câu `errors.unknownOutcome`, làm mới ba nhóm khóa, xóa kết quả, phải chạy thử lại |
| 14-S11 | Người khác sửa máy sau khi tệp được soạn, kể cả giữa chạy thử và nhập thật | Tệp thắng ở các ô có giá trị, ô trống giữ bản người kia vừa sửa (QĐ-c). Hộp xác nhận đã nói trước. Kết quả hiện theo phản hồi nhập thật, không theo chạy thử. Chiều ngược lại đã được chặn (QĐ2): hộp sửa máy đang mở nhận 409 vì `version` tăng, hộp liên hệ nhận 409 vì tập liên hệ khác `base_contact_ids` |
| 14-S12 | Hai người cùng nhập, máy chủ hết chỗ hoặc chờ khóa quá lâu | 429: chưa ghi gì. Giữ kết quả chạy thử, bấm nhập lại được ngay |
| 14-S13 | Dữ liệu nền đổi giữa hai lượt (ví dụ khách hàng bị đổi tên, mức SLA ghi trong tệp vừa bị ngừng) nên nhập thật trả 200 với `imported_rows: 0` | Tiêu đề vàng "Không có dòng nào được ghi", có danh sách lỗi |
| 14-S14 | Xuất đang tải thì đổi lọc | Tệp theo lọc lúc bấm |
| 14-S15 | Xuất hoặc tải mẫu đang chờ thì rời màn, đổi phạm vi | Không lưu tệp, không báo lỗi |
| 14-S16 | Đang có danh sách ở EQ-01, xuất trả 403, hoặc 409 vì phạm vi trạm vừa đổi trong lúc dựng tệp | Lỗi hiện ở khối xuất, không lưu tệp. Danh sách, lọc, trang giữ nguyên |
| 14-S18 | Rời màn khi nhập thật đang chờ, sau đó mất mạng, 5xx hoặc thân trả lời hỏng | Ba nhóm khóa được làm mới. Mở lại màn thấy `previousDone`, khóa tới khi "Đã hiểu". Không được về rảnh trong im lặng |

404 không xảy ra với các API này: máy ngoài phạm vi nằm trong lỗi dòng, không phải lỗi HTTP. Nếu vẫn gặp, xử lý như dòng "Mã khác" ở mục 8.

**Giới hạn đã biết** Lượt nhập trước **lỗi 4xx** khi người dùng đã rời màn thì khóa về `idle` và không có thông báo. Lúc đó chắc chắn chưa ghi gì, nên không mất dữ liệu. Lỗi không rõ kết quả thì có báo (14-S18).

#### 8. Chỗ hiện của từng lỗi

**Lệnh chạy thử và nhập thật** `describeImportError` xét từ trên xuống. Chỗ hiện là `import-failure`.

| Điều kiện | Câu | Đã ghi chưa |
|---|---|---|
| Nhập thật và `isUnknownImportOutcome` | `excel:errors.unknownOutcome` | Không rõ |
| Chạy thử và mất mạng, 5xx, thân hỏng | `translateApiError` | Chưa |
| `status === 413` (kể cả thân không phải JSON) | `excel:errors.tooLarge` | Chưa |
| 429 có `details.reason === 'LOCK_TIMEOUT'` | `translateApiError` | Chưa |
| 429 khác | `excel:errors.busy` | Chưa |
| 403 `FORBIDDEN`, loại thiết bị | `excel:errors.forbiddenEquipment` | Chưa |
| 400 `MISSING_COLUMN` | `excel:errors.missingColumns`, tên cột từ `details.columns` qua `importColumnLabel`. Không đọc được `details` thì dùng `translateApiError` | Chưa |
| 400 `DUPLICATE_COLUMN` | `excel:errors.duplicateColumn`, tên cột từ `details.column`. Như trên khi thiếu | Chưa |
| 400 `VALIDATION_FAILED` | `excel:errors.unreadable`: gộp ba nguyên nhân, vì máy chủ không phân biệt | Chưa |
| Mã khác | `translateApiError` | Chưa |
| 401 | `SessionProvider` xử lý, màn bị gỡ | – |

`FORBIDDEN` khi nhập module, liên hệ rơi vào dòng "Mã khác". `PASSWORD_CHANGE_REQUIRED` do `SessionProvider` xử lý.

**Lỗi khác**

| Nguồn | Mã | Chỗ hiện |
|---|---|---|
| Ô tệp | `extension`, `empty`, `size` | Tại ô `FileInput` qua `error` |
| Đọc tệp trước chạy thử | lỗi đọc | `import-failure`, `excel:errors.read` |
| Khóa ghi đang bận | `busy` | `import-failure`, `excel:errors.previousBusy` |
| Tải mẫu | 429 không phải `LOCK_TIMEOUT` | Dưới nút tải mẫu, `excel:errors.busy` |
| | mã khác | Dưới nút tải mẫu, `translateApiError` |
| Xuất ở EQ-01 | 400 `VALIDATION_FAILED` | `equipment-export-error`, `equipment:export.tooMany` |
| | 429 không phải `LOCK_TIMEOUT` | `equipment:export.busy` |
| | 409 `EXPORT_SCOPE_CHANGED`, 429 `LOCK_TIMEOUT`, 403, mã khác | `translateApiError`. Câu của 409 đã có trong `errors.json` (#183) |
| Lỗi dòng, cảnh báo dòng | mọi mã trong `EXCEL_IMPORT_ERROR_CODES`, `VALIDATION_FAILED`, `BRANCH_VALUE_MISMATCH` | Danh sách trong `import-result`. `column` là `null` thì câu không có tên cột |
| Mức SLA của dòng | `SLA_LEVEL_INVALID` | Như dòng trên, cột "Mức SLA". Chỉ có khi ô ghi tên mức đã ngừng **khác** mức máy đang gắn. Ô trống không bao giờ ra lỗi này |

#### 9. Bản dịch

**`equipment.json`, thêm nhóm `export` (14A)**

| Khóa | Vi | En |
|---|---|---|
| `export.button` | Xuất Excel | Export to Excel |
| `export.tooMany` | Danh sách quá 50.000 máy nên không xuất được. Lọc hẹp hơn rồi xuất lại. | The list has more than 50,000 machines and cannot be exported. Narrow the filters and try again. |
| `export.busy` | Hệ thống đang xuất tệp cho người khác. Thử lại sau giây lát. | The system is exporting files for other users. Try again shortly. |

**`errors.json` (14B)**

| Khóa | Vi | En |
|---|---|---|
| `BRANCH_VALUE_MISMATCH` | Giá trị khác với dòng trước của cùng chi nhánh trong tệp. Hệ thống dùng giá trị đầu tiên. | The value differs from an earlier row for the same branch in this file. The first value is used. |

**`excel.json` (14B)**

```json
{
  "title": "Nhập thiết bị",
  "subtitle": "Nhập thiết bị, module và liên hệ từ tệp Excel. Luôn chạy thử trước khi nhập thật.",
  "kind": {
    "label": "Loại dữ liệu", "equipment": "Thiết bị", "modules": "Module", "contacts": "Liên hệ",
    "hint": {
      "equipment": "Ô trống giữ nguyên giá trị đang có. Ô có giá trị sẽ ghi đè.",
      "modules": "Nhập module thay toàn bộ cấu hình module của từng máy có trong tệp. Hãy gom đủ mọi module của mỗi máy vào cùng một tệp.",
      "contacts": "Liên hệ đang gắn với máy được giữ nguyên. Chỉ thêm liên kết mới."
    },
    "textHint": "Các cột mã phải để định dạng Text trong Excel để giữ số 0 ở đầu."
  },
  "template": { "download": "Tải tệp mẫu" },
  "file": {
    "label": "Tệp Excel", "placeholder": "Chọn tệp .xlsx", "clear": "Bỏ chọn tệp",
    "description": "Tối đa 10 MB và 20.000 dòng.",
    "problem": { "extension": "Chỉ nhận tệp .xlsx.", "size": "Tệp lớn hơn 10 MB.", "empty": "Tệp trống." },
    "sensitiveHint": "Bạn không có quyền nhập giá và mật khẩu BIOS. Tệp có tiêu đề các cột đó sẽ bị từ chối, kể cả khi cột để trống."
  },
  "mode": {
    "label": "Khi có dòng lỗi",
    "ALL_OR_NOTHING": "Dừng, không nhập dòng nào", "ALL_OR_NOTHING_hint": "Phải sửa hết lỗi rồi mới nhập được.",
    "VALID_ONLY": "Bỏ dòng lỗi, nhập phần còn lại", "VALID_ONLY_hint": "Với module, một dòng lỗi sẽ bỏ qua cả máy đó."
  },
  "branches": { "label": "Tạo chi nhánh chưa có", "description": "Tắt thì dòng có chi nhánh chưa có trong hệ thống sẽ báo lỗi." },
  "actions": {
    "check": "Chạy thử", "commit": "Nhập thật", "viewList": "Xem danh sách thiết bị",
    "again": "Muốn nhập tiếp, hãy chạy thử lại."
  },
  "blocked": {
    "noRows": "Tệp không có dòng dữ liệu nào.",
    "noValidRows": "Không có dòng nào hợp lệ để nhập.",
    "hasErrors": "Còn dòng lỗi. Sửa tệp rồi chạy thử lại, hoặc chọn chế độ bỏ dòng lỗi."
  },
  "previous": {
    "running": "Lượt nhập trước vẫn đang chạy. Chờ xong rồi mới nhập tiếp.",
    "done": "Lượt nhập trước đã kết thúc khi bạn rời trang. Kiểm danh sách thiết bị và nhật ký để biết dữ liệu đã được ghi chưa.",
    "acknowledge": "Đã hiểu"
  },
  "result": {
    "checkTitle": "Kết quả chạy thử", "checkNote": "Chưa ghi gì vào hệ thống.",
    "complete": "Đã nhập xong.", "partial": "Đã nhập một phần. Các dòng lỗi bị bỏ qua.", "nothing": "Không có dòng nào được ghi.",
    "total_rows": "Tổng số dòng", "valid_rows": "Dòng hợp lệ", "imported_rows": "Dòng đã ghi",
    "created": { "equipment": "Thiết bị đã tạo", "modules": "Module đã tạo", "contacts": "Liên hệ đã tạo" },
    "updated": "Thiết bị đã cập nhật",
    "branchesPlanned": "Chi nhánh sẽ tạo ({{total}})", "branchesCreated": "Chi nhánh đã tạo ({{total}})",
    "branchItem": "{{customer}} – {{branch}}",
    "errors": "Dòng lỗi ({{total}})", "warnings": "Cảnh báo ({{total}})",
    "warningsHint": "Cảnh báo không chặn nhập. Hệ thống dùng giá trị đầu tiên trong tệp.",
    "errorsPages": "Trang của danh sách lỗi", "warningsPages": "Trang của danh sách cảnh báo"
  },
  "confirm": {
    "title": "Xác nhận nhập thật", "submit": "Nhập thật", "cancel": "Quay lại",
    "file": "Tệp", "kind": "Loại dữ liệu", "mode": "Khi có dòng lỗi",
    "branches": "Tạo chi nhánh chưa có", "branchesOn": "Bật, dự kiến {{total}} chi nhánh", "branchesOff": "Tắt",
    "rows": "Số dòng sẽ nhập", "skipped": "Số dòng bị bỏ qua",
    "equipmentWarning": "Ô có giá trị sẽ ghi đè thông tin đang có của máy, kể cả phần người khác vừa sửa. Ô trống không ghi đè.",
    "modulesWarning": "Toàn bộ cấu hình module của từng máy có trong tệp sẽ bị thay, kể cả phần người khác vừa nhập. Module không có trong tệp sẽ mất. Ô trống trong tệp sẽ thành trống.",
    "modulesAck": "Tôi đã gom đủ mọi module của từng máy",
    "contactsNote": "Liên hệ đang gắn với máy được giữ. Chỉ thêm liên kết mới."
  },
  "errors": {
    "read": "Không đọc được tệp. Tệp có thể vừa bị sửa, đổi tên hoặc xóa. Hãy chọn lại tệp.",
    "previousBusy": "Một lượt nhập khác của bạn chưa kết thúc. Chờ xong rồi thử lại.",
    "tooLarge": "Tệp lớn hơn 10 MB. Tách tệp rồi thử lại.",
    "busy": "Hệ thống đang xử lý tệp của người khác. Thử lại sau giây lát.",
    "forbiddenEquipment": "Không được nhập tệp này. Tệp có cột giá hoặc mật khẩu BIOS mà bạn không có quyền, hoặc quyền của bạn vừa thay đổi.",
    "missingColumns": "Tệp thiếu cột bắt buộc: {{columns}}.",
    "duplicateColumn": "Cột {{column}} xuất hiện nhiều lần trong tệp.",
    "unreadable": "Không đọc được tệp. Tệp phải là .xlsx đúng định dạng và không quá 20.000 dòng.",
    "unknownOutcome": "Mất kết nối khi đang nhập nên chưa rõ dữ liệu đã được ghi hay chưa. Kiểm danh sách thiết bị và nhật ký trước khi nhập lại."
  }
}
```

Tiếng Anh, cùng bộ khóa:

```json
{
  "title": "Import equipment",
  "subtitle": "Import equipment, modules and contacts from an Excel file. Always run a check before importing.",
  "kind": {
    "label": "Data type", "equipment": "Equipment", "modules": "Modules", "contacts": "Contacts",
    "hint": {
      "equipment": "Empty cells keep the current value. Cells with a value overwrite it.",
      "modules": "Importing modules replaces the whole module configuration of every machine in the file. Put all modules of each machine in the same file.",
      "contacts": "Contacts already linked to a machine are kept. Only new links are added."
    },
    "textHint": "Code columns must use the Text format in Excel to keep leading zeros."
  },
  "template": { "download": "Download template" },
  "file": {
    "label": "Excel file", "placeholder": "Choose an .xlsx file", "clear": "Clear file",
    "description": "Up to 10 MB and 20,000 rows.",
    "problem": { "extension": "Only .xlsx files are accepted.", "size": "The file is larger than 10 MB.", "empty": "The file is empty." },
    "sensitiveHint": "You are not allowed to import prices or BIOS passwords. A file with those column headers is rejected, even if the columns are empty."
  },
  "mode": {
    "label": "When a row has errors",
    "ALL_OR_NOTHING": "Stop and import nothing", "ALL_OR_NOTHING_hint": "All errors must be fixed before importing.",
    "VALID_ONLY": "Skip rows with errors and import the rest", "VALID_ONLY_hint": "For modules, one invalid row skips the whole machine."
  },
  "branches": { "label": "Create missing branches", "description": "When off, rows with a branch that does not exist yet are reported as errors." },
  "actions": {
    "check": "Run check", "commit": "Import", "viewList": "View equipment list",
    "again": "Run the check again to import more."
  },
  "blocked": {
    "noRows": "The file has no data rows.",
    "noValidRows": "There are no valid rows to import.",
    "hasErrors": "Some rows have errors. Fix the file and run the check again, or choose to skip rows with errors."
  },
  "previous": {
    "running": "The previous import is still running. Wait for it to finish.",
    "done": "The previous import ended after you left this page. Check the equipment list and the audit log to see whether the data was saved.",
    "acknowledge": "Got it"
  },
  "result": {
    "checkTitle": "Check result", "checkNote": "Nothing has been saved.",
    "complete": "Import finished.", "partial": "Partly imported. Rows with errors were skipped.", "nothing": "No rows were saved.",
    "total_rows": "Total rows", "valid_rows": "Valid rows", "imported_rows": "Saved rows",
    "created": { "equipment": "Machines created", "modules": "Modules created", "contacts": "Contacts created" },
    "updated": "Machines updated",
    "branchesPlanned": "Branches to be created ({{total}})", "branchesCreated": "Branches created ({{total}})",
    "branchItem": "{{customer}} – {{branch}}",
    "errors": "Rows with errors ({{total}})", "warnings": "Warnings ({{total}})",
    "warningsHint": "Warnings do not block the import. The first value in the file is used.",
    "errorsPages": "Error list pages", "warningsPages": "Warning list pages"
  },
  "confirm": {
    "title": "Confirm import", "submit": "Import", "cancel": "Back",
    "file": "File", "kind": "Data type", "mode": "When a row has errors",
    "branches": "Create missing branches", "branchesOn": "On, {{total}} expected", "branchesOff": "Off",
    "rows": "Rows to import", "skipped": "Rows skipped",
    "equipmentWarning": "Cells with a value overwrite the machine's current information, including changes others have just made. Empty cells overwrite nothing.",
    "modulesWarning": "The whole module configuration of every machine in the file will be replaced, including what others have just imported. Modules not in the file will be lost. Empty cells in the file become empty.",
    "modulesAck": "I have included all modules of each machine",
    "contactsNote": "Contacts already linked to a machine are kept. Only new links are added."
  },
  "errors": {
    "read": "The file could not be read. It may have been changed, renamed or deleted. Choose the file again.",
    "previousBusy": "Another import of yours has not finished. Wait and try again.",
    "tooLarge": "The file is larger than 10 MB. Split it and try again.",
    "busy": "The system is processing files for other users. Try again shortly.",
    "forbiddenEquipment": "This file cannot be imported. It has price or BIOS password columns you are not allowed to use, or your permissions have just changed.",
    "missingColumns": "The file is missing required columns: {{columns}}.",
    "duplicateColumn": "Column {{column}} appears more than once in the file.",
    "unreadable": "The file could not be read. It must be a valid .xlsx file with at most 20,000 rows.",
    "unknownOutcome": "The connection was lost during the import, so it is unclear whether data was saved. Check the equipment list and the audit log before importing again."
  }
}
```

**Nhóm `columns` của `excel.json`** Thêm vào **cả hai** tệp, cùng nội dung tiếng Việt, vì đây là tên cột in trong tệp Excel. Câu lỗi tiếng Anh sẽ là "Row 5, column Số seri (S/N): …", đúng tên người dùng thấy trong tệp.

```json
"columns": {
  "equipment": {
    "serial_no": "Số seri (S/N)", "terminal_no": "Mã máy (Terminal No.)", "equipment_type": "Loại thiết bị", "model": "Model",
    "manufacturer": "Hãng sản xuất", "distributor": "Nhà phân phối", "customer_name": "Khách hàng", "branch_name": "Chi nhánh",
    "branch_address": "Địa chỉ chi nhánh", "branch_type": "Loại chi nhánh", "station_name": "Trạm dịch vụ",
    "equipment_status": "Trạng thái thiết bị", "service_status": "Trạng thái dịch vụ", "sla_level_name": "Mức SLA",
    "contract_no": "Số hợp đồng", "install_date": "Ngày lắp đặt", "service_date": "Ngày dịch vụ", "relocation_date": "Ngày di dời",
    "manufacture_date": "Ngày sản xuất", "ship_date": "Ngày xuất xưởng", "warranty_start": "Ngày bắt đầu bảo hành",
    "warranty_end": "Ngày kết thúc bảo hành", "software_version": "Phiên bản phần mềm", "firmware_version": "Phiên bản firmware",
    "os": "Hệ điều hành", "os_version": "Phiên bản hệ điều hành", "note": "Ghi chú", "bios_password": "Mật khẩu BIOS",
    "list_price": "Giá niêm yết", "sales_price": "Giá bán", "settlement_price": "Giá quyết toán", "cost_price": "Giá vốn"
  },
  "modules": {
    "equipment_serial_no": "Số seri thiết bị", "sparepart_code": "Mã linh kiện", "serial_no": "Số seri module", "description": "Mô tả",
    "brand": "Hãng", "model_type": "Loại module", "factory_serial_no": "Số seri nhà máy", "hardware_version": "Phiên bản phần cứng",
    "software_version": "Phiên bản phần mềm", "made_date": "Ngày sản xuất", "warranty_start": "Ngày bắt đầu bảo hành",
    "warranty_end": "Ngày kết thúc bảo hành"
  },
  "contacts": {
    "equipment_serial_no": "Số seri thiết bị", "name": "Họ tên", "gender": "Giới tính", "title": "Chức danh", "duty": "Nhiệm vụ",
    "office_phone": "SĐT cơ quan", "mobile_phone": "SĐT di động", "home_phone": "SĐT nhà riêng", "email": "Email"
  }
}
```

Nguồn: `M3/import-columns.ts:11–44,65–136,138–153`. Ca 14-E1 so nhãn này với tệp mẫu thật, nên máy chủ đổi tiêu đề thì ca đỏ.

#### 10. Bảng tiêu chí đạt

Viết trước. Tên ca là `<ID>: <mô tả>`. Ca `[Hồi quy]`, `[Bố cục]` không cần đỏ. Mỗi ca Vitest khác tạm bỏ **đúng một** điều kiện ở cột cuối, chạy một tệp, dán dòng `FAIL` thật, khôi phục rồi chạy xanh. Hai đối chứng trong một dòng là hai lần chạy riêng.

**14A – lớp HTTP, client, tải tệp**

| Ca | Khẳng định | Tầng kiểm/helper | Đối chứng |
|---|---|---|---|
| 14-H1 | `body` là `FormData`: `init.body` đúng là đối tượng đó, không có `Content-Type`, có `X-CSRF-Token`. So tiêu đề ra biến boolean trước rồi mới `expect`, vì `check:test-safety` chặn chuỗi này trong `expect` | `http.test.ts` | Bỏ nhánh `instanceof FormData` → thân thành chuỗi |
| 14-H2 | `[Hồi quy]` Thân thường vẫn là JSON có `Content-Type: application/json` | cùng tệp | – |
| 14-H3 | `responseType: 'blob'`, trả 200: nhận `Blob` có đúng byte | cùng tệp | Bỏ nhánh `'blob'` → ném lỗi đọc JSON |
| 14-H4 | `[Hồi quy]` `responseType: 'blob'`, trả 400, 403, 429 thân JSON: ra `ApiRequestError` đúng `code`, `details`. 403 gọi `onForbidden` đúng một lần | cùng tệp | – |
| 14-H5 | `[Hồi quy]` 401 khi tải Blob: gọi `onUnauthorized`. 401 của thế hệ cũ: không gọi. 413 thân HTML: `status` là 413 | cùng tệp | – |
| 14-H6 | `[Hồi quy]` Hủy khi đang tải Blob: từ chối bằng `AbortError`, không gọi `onUnauthorized` | cùng tệp | – |
| 14-C1 | `importEquipment`: đúng đường, form có **đúng** bốn khóa, giá trị là chuỗi `'true'`, `'false'`, tệp giữ đúng tên và byte. Cả hai giá trị của `createMissingBranches` | `excel.test.ts`, đọc `FormData` | Chỉ gắn khóa khi bật → thiếu khóa ở ca tắt |
| 14-C2 | `importModules`, `importContacts`: đúng đường, form có **đúng** ba khóa, kể cả khi đối tượng truyền vào thừa `createMissingBranches` | cùng tệp | Dùng chung hàm dựng form của thiết bị → thừa khóa |
| 14-C3 | `dryRun: false` gửi `'false'` | cùng tệp | Chỉ gắn `dry_run` khi `true` → thiếu khóa |
| 14-C4 | `exportEquipment` gửi đúng các khóa nhận được, giữ `has_sla=false`, chuyển `signal`. `downloadImportTemplate` gửi đúng `kind` cho ba loại | cùng tệp | Bỏ giá trị "falsy" → mất `has_sla` |
| 14-B1 | `saveBlob`: `a.download` đúng tên, `click` một lần, thẻ đã gỡ, URL bị thu hồi đúng một lần sau `OBJECT_URL_TTL_MS`, chưa thu hồi trước đó | `save-blob.test.ts`, bộ hẹn giờ giả | Bỏ lệnh thu hồi |
| 14-B2 | `click` ném lỗi: vẫn thu hồi | cùng tệp | Đưa thu hồi ra ngoài `finally` |
| 14-B3 | Gọi `download` hai lần liền: 1 yêu cầu, lần hai trả `busy`. Xong thì gọi lại được | `blob-download.test.tsx`, `createDeferred` | Bỏ kiểm `controllerRef` → 2 yêu cầu |
| 14-B4 | Gỡ màn khi đang tải: `signal.aborted` là `true` | cùng tệp | Bỏ `abort()` trong hàm dọn |
| 14-B5 | Đổi thế hệ khi đang tải rồi mới trả Blob: `stale`, `saveBlob` không được gọi | cùng tệp, `createFakeSession` | Bỏ phép so thế hệ |
| 14-B6 | Thiếu quyền: `stale`, 0 yêu cầu | cùng tệp | Bỏ `isReadyNow()` ở bước 1 |
| 14-X1 | Lọc trạng thái và "chưa có mức SLA", sang trang 2, gõ dở S/N, bấm xuất: 1 GET có đúng hai lọc, không có `page`, `page_size`, `serial_no` | `EquipmentListPage.export.test.tsx`, `mockEquipmentApi` | Truyền thẳng `appliedQuery` → có `page` |
| 14-X2 | Chưa khởi tạo lọc: nút khóa, 0 GET | cùng tệp, giữ GET tùy chọn | Bỏ `!filtersInitialized` |
| 14-X3 | 400, 409 `EXPORT_SCOPE_CHANGED`, 429 bận, 429 `LOCK_TIMEOUT`, 403, 500: đúng câu ở mục 8, đúng 1 GET xuất (không tự gửi lại), `saveBlob` không được gọi, vi và en. Danh sách, lọc, trang giữ nguyên | cùng tệp | Bỏ nhánh 400 → câu chung. Bỏ nhánh 429 → câu "quá nhanh" |
| 14-X4 | Có lỗi xuất, đổi lọc: lỗi mất. Đang tải mà đổi lọc: GET cũ không bị hủy, tệp vẫn được lưu | cùng tệp | Bỏ lệnh xóa lỗi khi đổi lọc |
| 14-X6 | Nút xuất nằm giữa nút cột hiển thị và nút tạo máy. Người thiếu `equipment.manage` vẫn có nút xuất, không có nút tạo | cùng tệp | Đưa nút xuất vào trong điều kiện quyền của nút tạo |
| 14-X5 | `[Hồi quy]` Có `equipment.view_sensitive`: khối nút và lỗi xuất không có chữ về giá (QĐ1) | cùng tệp | – |

**14B – logic thuần, hook**

| Ca | Khẳng định | Tầng kiểm/helper | Đối chứng |
|---|---|---|---|
| 14-R1 | `it.each` bốn lệnh `…Changed` từ `checked` và `imported`: về `idle`, `request`, `result`, `failure` là `null` | `import-state.test.ts` | Bỏ xóa ở `modeChanged` → còn `result` |
| 14-R2 | Bốn lệnh đó ở `checking`, `importing`: trả đúng đối tượng cũ | cùng tệp | Bỏ phép chặn theo pha |
| 14-R3 | `kindChanged` bỏ tệp và tắt tạo chi nhánh. Chọn lại cùng loại: không đổi gì | cùng tệp | Giữ `createMissingBranches` |
| 14-R4 | `commitBlockOf`: 0 dòng, `ALL_OR_NOTHING` có lỗi, `VALID_ONLY` có lỗi mà còn dòng đúng (`null`), `VALID_ONLY` 0 dòng đúng, chỉ có cảnh báo (`null`) | cùng tệp | Bỏ vế `mode` ở `hasErrors` → `VALID_ONLY` bị chặn |
| 14-R5 | `importFailed`: 429 giữ `request` và về `checked`. 403, 400, 413, 500, mất mạng: về `idle`, xóa cả hai | cùng tệp | Bỏ nhánh 429 → mất `request` |
| 14-R6 | `outcomeOf` với `valid_rows: 5, imported_rows: 0` là `nothing` | cùng tệp | Dùng `valid_rows` |
| 14-R7 | `checkImportFile`: `A.XLSX` qua, `.xls`, `.csv` là `extension`, 0 byte, đúng 10 MB qua, thêm 1 byte là `size` | `import-file.test.ts` | Đổi `>` thành `>=` |
| 14-R8 | `snapshotImportFile`: bản chép giữ tên, byte, và không đọc lại tệp gốc. Không đặt tên biến là `snapshot` trong `expect` (`check:test-safety` chặn) | cùng tệp, `File` giả có `arrayBuffer` đếm lượt gọi | Trả thẳng `file` |
| 14-R9 | `describeImportError`: từng dòng của bảng mục 8, cả hai bước, vi và en. Không câu nào chứa `message` của máy chủ hay key tiếng Anh của cột | `import-errors.test.ts` | Bỏ `importColumnLabel` → thấy `serial_no` |
| 14-R10 | Hỏng `details` (không phải mảng, thiếu): không ném lỗi, ra câu chung | cùng tệp | Bỏ phép kiểm kiểu |
| 14-W1 | `dryRun` thành công: 0 lần hủy, 0 lần làm mới khóa, `syncState` luôn `idle` | `excel.test.tsx` | Cho `dryRun` đi qua `runScopedWrite` |
| 14-W2 | `commit` thành công, kể cả `imported_rows` nhỏ hơn `total_rows`: ba nhóm khóa bị đánh dấu cũ, nhóm `['org']` không đổi | cùng tệp, cache dựng sẵn khóa chi tiết máy, module, chi nhánh, liên hệ, nhật ký | Bỏ `['customers']` khỏi danh sách khóa |
| 14-W3 | `commit` lỗi 500, mất mạng: trả `error` kèm lỗi gốc, ba nhóm khóa bị đánh dấu cũ, `syncState` là `awaiting_reload`. Lỗi 403, 429: khóa không bị đánh dấu, `syncState` về `idle` | cùng tệp | Trong `request`, ném lại mọi lỗi thay vì trả `ok: false` |
| 14-W4 | `commit` hai lần liền: lần hai `busy`, 1 POST. Trước `acknowledge` cũng `busy`, sau thì gửi được | cùng tệp | Bỏ `lockId` |
| 14-W5 | `commit` gửi cùng `kind`, `mode`, tệp, `createMissingBranches` như `dryRun`, chỉ khác `dryRun` | cùng tệp | Đặt cứng `createMissingBranches: false` ở `commit` |
| 14-W6 | Đổi thế hệ ở bước cuối của lõi (sau lần lõi tự kiểm), hai nhánh: máy chủ trả 200 và trả 500. Cả hai: lõi có chạy tới bước làm mới, `commit` trả `stale`, không kèm `data` hay `error`. Thêm ca `[Hồi quy]`: đổi thế hệ khi `commit` đang chờ rồi trả 500 → `stale`, 0 lần làm mới khóa (lõi giữ, không cần đối chứng) | cùng tệp. Hai nhánh đầu theo mẫu 13-W8 (`queries/equipment-detail.test.tsx:480–505`): thay `queryClient.invalidateQueries` bằng hàm tăng thế hệ. Ca hồi quy dùng `createDeferred` | Bỏ phép so thế hệ sau `await runScopedWrite` ở `commit` → cả hai nhánh đỏ |

**14B – màn hình**

| Ca | Khẳng định | Tầng kiểm/helper | Đối chứng |
|---|---|---|---|
| 14-N1 | Có `equipment.manage`: vào được, menu thứ tự 30. Chỉ có `equipment.view`: `canEnter` là `false` | `ExcelImportPage.test.tsx` qua `managementRoutes` | Đổi `access` thành `equipment.view` |
| 14-N2 | Chạy thử có kết quả, đổi lần lượt tệp, loại, chế độ, tùy chọn chi nhánh: kết quả và nút nhập thật mất. Đổi loại thì ô tệp trống | cùng tệp | Bỏ gọi `dispatch` ở ô chế độ (giữ state riêng) |
| 14-N3 | Chọn tệp A, chạy thử, rồi chọn lại tệp cùng tên A (không bấm xóa): về `idle`, chạy thử lại được. Sau mỗi lần chọn, `value` của ô tệp thật đã bị đặt về chuỗi rỗng | cùng tệp. jsdom luôn phát `change` và `chooseFile` không đổi `value`, nên kiểm bằng cách gắn getter, setter riêng cho `value` của ô `input[type=file]`, gán sẵn tên tệp trước khi chọn | Bỏ lời gọi `resetRef` sau khi chọn → `value` còn tên tệp |
| 14-N4 | Loại module: cảnh báo thay cấu hình hiện **trước** khi chọn tệp. Trong hộp chưa tích thì nút khóa, gửi biểu mẫu 0 POST. Đóng rồi mở lại: bỏ tích | cùng tệp | Bỏ `submitDisabled` |
| 14-N5 | Thiếu `customer.manage`: ô tạo chi nhánh khóa, nêu đúng quyền, form gửi `'false'`. Hai loại kia không có ô này | cùng tệp | Bỏ điều kiện quyền |
| 14-N6 | Thiếu `equipment.view_sensitive`: có `sensitiveHint` ở loại thiết bị, không có ở hai loại kia. Đủ quyền: không có | cùng tệp | Bỏ điều kiện loại |
| 14-N7 | Kết quả chạy thử: ba số ghi là 0 lấy từ API, có câu chưa ghi, chi nhánh ở nhóm "sẽ tạo". Nhập thật: số thật, nhóm "đã tạo". `updated` chỉ có ở thiết bị | `ImportResultPanel.test.tsx` | Hiện `valid_rows` ở ô "Dòng đã ghi" |
| 14-N8 | Lỗi có cột, lỗi cột `null`, cảnh báo: đúng dòng, nhãn cột tiếng Việt ở cả vi và en, không có `message` (canary) | cùng tệp, `expectSafe` | Truyền `item` nguyên → thấy key |
| 14-N9 | 120 lỗi: trang 1 có 50 dòng, trang 3 có 20. Có kết quả mới: về trang 1 | cùng tệp | Bỏ `key` theo lượt chạy |
| 14-N10 | Nhập thật trả `imported_rows: 0`: tiêu đề vàng "Không có dòng nào được ghi" | cùng tệp | Luôn dùng câu `complete` |
| 14-N11 | Hộp xác nhận: đủ tên tệp, loại, chế độ, số dòng, số chi nhánh, câu riêng của từng loại. Câu của thiết bị và module nói rõ ghi đè cả phần người khác vừa sửa, vừa nhập, ở vi và en (QĐ-c) | `ExcelImportPage.test.tsx` | Bỏ câu ghi đè của thiết bị |
| 14-N15 | Đóng hộp xác nhận bằng Escape, "Quay lại": tiêu điểm về nút "Nhập thật". Nhập xong: về tiêu đề màn | cùng tệp | Bỏ `useReturnFocus` |
| 14-N12 | Tải mẫu: ba loại gửi đúng `kind`, đúng tên tệp. Lỗi 429 hiện dưới nút, đổi sang tiếng Anh thì câu đổi theo | cùng tệp, `onTemplate` của `mockImportApi` | Đặt cứng `kind` |
| 14-N13 | `[Hồi quy]` Sau nhập, không có tên tệp hay nội dung ô trong URL, `history.state`, `localStorage`, `sessionStorage`, cache | cùng tệp | – |
| 14-N14 | QĐ-d. Mở màn, không đụng ô chế độ, chạy thử: form gửi `mode=ALL_OR_NOTHING`. Đổi sang bỏ dòng lỗi: form gửi `VALID_ONLY`. Rời màn rồi mở lại: về "Dừng, không nhập dòng nào" | cùng tệp, `mockImportApi` | Đổi `INITIAL_IMPORT_STATE.mode` thành `VALID_ONLY` |

**14B – bất đồng bộ** Tệp `ExcelImportPage.sync.test.tsx`, điều khiển bằng `createDeferred`.

| Ca | Khẳng định | Đối chứng |
|---|---|---|
| 14-S1 | Theo mục 7: 1 POST, kể cả khi `arrayBuffer()` chưa xong. Hai lần bấm nằm trong **cùng một** `act`, nếu không màn dựng lại giữa hai lần và nút đã khóa che mất `runningRef` | Bỏ `runningRef` ở `handleCheck` |
| 14-S2 | `[Hồi quy]` Gửi biểu mẫu hộp hai lần: 1 POST `dry_run=false`. Hai lớp chặn (`runningRef`, `lockId`), lớp sau có đối chứng ở 14-W4 | – |
| 14-S3 | Theo mục 7 | Bỏ `abort()` khi gỡ màn |
| 14-S4 | Theo mục 7. Bấm "Đã hiểu" rồi chạy thử được | Gọi `acknowledge` cả khi đã gỡ màn → không còn thông báo |
| 14-S5 | Mở lại màn lúc `writing`: ô tệp và nút Chạy thử khóa. Vẫn phát `change` với tệp hợp lệ rồi bấm Chạy thử: 0 POST thêm | Bỏ vế `syncState.phase !== 'idle'` khỏi `locked` → có POST chạy thử |
| 14-S6 | `[Hồi quy]` Tăng `scopeSeq`, xóa cache, trả phản hồi cũ: màn trống, không có kết quả cũ | – |
| 14-S7 | Sau chạy thử, làm `arrayBuffer()` của tệp gốc ném lỗi: nhập thật vẫn gửi đúng byte cũ | Dựng lại `request` từ `state.file` khi xác nhận |
| 14-S8 | Theo mục 7 | Bỏ `catch` của bước đọc tệp |
| 14-S9 | Theo mục 7, quyền không đổi: loại, chế độ, tệp còn nguyên | Giữ `result` khi 403 |
| 14-S10 | `it.each` mất mạng, 502, thân hỏng: câu `unknownOutcome`, không có nút nhập thật | Coi 5xx như 4xx |
| 14-S12 | 429: nút nhập thật còn, bấm lại gửi cùng tệp và tham số | Xóa `request` khi 429 |
| 14-S17 | Đang nhập thật: `beforeunload` bị chặn. Xong: không chặn | Bỏ gỡ sự kiện khi xong |
| 14-S18 | `it.each` mất mạng, 502, thân hỏng, theo mục 7. Bấm "Đã hiểu" rồi chạy thử được | Trong `request` của `commit`, ném lại mọi lỗi → không còn thông báo |

14-S11 do 14-N7, N11, E15 giữ (chiều ngược lại do 13V-6, 13V-8 ở `apps/api/test/m3/record-version.e2e.test.ts:303,344` và ca 409 trên màn của Task 13 giữ), 14-S13 do 14-N10 giữ. 14-S14 đến S16 do 14-X3, X4, B4, B5 giữ.

**Playwright 14A** `e2e/real/excel-export.spec.ts`

| Ca | Khẳng định | Helper | Đối chứng |
|---|---|---|---|
| 14-E6 | `makeWorkbook` rồi `readWorkbook` giữ chuỗi `'00123'`, số, `true`, ngày, ô `null` giữa dòng. Chạy hai lượt liền đúng thứ tự | fixture | Bỏ `serialization: 'advanced'` → ngày thành chuỗi |
| 14-E7 | `[Hồi quy]` COORD gán trạm cha, 53 máy trong phạm vi (có trạm con) và 2 máy ngoài. Lọc một trạng thái còn 51 máy, sang trang 2, xuất: tệp có đúng 51 S/N đó. Không có bốn cột giá, không có cột BIOS. Gọi thẳng tải mẫu và ba lệnh nhập: 403. TEAM_LEAD, ENG gọi thẳng lệnh xuất: 403 (QĐ-f) | `createFourLevelStationTree`, `createAndLoginRoleUser`, `captureDownload`, `readWorkbook`, `expectExactIdSet` | Vitest 14-X1 |
| 14-E8 | `[Hồi quy]` ADMIN xuất: có đúng bốn cột giá với giá trị đã nhập, không có cột BIOS dù máy có mật khẩu. S/N `00…` còn là chuỗi | `captureDownload`, `expectSafe` | – |

**Playwright 14B** `e2e/real/excel.spec.ts`. Mọi ca đếm số máy, module, liên hệ, chi nhánh qua API trước và sau.

| Ca | Khẳng định | Helper | Đối chứng |
|---|---|---|---|
| 14-E1 | `[Hồi quy]` Tải mẫu ba loại trên màn: đúng tên tệp, dòng đầu **bằng** nhãn `excel:columns.<loại>` theo thứ tự cột. Người thiếu `equipment.view_sensitive`: mẫu thiết bị không có bốn cột giá và BIOS. ADMIN: có đủ | `captureDownload`, `readWorkbook` | – |
| 14-E2 | Tệp `.txt` đổi tên `.xlsx`, tệp 20.001 dòng: câu `unreadable`. Tệp 11 MB trên màn: báo tại ô, 0 POST. 11 MB gọi thẳng API: 413. Không ghi gì | `makeWorkbook`, `apiCall` | Vitest 14-R7, R9 |
| 14-E3 | Ba dòng: S/N chuỗi `'000…'`, S/N ô số, dòng đúng. Báo đúng dòng, cột "Số seri (S/N)". `ALL_OR_NOTHING`: nút khóa, 0 máy mới. `VALID_ONLY`: tạo đúng 2, số 0 đầu còn nguyên | `makeWorkbook` | Vitest 14-R4 |
| 14-E4 | Hai dòng cùng chi nhánh mới, khác địa chỉ. Tắt tạo: `REF_NOT_FOUND`. Bật: một chi nhánh "sẽ tạo", một cảnh báo, ba số ghi là 0, chưa có chi nhánh ở API. Nhập thật: đúng một chi nhánh, địa chỉ của dòng đầu | như trên | Vitest 14-W5 |
| 14-E5 | `[Hồi quy]` Hai máy đã có module. Tệp có máy 1 một dòng sai, một dòng đúng, máy 2 toàn dòng đúng. `VALID_ONLY`: có `EQUIPMENT_HAS_ERRORS` không kèm cột, module máy 1 còn nguyên, máy 2 chỉ còn module trong tệp | `getEquipmentViaApi` | – |
| 14-E9 | **QĐ1, QĐ3.** ADMIN nhập tệp có bốn giá ở EQ-03, mở máy ở EQ-02 sửa ghi chú rồi lưu, xuất ở EQ-01: bốn giá trong tệp bằng đúng số đã nhập, ghi chú là bản mới. Sau đó nhập lại tệp với ô giá trống: giá vẫn giữ | `captureDownload`, `openEquipmentDetail`, `expectSafe` | 13V-10 giữ đối chứng ở máy chủ (`apps/api/test/m3/sensitive.e2e.test.ts:1476`) |
| 14-E10 | `[Hồi quy]` Nhập liên hệ: một người đã gắn, một người mới. Số liên hệ của khách tăng 1, máy có cả liên kết cũ và mới, nhập lại lần hai không tăng. Máy ngoài trạm và máy không có: cùng `REF_NOT_FOUND`, cùng cột | `loginWithPermissions` | – |
| 14-E11 | Thiếu `customer.manage` bật tạo chi nhánh (gọi API), thiếu `equipment.view_sensitive` gửi cột giá, rồi cột BIOS, ô để trống: 403 ở **cả** chạy thử và nhập thật. Trên màn hiện câu `forbiddenEquipment`, màn còn nguyên | `apiCall`, `readErrorCode` | Vitest 14-R9 |
| 14-E12 | Chi tiết khách hàng và máy đang có trong cache, nhập thật xong mở lại không tải lại trang: thấy chi nhánh, liên hệ, module mới | điều hướng bằng menu | Vitest 14-W2 |
| 14-E13 | `[Bố cục]` Ba loại, kết quả có lỗi và cảnh báo dài, ba hộp xác nhận, ở bốn khổ: không tràn, nút cuối bấm được. Hai khổ điện thoại đo vùng bấm và cỡ chữ ô nhập | `expectNoOverflowInPageAndDialogs`, `touchTargetsSafely`, `VIEWPORTS` | – |
| 14-E14 | `[Hồi quy]` QĐ-a, hai lượt nhập: ô mức SLA trống, rồi ô ghi đúng tên mức đang gắn. Gắn mức SLA cho máy rồi ngừng mức đó qua API. ADMIN nhập trên màn tệp có S/N, khách, trạm, giá mới (mỗi lượt một giá khác), chế độ mặc định: không có dòng lỗi, nhập xong. Đọc API sau từng lượt: mức SLA giữ nguyên, giá mới | `makeWorkbook`, `getEquipmentViaApi`, `expectSafe` | 13N-1, 13N-3 giữ đối chứng ở máy chủ |
| 14-E15 | `[Hồi quy]` QĐ-c. Chạy thử xong, người khác sửa **hợp đồng** và **ghi chú** của máy qua API. Tệp có ghi chú, ô hợp đồng trống. Nhập thật: ghi chú theo tệp, hợp đồng là bản người kia vừa sửa, nhật ký có hai người | `getEquipmentViaApi`, `putEquipmentViaApi` (13B) | (vào) Trước khi nhập thật, API đã trả ghi chú của người kia, nên ghi chú cuối đúng là do tệp ghi đè |

**Trợ giúp kiểm thử mới**

```ts
// apps/web/test/helpers/excel.tsx (14B). NOT_HANDLED, apiError nhập từ './customers', không sửa tệp đó
export function makeImportResult(overrides?: Partial<ImportResult>): ImportResult;      // 2 dòng đúng, ba số ghi là 0
export function makeXlsxFile(name?: string, bytes?: Uint8Array): File;                  // byte tự dựng, không cần là xlsx thật
export interface CapturedImport {
  path: string; mode: string; dryRun: string; createMissingBranches: string | null;
  keys: string[]; fileName: string; bytes: () => Promise<Uint8Array>; signal: AbortSignal | undefined;
}
export type ImportHandler = (request: CapturedImport) => unknown;
export interface ImportMockOptions {
  onTemplate?: (kind: string) => unknown;                                               // trả NOT_HANDLED thì dùng Blob mẫu mặc định
}
export function mockImportApi(handler?: ImportHandler, options?: ImportMockOptions): {
  posts: () => CapturedImport[]; templates: () => string[];                             // templates: các kind đã tải
};
export function importSession(permissions?: Permission[]): FakeSessionController;        // mặc định equipment.view, equipment.manage, customer.manage, equipment.view_sensitive
export function renderImport(options?: { session?: FakeSessionController; queryClient?: QueryClient }):
  RenderResult & { session: FakeSessionController; queryClient: QueryClient; leave: () => void; comeBack: () => void };
export function chooseFile(file: File): void;
export function setupImportTests(): void;                                                // beforeEach, afterEach, gọi clearScopedWriteState

// e2e/real/download.fixture.ts (14A)
export interface CapturedDownload { fileName: string; file: Buffer }
export function captureDownload(page: PwPage, apiPath: string, action: () => Promise<void>): Promise<CapturedDownload>;

// e2e/real/excel.fixture.ts (14B)
export interface ImportCounts { equipment: number; customers: number }
export function openImportPage(page: PwPage): Promise<void>;
export function chooseKind(page: PwPage, kind: ImportKind): Promise<void>;
export function uploadWorkbook(page: PwPage, name: string, file: Buffer): Promise<void>;  // setInputFiles từ bộ nhớ
export function runCheck(page: PwPage): Promise<void>;                                   // chờ data-stage="check"
export function confirmImport(page: PwPage): Promise<void>;                              // tích ô module nếu có, chờ data-stage="commit"
export function readCountsViaApi(apiCall: ApiCallFn, session: RealSession): Promise<ImportCounts>;
export function importViaApi(apiCall: ApiCallFn, session: RealSession, kind: ImportKind, file: Buffer,
  form: Readonly<Record<string, string>>): Promise<APIResponse>;
```

`apiPath` chỉ là đường dẫn, **không** kèm query (`'/equipment/export'`, `'/equipment/import/template'`). `captureDownload` chờ đồng thời phản hồi có phương thức `GET` và `new URL(res.url()).pathname === '/api/v1' + apiPath` (không lọc mã trạng thái, khác 200 thì ném lỗi câu cố định để ca không treo) và sự kiện `download`, lấy byte từ `response.body()`, tên từ `download.suggestedFilename()`, rồi `download.delete()`. Không gọi `download.path()`, `saveAs()`. Mọi so sánh có thể in giá, tên, SĐT đi qua `expectSafe` hoặc `expectExactIdSet`. Dữ liệu tự dựng, SĐT và email theo mẫu đang dùng trong `audit.fixture.ts`.

#### 11. Bẫy

- HTTP 200 vẫn có thể có lỗi dòng, và nhập thật 200 vẫn có thể ghi 0 dòng. Chỉ `imported_rows` cho biết đã ghi bao nhiêu.
- Không tự gộp chi nhánh, không cộng trừ số của API, không bỏ tùy chọn ở lượt nhập thật.
- `create_missing_branches` gửi cho module, liên hệ là 400.
- `updated` tính cả máy không đổi gì. Ca kiểm muốn biết máy có đổi thật thì đọc `version` hoặc nhật ký.
- Tệp **xuất** ghi tên mức SLA đã ngừng ở ô mức SLA. Nhập lại tệp xuất thì máy đang gắn đúng mức đó không báo lỗi.
- Không tự ghi nhật ký khi xuất tệp có giá: máy chủ đã ghi (#171).
- Không gán `Content-Type` cho `FormData`: thiếu boundary thì máy chủ không đọc được tệp.
- Không đưa `File`, `Blob`, tên tệp hay kết quả vào TanStack Query, `localStorage`, log. Kết quả có tên khách hàng, chi nhánh.
- `AdminAlert` bọc nội dung trong `p`. Danh sách lỗi đặt ngoài.
- `useBlocker` không chạy với `MemoryRouter` của kiểm thử. Không dùng.
- Máy chủ chỉ chạy 2 lượt nhập cùng lúc cho mọi người, tính cả chạy thử. Không tự chạy thử khi vừa chọn tệp, không tự gửi lại khi 429.
- `i18next` tắt `escapeValue`, React tự thoát ký tự. Không dùng `dangerouslySetInnerHTML` cho tên lấy từ tệp.
- Không chụp ảnh có giá, BIOS. Ảnh dùng tệp không có các cột đó.

#### 12. Các bước

Mỗi bước: viết ca, chạy đỏ, viết mã, chạy xanh, commit.

**14A**

1. `http.ts`. Ca 14-H1 đến H6.
2. `endpoints/excel.ts`, export. Ca 14-C1 đến C4.
3. `save-blob.ts`, `blob-download.ts`. Ca 14-B1 đến B6.
4. Bản dịch `export`, nút xuất. Ca 14-X1 đến X6.
5. `web-excel.ts`, IPC, hai fixture, `download.fixture.ts`. Ca 14-E6, rồi E7, E8.
6. Chạy lại **toàn bộ** `e2e:real`, vì `serialization` đổi kênh IPC của mọi ca.

**14B**

1. `queries/excel.ts`. Ca 14-W1 đến W6. Làm trước, vì bước 2 nhập `ImportRequest` và `isUnknownImportOutcome` từ đây.
2. `import-file.ts`, `import-state.ts`, `import-errors.ts`, `excel.json`, câu trong `errors.json`. Ca 14-R1 đến R10.
3. `test/helpers/excel.tsx`, bốn component, route. Ca 14-N1 đến N15.
4. Ca bất đồng bộ 14-S1 đến S18.
5. E2e 14-E1 đến E5, E9 đến E15, ảnh.

**Kiểm tra xong** Trong lúc làm chỉ chạy tệp liên quan: `pnpm --filter @vpm/web exec vitest run <tệp> -t "<ID>:"`, `pnpm --filter @vpm/api-client exec vitest run test/http.test.ts test/excel.test.ts`. 14A: `pnpm --filter @vpm/web e2e:real excel-export.spec.ts`. 14B: `pnpm --filter @vpm/web e2e:real excel.spec.ts`. Trước khi mở PR chạy lệnh B và `pnpm check:test-safety`. PR có bảng `ID | tệp:dòng ca | điều kiện đã bỏ (tệp:dòng) | dòng FAIL thật`.

**Ảnh** 1440×900 và 390×844, đủ vi/en. 14A: nút xuất với ADMIN và COORD, một lỗi xuất. 14B: ba loại nhập, chạy thử có lỗi và cảnh báo, xác nhận thay module, kết quả.

#### 13. Để lại và phụ thuộc ngoài task

**Việc của người khác**

| Việc | Ai | Ảnh hưởng tới Task 14 |
|---|---|---|
| Ghi QĐ-c, QĐ-d vào đặc tả: FR-M3-03 (dòng 411) và FR-M1-09 (dòng 372). Đặc tả chưa nói chế độ mặc định và việc ghi đè | Trưởng nhóm, chủ dự án duyệt | Không đổi mã |
| Ghi mã 409 `EXPORT_SCOPE_CHANGED` của lệnh xuất vào đặc tả 3.3 hoặc 9.2 (câu hỏi còn mở của PR #185) | Trưởng nhóm, chủ dự án duyệt | Không đổi mã |

**Để lại cho Task 15**

| Phần | Chuẩn bị sẵn |
|---|---|
| Dựng, đọc sổ Excel | `makeWorkbook`, `readWorkbook`, `ExcelCell` ở `e2e/real/fixture.ts` |
| Tải tệp trên màn | `captureDownload`. Task 15 dùng hàm này để xuất trên màn |
| Thao tác EQ-03 | `excel.fixture.ts` |
| Nhãn thật | Tiêu đề "Nhập thiết bị". Nút "Chạy thử", "Nhập thật", "Xuất Excel". Nhập thật có hộp xác nhận, nút gửi cũng là "Nhập thật" |
| Chế độ mặc định | `ALL_OR_NOTHING` (QĐ-d). Ca Q2 có một dòng sai trạm thì nút nhập thật bị khóa |
| GET của EQ-03 khi mở màn | 0 GET nghiệp vụ |

#### 14. Câu hỏi và phần chưa kiểm được

Không còn câu hỏi nghiệp vụ.

**Chưa kiểm được**

- Chưa chạy kiểm thử, biên dịch hay e2e nào khi viết kế hoạch. Đối chứng suy từ mã.
- `response.body()` của phản hồi được đọc thành Blob, và sự kiện `download` của object URL, chưa thử trên Playwright của kho. Mặc định Playwright vẫn ghi tệp tạm rồi `download.delete()` mới xóa. Nếu coi vậy là "ra đĩa" thì phải tạo context với `acceptDownloads: false` và thử lại sự kiện.
- Tệp 11 MB đi qua proxy của `vite preview` có thể bị ngắt trước khi nhận 413. Khi đó ca 14-E2 gọi thẳng cổng API.
- Chưa đo thời gian dựng tệp 20.001 dòng qua IPC (giới hạn 30 giây).
- Trình duyệt thật có phát `change` khi chọn lại cùng tệp sau `resetRef`: `setInputFiles` của Playwright luôn phát sự kiện nên không chứng minh được. 14-N3 kiểm `value` đã về rỗng.

---

### Task 15 – Kiểm thử liên màn và đối chiếu hai bản build

**Đã đối chiếu `dev` tại `0edc4fa`** (25/12/2026), đủ mọi task phụ thuộc. **Phần 15A đã viết nháp và chạy thật trên commit đó**: 23 ca Vitest, 11 ca Playwright đều xanh, các đối chứng ở mục 10 đều đỏ đúng chỗ. Mã ở mục 5 chép từ bản nháp đã qua eslint, typecheck, `check:test-safety`. Q1, Q4 chưa chạy thử. Số dòng ở mục 3 có thể xê dịch: tìm theo tên hàm.

**Quyết định của chủ dự án 23/12/2026 áp cho task này:**

- **QĐ1.** EQ-01, EQ-02 không có ô giá (xem, tạo, sửa). Bốn giá chỉ nằm ở CSDL và tệp Excel, quyền xem như cũ. Ca Q1 bước 17, 19. Màn không có giá: 12-14, 13-M13, 13-E6.
- **QĐ2.** Chặn hai người ghi đè khi sửa máy và liên hệ của máy, 409 `STALE_VERSION`. Ca 13-E11, P12.
- **QĐ3.** PUT không gửi giá thì giữ nguyên, `null` mới xóa. Ca 13-E6, 14-E9, `sensitive.e2e.test.ts`.
- **QĐ4.** Máy đang gắn mức SLA đã ngừng vẫn sửa được ô khác, chỉ cấm gán mới. Ca 13-M6, 13-M12, 13-E4, 13-E10.

QĐ2, QĐ3, QĐ4 (phần PUT) đã có trên `dev` từ 13V (#167).

**Quyết định của chủ dự án 24/12/2026 áp cho task này:**

- **QĐ-a.** Nhập Excel: máy đang gắn mức SLA đã ngừng mà ô mức SLA để trống thì cho qua, giữ nguyên mức; ô ghi đúng tên mức đã ngừng mà máy **đang gắn** cũng cho qua (chốt thêm 24/12/2026). Gán mới mức đã ngừng vẫn `SLA_LEVEL_INVALID`. Đã có trên `dev` (13N, #173). Ca 14-E14.
- **QĐ-b.** Nhật ký của máy hiện giá cũ và mới cho người có quyền xem giá. Ca 13-E6.
- **QĐ-d.** Tệp có dòng lỗi thì mặc định dừng, không nhập dòng nào. Ca 14-E3.
- **QĐ-f.** KTV và trưởng nhóm KTV: giai đoạn 1 chưa được xem nhật ký và xuất dữ liệu. Ca P1c.
- **#154, phương án A.** Lịch chỉ sửa được từ bản mới nhất, `id` của bản cũ trả 409 `STALE_VERSION`. Ca Q1 bước 9, bẫy 10.
- QĐ-c (nhập Excel ghi đè, hộp xác nhận nói rõ) do ca 14-N11, 14-E15 giữ. QĐ-e (nhật ký khi xuất tệp có giá) đã có trên `dev` (#171, PR #182). Task 15 không thêm ca cho hai quyết định này.

Độ khó **Vừa**. Sau 8B và 14. Không kiêm issue sửa lỗi ngoài phạm vi. Task này chỉ viết kiểm thử, **không sửa mã màn hay máy chủ**.

#### 0. Tách PR

Hai PR nối tiếp. Mỗi tệp thuộc đúng một PR.

| PR | Tệp | Nội dung | Góc soát |
|---|---|---|---|
| **15A** | `apps/web/src/routes/management.test.tsx` (tạo mới), `apps/web/test/build-no-mock.test.ts` (sửa), `apps/web/e2e/real/gd1.fixture.ts` (tạo mới), `apps/web/e2e/real/phan-quyen-gd1.spec.ts` (tạo mới) | Bảng 15 màn, cách ly bản build, quyền từng vai, đổi phiên, phản hồi cũ | Quyền và bảo mật |
| **15B** | `apps/web/e2e/real/quan-tri-gd1.spec.ts` (tạo mới) | Luồng quản trị trọn vẹn, ảnh cuối đợt | Nghiệp vụ |

15B dùng `gd1.fixture.ts` của 15A, không nhập gì từ `phan-quyen-gd1.spec.ts`: Playwright sẽ chạy lại cả ca của tệp spec được nhập.

#### 1. Đọc trước

- Cùng tệp này: bảng route (38–58), Q3–Q5 (67–69), "Ràng buộc chung" (75–87), quy ước (286–353), "Điểm cần soát", "Xong đợt khi".
- Đặc tả mục 3.1–3.3, 5.3.1, 8, 9.2, 13.4 và D37, D38, D45–D49, D52–D54.
- `AGENTS.md` mục 5, 6. `REVIEW.md`.
- Các tệp `e2e/real/*.fixture.ts`: dùng lại, không viết lại.

#### 2. Đã có gì, còn thiếu gì

Task 15 **không viết lại** ca đã có trên `dev`. Bảng này cũng là nguồn dẫn chứng cho "Xong đợt khi".

| Yêu cầu | Ca đang giữ trên `dev` | Task 15 thêm |
|---|---|---|
| Đối chiếu route, menu, quyền | `route-access.test.ts` dùng **mảng giả**, không kiểm danh sách thật | R1–R11 |
| Từng vai mở đúng màn, đúng GET | mỗi màn một ít, chưa có bảng chung | P1a–P1d |
| Đường demo, id sai, chưa đăng nhập, `next` | `route.spec.ts:15` (đường demo, `next` ra ngoài, id sai bằng tiếng Việt) | R10 (mọi giá trị biên); P2 (14 màn khi chưa đăng nhập); P3 (id sai, `/moi`, hai ngôn ngữ): không GET nghiệp vụ |
| Q3: COORD chỉ xem CU-01, CU-02 | 10-1, 10-1b, 10-2 | P1b cấm GET và gọi thẳng `/config` |
| Q4: thiếu quyền nguồn thì 0 GET, ô khóa, giữ giá trị | 08-12 (AD-01; khóa ô ở `UserFormModal.sources.test.tsx:46`), 12-E4 và 12-6 (EQ-01), 13-E10, 13-M3, 13-M4 (EQ-02), 13-E9 (người thiếu quyền nhạy cảm ghi thì vẫn giữ bốn giá), 11-1 & 11-12 ở `sla.spec.ts:52, 1008` (SLA-01, SLA-02) | không |
| Q5: chỉ lưu bộ lọc trong danh sách trắng | 10-3.9 (CU-01), 12-E5 và 12-11 (EQ-01), 08-13a (AD-01) | không |
| Back giữ trang, bộ lọc; người khác đăng nhập thì không | 10-3, 10-3.5, 12-E3, 13-E1 (Back từ chi tiết), `preferences.test.tsx:1121` (không khôi phục từ khóa khi đổi phạm vi) | không |
| Che `username` dạng email, cả hai vế | `apps/api/test/m1/audit.e2e.test.ts:1287, 1312` (hai vế); `audit.spec.ts:579` (hiện trên màn, dòng tạo người) | không |
| Hai người cùng sửa | 10-11.S3 (khách hàng), 13-E11 (máy, liên hệ của máy), V-E1 (người dùng), 11-11 (SLA, ngày lễ). Lần ghi bị từ chối không sinh nhật ký: `record-version.e2e.test.ts:353` | P12: nhật ký ghi đúng từng người sau xung đột, **kiểm đại diện trên `equipment`** |
| Đổi quyền, đổi trạm, hai tab trên API thật | chỉ có Vitest (`SessionProvider.test.tsx`) | P8–P11 |
| Giá: nhập, giữ, xuất, ẩn trên màn, che ở nhật ký | 12-14, 13-M13, 13-E6, 14-E7, 14-E8, 14-E9 | Q1 bước 17, 19 |
| Mức SLA đã ngừng | 13-M6, 13-M12, 13-E4, 13-E10, 14-E14; gán mới qua Excel: 13N-2 (`import-equipment.e2e.test.ts:1404`) | không |
| Tệp có dòng lỗi thì mặc định dừng | 14-E3; nhật ký không tăng: `import-equipment.e2e.test.ts:2639` | không |
| Chuyển máy, nhật ký theo trạm hiện tại | `audit.spec.ts:148` (chuyển bằng API) | Q1: chuyển **qua màn**, kiểm EQ-01, URL cũ, nhật ký, Excel |
| Mật khẩu tạm, cấp lại, buộc đổi; COORD đổi trưởng nhóm | 08-14, 08-15; 07B-2 | Q1 đi qua, không kiểm lại chi tiết |
| Bốn khổ màn hình | các ca `[Bố cục]` của từng màn: 07A-1, 07B-9, 08-22a, 08-22b, 09-15, 10-12, 11-18, 12-E8, 13-E12, 14-E13 | Q4: cả 15 màn trong một ca |
| Bản thường không có mã demo | `build-no-mock.test.ts`, 13-N1 | B1, B3, B4 |
| Luồng demo và nhánh trả lại | `luong-tron-ven.spec.ts`, `duyet-ky.spec.ts`, `ktv.spec.ts` | chỉ chạy lại |

Mã ca giữ số của bản kế hoạch trước nên không liền nhau.

#### 3. Hợp đồng đã kiểm và chỗ lệch

##### 3.1. Hợp đồng

| Hợp đồng | Chỗ kiểm |
|---|---|
| `managementRoutes` gộp mọi `routes/management/*.tsx`, sắp theo **tên tệp**, không theo thứ tự menu | `apps/web/src/routes/management.tsx:22–36` |
| Menu sắp theo `nav.order`, bằng nhau thì theo `path`. `/tai-khoan` thêm cứng, thứ tự 120 | `apps/web/src/layout/nav-items.ts:120–148` |
| Route tĩnh xét trước `:id`. Id hợp lệ là số nguyên 1 tới 2147483647, không có số 0 đứng đầu | `apps/web/src/routes/route-access.ts:6, 20–26, 112–129` |
| Route lạ hiện `NotFoundPage`, thiếu quyền hiện `NoAccessPage`; cả hai không dựng màn | `apps/web/src/router.tsx:364–375` |
| Tiêu đề tab là `<nhãn> – <tên ứng dụng>` | `apps/web/src/router.tsx:94–131` |
| Đăng xuất **thay** mục lịch sử đang đứng bằng `/dang-nhap` | `apps/web/src/router.tsx:288–290` |
| Đổi quyền hoặc trạm của cùng người: hủy truy vấn, xóa bộ nhớ đệm, dựng lại cả cây (`key={scopeSeq}`) | `SessionProvider.tsx:103–117, 206–219`, `router.tsx:341` |
| 403 `FORBIDDEN` của phiên đang đăng nhập làm trang đọc lại `/me`. **404 thì không** | `SessionProvider.tsx:402–411` |
| Trở lại tab chỉ đọc lại `/me` khi lần kiểm trước cách từ 60 giây | `SessionProvider.tsx:29, 384–393` |
| Hai tab báo nhau qua `BroadcastChannel` khi đăng nhập, đăng xuất, đổi người | `SessionProvider.tsx:372–382` |
| Ngôn ngữ của bản thường theo `me.locale` | `SessionProvider.tsx:119–126` |
| Mỗi ca e2e thật có CSDL mới, `adminSession` và người do `loginWithPermissions` tạo ở context riêng | `e2e/real/fixture.ts:708–724, 814–915` |
| Quyền mặc định của COORD: `customer.view, contact.manage, equipment.view, team.view, team.manage, audit.view`. TEAM_LEAD: `team.view`. ENG, CUSTOMER_SIGNER: không có | `apps/api/src/migrations/0004_seed_initial_roles.sql:10–24` |
| `GET /customers/:id/config` cần `customer.manage` | `customers.controller.ts:146–147` |
| `PUT /equipment/:id/contacts` cần `contact.manage`, không cần `equipment.manage` | `equipment.controller.ts:192–193` |
| `GET /equipment/:id/tickets` có thật, cần `equipment.view` | `equipment.controller.ts:212–213` |
| Nhật ký của máy, module, liên hệ máy lọc theo trạm **hiện tại** của máy | `M3/equipment-audit-scope.service.ts:14–34` |
| Xuất Excel: cột BIOS không bao giờ có, bốn cột giá chỉ có khi đủ `equipment.view_sensitive` | `m3-equipment/import-columns.ts:53–63`, `equipment-export.service.ts:73, 111–117` |
| Nhập máy: tiêu đề tệp bắt buộc có `Số seri (S/N)`, `Khách hàng`, `Trạm dịch vụ`. **Tạo máy mới** còn phải có giá trị ở `Loại thiết bị` | `import-columns.ts:12, 18, 22`, `equipment-import.service.ts:813–825` |
| Model `CM200` chưa có dòng, `I60XL` thuộc dòng `VTM` | `0011_seed_m3_equipment_catalog.sql:9, 25` |
| `PUT /equipment/:id` bắt buộc `base_version`; DTO máy có `version` | `schemas/equipment.ts:162–164, 225`, `equipment.service.ts:919` |
| `PUT /equipment/:id/contacts` bắt buộc `base_contact_ids`, so **tập liên hệ** lúc mở hộp với tập hiện tại, không dùng `version` của máy; lệch thì 409 `STALE_VERSION` | `schemas/equipment.ts:170–174`, `equipment.service.ts:1230`, `common/record-version.ts:25–35` |
| PUT bỏ khóa giá thì giữ, `null` thì xóa | `apps/api/test/m3/sensitive.e2e.test.ts:1476` |
| PUT giữ được mức SLA đã ngừng đang gắn, gán mới thì 422 | `equipment.service.ts:956–959`, `apps/api/test/m3/equipment.e2e.test.ts:993` |
| Nhập Excel để trống ô mức SLA, hoặc ghi đúng tên mức đã ngừng mà máy đang gắn: giữ mức, không báo lỗi. Gán mới mức đã ngừng: `SLA_LEVEL_INVALID` | `equipment-import.service.ts:724`, ca 14-E14 |
| `PUT /sla/calendars/:id`, `PUT /sla/holidays`: mỗi lần đổi sinh bản mới có `id` mới. So cả `id` lẫn `base_version` với bản mới nhất, lệch thì 409 `STALE_VERSION` | `calendars.service.ts`: `assertBaseIsLatest` (187, 490, 605) |
| `GET /audit` cần `audit.view`, `GET /equipment/export` và `GET /equipment/:id/log` cần `equipment.view`. TEAM_LEAD, ENG không có quyền nào trong số đó | `audit.controller.ts:43`, `equipment.controller.ts:98–99, 202–203`, `0004_seed_initial_roles.sql:10–24` |

##### 3.2. Chỗ lệch giữa kế hoạch và mã

| # | Kế hoạch viết | Mã thật | Cách xử lý |
|---|---|---|---|
| L1 | `routes/management.test.tsx` là tệp **được sửa** | Tệp **chưa tồn tại** | Task 15 tạo mới. Dự án `jsdom` nhận `src/**/*.test.tsx` (`vitest.config.ts:36`) |
| L2 | AD-06 thứ tự menu **60** | Mã đặt **55** (`routes/management/teams.tsx:24`) | Kiểm **thứ tự các mục**, không kiểm con số. Bảng route đã sửa thành 55 |
| L3 | Task 13 gọi `GET /equipment/:id/tickets` | `build-no-mock.test.ts:62` cấm mọi chuỗi `/tickets` trong bản thường, nên `test:build` **đỏ ngay ở Task 13** | Đã xử lý: nháp Task 13 đưa phép kiểm phân biệt vào PR 13B (ca 13-N1). Task 15 không làm lại, không gọi lại ngoài ca bản thường đang có |
| L4 | "Không có màn chỉ xem" trong bản thường | Mọi tệp dịch đều được gộp (`i18n/index.ts:7–11`), nên **chữ** của `samples.json` có trong bản thường | Kiểm theo **module** `/src/pages/samples/`, `/src/routes/samples.tsx` (đã có ở `build-no-mock.test.ts:179–193`), không kiểm theo chữ |
| L5 | "Đối chiếu hai bản build" | `e2e:real` dựng bằng `--mode e2e-real`, còn `test:build` dựng `production` | Hai chế độ chỉ khác `envDir` (`vite.config.ts:130`), `VITE_MOCK_API` đều là `'0'` (`:137`). Ghi rõ trong báo cáo, không coi là một bản |
| L6 | Đặc tả 3.3 cho TEAM_LEAD, ENG xem nhật ký và xuất dữ liệu trong phạm vi | Mục 8 AD-05 chỉ ghi ADMIN, COORD; dữ liệu gốc không cấp quyền | Kỳ vọng theo mục 8 và dữ liệu gốc, đúng QĐ-f. Đặc tả 3.3 đã sửa (#172) |

Bổ sung cho 3.1: đổi vai trò hoặc trạm của một người **không** kết thúc phiên; chỉ khóa và cấp lại mật khẩu mới kết thúc (`users.service.ts:1215–1216, 1314`). Nhờ vậy ca "giữ cùng user id, rút quyền" chạy được trên API thật.

#### 4. Phạm vi

**Phụ thuộc:** mọi task trước đã có trên `dev`. 15B sau 15A.
**Không đụng:** mã trong `src/` ngoài tệp kiểm thử, `apps/api/**`, `packages/**`, các spec và fixture của task khác, spec demo.

#### 5. Mã đã chốt

##### 5.1. `src/routes/management.test.tsx`

Bảng viết tay theo bảng route của kế hoạch. **Không** sinh từ `managementRoutes`.

```tsx
import { PERMISSIONS, type MeDto, type Permission } from '@vpm/shared';
import type { RouteObject } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import i18n from '../i18n';
import { getNavItems } from '../layout/nav-items';
import { accountRoutes } from './account';
import { authRoutes } from './auth';
import { managementRoutes, type ManagementRoute, type ManagementRouteAccess } from './management';
import { canEnter, isKnownRoute } from './route-access';

interface ExpectedScreen {
  code: string;
  path: string;
  /** Rỗng: màn không thuộc nhóm route quản trị. Nhiều quyền: chỉ cần có một. */
  anyOf: readonly Permission[];
  source: 'auth' | 'account' | 'management';
  titleKey: string;
  inMenu: boolean;
  vi: string;
  en: string;
}

const EXPECTED_SCREENS: readonly ExpectedScreen[] = [
  {
    code: 'AUTH-01',
    path: '/dang-nhap',
    anyOf: [],
    source: 'auth',
    titleKey: 'nav:login',
    inMenu: false,
    vi: 'Đăng nhập',
    en: 'Sign in',
  },
  {
    code: 'AUTH-02',
    path: '/tai-khoan',
    anyOf: [],
    source: 'account',
    titleKey: 'nav:account',
    inMenu: true,
    vi: 'Tài khoản',
    en: 'Account',
  },
  {
    code: 'AD-01',
    path: '/nguoi-dung',
    anyOf: ['user.manage', 'role.manage'],
    source: 'management',
    titleKey: 'nav:users',
    inMenu: true,
    vi: 'Người dùng',
    en: 'Users',
  },
  {
    code: 'AD-02',
    path: '/tram',
    anyOf: ['station.manage'],
    source: 'management',
    titleKey: 'nav:stations',
    inMenu: true,
    vi: 'Trạm dịch vụ',
    en: 'Service stations',
  },
  {
    code: 'AD-03',
    path: '/danh-muc',
    anyOf: ['catalog.manage'],
    source: 'management',
    titleKey: 'nav:catalog',
    inMenu: true,
    vi: 'Danh mục',
    en: 'Catalogs',
  },
  {
    code: 'AD-04',
    path: '/cau-hinh',
    anyOf: ['settings.manage'],
    source: 'management',
    titleKey: 'nav:settings',
    inMenu: true,
    vi: 'Cấu hình hệ thống',
    en: 'System settings',
  },
  {
    code: 'AD-05',
    path: '/nhat-ky',
    anyOf: ['audit.view'],
    source: 'management',
    titleKey: 'nav:audit',
    inMenu: true,
    vi: 'Nhật ký thao tác',
    en: 'Audit log',
  },
  {
    code: 'AD-06',
    path: '/nhom-ktv',
    anyOf: ['team.manage'],
    source: 'management',
    titleKey: 'nav:teams',
    inMenu: true,
    vi: 'Nhóm KTV',
    en: 'Technician teams',
  },
  {
    code: 'CU-01',
    path: '/khach-hang',
    anyOf: ['customer.view'],
    source: 'management',
    titleKey: 'nav:customers',
    inMenu: true,
    vi: 'Khách hàng',
    en: 'Customers',
  },
  {
    code: 'CU-02',
    path: '/khach-hang/:id',
    anyOf: ['customer.view'],
    source: 'management',
    titleKey: 'nav:customerDetail',
    inMenu: false,
    vi: 'Chi tiết khách hàng',
    en: 'Customer detail',
  },
  {
    code: 'EQ-01',
    path: '/thiet-bi',
    anyOf: ['equipment.view'],
    source: 'management',
    titleKey: 'nav:equipment',
    inMenu: true,
    vi: 'Thiết bị',
    en: 'Equipment',
  },
  {
    code: 'EQ-02',
    path: '/thiet-bi/:id',
    anyOf: ['equipment.view'],
    source: 'management',
    titleKey: 'nav:equipmentDetail',
    inMenu: false,
    vi: 'Chi tiết thiết bị',
    en: 'Equipment detail',
  },
  {
    code: 'EQ-03',
    path: '/thiet-bi/nhap',
    anyOf: ['equipment.manage'],
    source: 'management',
    titleKey: 'nav:equipmentImport',
    inMenu: true,
    vi: 'Nhập thiết bị',
    en: 'Import equipment',
  },
  {
    code: 'SLA-01',
    path: '/sla',
    anyOf: ['sla.manage'],
    source: 'management',
    titleKey: 'nav:sla',
    inMenu: true,
    vi: 'Mức SLA',
    en: 'SLA levels',
  },
  {
    code: 'SLA-02',
    path: '/lich-lam-viec',
    anyOf: ['sla.manage'],
    source: 'management',
    titleKey: 'nav:calendars',
    inMenu: true,
    vi: 'Lịch làm việc',
    en: 'Work calendars',
  },
];

/** Thứ tự menu của ADMIN, chép từ cột thứ tự của kế hoạch. */
const EXPECTED_MENU: readonly string[] = [
  '/khach-hang',
  '/thiet-bi',
  '/thiet-bi/nhap',
  '/nguoi-dung',
  '/tram',
  '/nhom-ktv',
  '/danh-muc',
  '/cau-hinh',
  '/sla',
  '/lich-lam-viec',
  '/nhat-ky',
  '/tai-khoan',
];

interface ActualRoutes {
  auth: readonly RouteObject[];
  account: readonly RouteObject[];
  management: readonly ManagementRoute[];
}

const REAL_ROUTES: ActualRoutes = {
  auth: authRoutes,
  account: accountRoutes,
  management: managementRoutes,
};

function accessOf(access: ManagementRouteAccess): string {
  return 'permission' in access ? access.permission : [...access.anyOfPermissions].sort().join('|');
}

function titleKeyOf(route: RouteObject): string | undefined {
  return (route.handle as { titleKey?: string } | undefined)?.titleKey;
}

/** Mỗi chỗ sai một dòng. Mảng rỗng nghĩa là khớp hết. */
function findMismatches(actual: ActualRoutes): string[] {
  const problems: string[] = [];
  for (const screen of EXPECTED_SCREENS) {
    if (screen.source !== 'management') {
      const found = actual[screen.source].filter((route) => route.path === screen.path);
      if (found.length !== 1) problems.push(`${screen.code}: số route ${found.length}`);
      else if (titleKeyOf(found[0]!) !== screen.titleKey)
        problems.push(`${screen.code}: sai tiêu đề`);
      continue;
    }
    const found = actual.management.filter((route) => route.path === screen.path);
    if (found.length !== 1) {
      problems.push(`${screen.code}: số route ${found.length}`);
      continue;
    }
    const route = found[0]!;
    if (accessOf(route.access) !== [...screen.anyOf].sort().join('|'))
      problems.push(`${screen.code}: sai quyền`);
    if (route.titleKey !== screen.titleKey) problems.push(`${screen.code}: sai tiêu đề`);
    if ((route.nav !== undefined) !== screen.inMenu) problems.push(`${screen.code}: sai mục menu`);
    if (route.nav && route.nav.labelKey !== screen.titleKey)
      problems.push(`${screen.code}: sai nhãn menu`);
  }
  // So theo cặp nhóm và đường dẫn: đường đã biết mà nằm sai nhóm cũng là thừa.
  const known = new Set(EXPECTED_SCREENS.map(({ source, path }) => `${source} ${path}`));
  for (const source of ['auth', 'account', 'management'] as const) {
    for (const { path } of actual[source]) {
      if (!known.has(`${source} ${path}`))
        problems.push(`Thừa route ${source} ${path ?? '(trống)'}`);
    }
  }
  const menu = getNavItems(actual.management).map((item) => item.path);
  if (menu.join(' ') !== EXPECTED_MENU.join(' ')) problems.push('Sai thứ tự menu');
  return problems;
}

/** Mã các màn có nhãn khác cột `vi`, `en`. `translate` là `i18n.getFixedT(locale)`. */
function findWrongLabels(translate: (locale: 'vi' | 'en', key: string) => string): string[] {
  return EXPECTED_SCREENS.flatMap((screen) =>
    (['vi', 'en'] as const)
      .filter((locale) => translate(locale, screen.titleKey) !== screen[locale])
      .map((locale) => `${screen.code} ${locale}`),
  );
}

function makeMe(permissions: readonly Permission[]): MeDto {
  return {
    id: 1,
    username: 'nguoi.thu',
    full_name: 'Người Thử',
    email: null,
    phone: null,
    locale: 'vi',
    must_change_password: false,
    roles: ['E2E_KHAC'],
    permissions: [...permissions],
    stations: { all: true, ids: [] },
    team_id: null,
    csrf_token: 'csrf',
  };
}

const concrete = (path: string): string => path.replace(':id', '1');

const withManagement = (
  change: (route: ManagementRoute) => ManagementRoute | null,
): ActualRoutes => ({
  ...REAL_ROUTES,
  management: managementRoutes.flatMap((route) => change(route) ?? []),
});

describe('15 màn GĐ1: route, quyền, menu', () => {
  beforeEach(() => vi.stubEnv('VITE_MOCK_API', '0'));
  afterEach(() => vi.unstubAllEnvs());

  it('R1: route thật khớp bảng viết tay', () => {
    expect(findMismatches(REAL_ROUTES)).toEqual([]);
  });

  it.each([
    [
      'R2: thiếu route',
      withManagement((route) => (route.path === '/nhat-ky' ? null : route)),
      ['AD-05: số route 0', 'Sai thứ tự menu'],
    ],
    [
      'R3: sai quyền',
      withManagement((route) =>
        route.path === '/cau-hinh' ? { ...route, access: { permission: 'catalog.manage' } } : route,
      ),
      ['AD-04: sai quyền'],
    ],
    [
      'R4: thiếu một quyền trong nhóm',
      withManagement((route) =>
        route.path === '/nguoi-dung' ? { ...route, access: { permission: 'user.manage' } } : route,
      ),
      ['AD-01: sai quyền'],
    ],
    [
      'R5: thừa route',
      { ...REAL_ROUTES, auth: [...authRoutes, { path: '/bao-cao' }, { path: '/nguoi-dung' }] },
      ['Thừa route auth /bao-cao', 'Thừa route auth /nguoi-dung'],
    ],
    [
      'R6: sai thứ tự menu',
      withManagement((route) =>
        route.path === '/tram' && route.nav
          ? { ...route, nav: { ...route.nav, order: 56 } }
          : route,
      ),
      ['Sai thứ tự menu'],
    ],
    [
      'R7: màn chi tiết lọt vào menu',
      withManagement((route) =>
        route.path === '/thiet-bi/:id'
          ? { ...route, nav: managementRoutes.find(({ path }) => path === '/thiet-bi')!.nav! }
          : route,
      ),
      ['EQ-02: sai mục menu', 'EQ-02: sai nhãn menu', 'Sai thứ tự menu'],
    ],
  ] as const)('%s thì bị bắt', (_name, actual, problems) => {
    expect(findMismatches(actual)).toEqual(problems);
  });

  it.each(EXPECTED_SCREENS.filter(({ source }) => source === 'management'))(
    'R8: $code chỉ mở cho người có quyền cần thiết',
    ({ path, anyOf }) => {
      for (const permission of anyOf) {
        expect(canEnter(concrete(path), makeMe([permission]), managementRoutes)).toBe(true);
      }
      const others = PERMISSIONS.filter((item) => !anyOf.includes(item));
      expect(canEnter(concrete(path), makeMe(others), managementRoutes)).toBe(false);
    },
  );

  it('R9: nhãn vi, en đúng bảng, dùng nhầm khóa thì bị bắt', () => {
    const translate = (locale: 'vi' | 'en', key: string): string => i18n.getFixedT(locale)(key);
    expect(findWrongLabels(translate)).toEqual([]);
    expect(
      findWrongLabels((locale, key) => translate(locale, key === 'nav:users' ? 'nav:teams' : key)),
    ).toEqual(['AD-01 vi', 'AD-01 en']);
  });

  it('R10: id sai và đường /moi không phải route', () => {
    for (const base of ['/khach-hang', '/thiet-bi']) {
      for (const id of ['moi', '0', '-1', '01', '1.5', 'abc', '2147483648']) {
        expect(isKnownRoute(`${base}/${id}`, managementRoutes), `${base}/${id}`).toBe(false);
      }
      expect(isKnownRoute(`${base}/2147483647`, managementRoutes)).toBe(true);
    }
  });

  it('R11: route tĩnh thắng route :id, kể cả khi đứng sau', () => {
    const find = (path: string) => managementRoutes.find((route) => route.path === path)!;
    const onlyView = makeMe(['equipment.view']);
    expect(canEnter('/thiet-bi/nhap', onlyView, managementRoutes)).toBe(false);
    // Đường tĩnh là số thì cả hai mẫu cùng khớp, nên chỉ còn luật ưu tiên quyết định.
    const routes = [find('/thiet-bi/:id'), { ...find('/thiet-bi/nhap'), path: '/thiet-bi/1' }];
    expect(canEnter('/thiet-bi/1', onlyView, routes)).toBe(false);
    expect(canEnter('/thiet-bi/1', makeMe(['equipment.manage']), routes)).toBe(true);
    expect(canEnter('/thiet-bi/2', onlyView, routes)).toBe(true);
  });
});
```

##### 5.2. `test/build-no-mock.test.ts`

**Phép kiểm `/tickets`** đã có từ 13B: hàm `findTicketApiMatches(dir)` trong chính tệp này, chỉ cho `` `/equipment/${…}/tickets` `` viết liền trong một template literal. Ca bản thường đã gọi hàm này. Ca 13-N1 đã bắt tám mẫu sai, gồm cả `/tickets/export`. Task 15 **không** sửa hàm, không thêm mẫu, không thêm ca.

**Chuỗi cấm thêm vào `FORBIDDEN_STRINGS`:** `mockServiceWorker`, `ktv.mb1`, `ktv.mb2`, `anh-2.webp`, `anh-3.webp`, `anh-4.webp`, `/ticket/moi`. Đã quét ngày 25/12: bản thường không có chuỗi nào, bản demo có đủ cả bảy. Sáu chuỗi đầu chỉ có trong `src/mock/**` và tệp kiểm thử. Chuỗi `/ticket/moi` cũng nằm ở `getDemoRouteRules` (`route-access.ts`) và trình đóng gói bỏ nhánh đó ở bản thường. Sau này đỏ thì báo trưởng nhóm, không sửa `route-access.ts`.

**Module phải có trong bản thường** (chống trường hợp quét một bản build rỗng):

```ts
const REQUIRED_ROUTE_MODULES = [
  '/src/routes/management/audit.tsx',
  '/src/routes/management/customers.tsx',
  '/src/routes/management/equipment.tsx',
  '/src/routes/management/equipment-detail.tsx',
  '/src/routes/management/excel.tsx',
  '/src/routes/management/settings.tsx',
  '/src/routes/management/sla.tsx',
  '/src/routes/management/teams.tsx',
  '/src/routes/management/users.tsx',
] as const;

function findMissingModules(moduleIds: readonly string[]): string[] {
  return REQUIRED_ROUTE_MODULES.filter((id) => !moduleIds.some((item) => item.endsWith(id)));
}
```

Trong ca kiểm module (dòng 145–201), `expect(findMissingModules(bundledModules.map((m) => m.id))).toEqual([])`.

**Chuỗi còn hiệu lực:** một chuỗi cấm mà bản demo cũng không có thì phép kiểm không còn bắt được gì.

```ts
const LIVE_IN_DEMO = [
  '__mock', 'vpm-mock-db', 'dieuphoi.mb', 'nganhang.a', 'ktv.mb1', 'ktv.mb2',
  'anh-1.webp', 'anh-2.webp', 'anh-3.webp', 'anh-4.webp', '/hop-thu', '/emails',
  '/reports/tickets', 'ktv-bottom-nav', 'mockServiceWorker', '/ticket/moi',
] as const;
```

Trong ca bản demo (dòng 228–255): tập `token` khác nhau của `findForbiddenByteMatches(demoOutDir)` phải chứa mọi chuỗi của `LIVE_IN_DEMO`. Không kiểm `/tickets` ở đây: `/reports/tickets` cũng làm phép đếm lớn hơn 0 nên không chứng minh được gì, còn hiệu lực của `findTicketApiMatches` đã do tám mẫu của 13-N1 giữ.

##### 5.3. `e2e/real/gd1.fixture.ts`

```ts
import type { Page as PwPage, Request } from '@playwright/test';
import type { AuditLogDto, Page, Permission, UpdateUserInput } from '@vpm/shared';
import { expectSafe } from '../helpers';
import { expect, readJson, type RealSession } from './fixture';
import type { ApiCallFn } from './teams.fixture';
import {
  clickSafely,
  expectEventually,
  expectPath,
  getUserViaApi,
  listRolesViaApi,
  putBodyOf,
  safely,
} from './users.fixture';

export interface ApiEvent {
  method: string;
  path: string;
  /** `null`: chưa có phản hồi. */
  status: number | null;
  /** `finished`: đã nhận hết thân. `failed`: bị hủy hoặc lỗi mạng, kể cả sau khi có mã trả về. */
  end: 'pending' | 'finished' | 'failed';
}

export interface ApiTrace {
  events: () => ApiEvent[];
  clear: () => void;
}

/** Ghi phương thức, đường dẫn và mã trả về. Bỏ query, không đọc thân. */
export function traceApi(page: PwPage): ApiTrace {
  let events = new Map<Request, ApiEvent>();
  page.on('request', (req) => {
    const { pathname } = new URL(req.url());
    if (pathname.startsWith('/api/v1/')) {
      const path = pathname.slice('/api/v1'.length);
      events.set(req, { method: req.method(), path, status: null, end: 'pending' });
    }
  });
  page.on('response', (res) => {
    const event = events.get(res.request());
    if (event) {
      event.status = res.status();
    }
  });
  page.on('requestfinished', (req) => {
    const event = events.get(req);
    if (event) event.end = 'finished';
  });
  page.on('requestfailed', (req) => {
    const event = events.get(req);
    if (event) event.end = 'failed';
  });
  return {
    events: () => [...events.values()].map((event) => ({ ...event })),
    clear: () => {
      events = new Map();
    },
  };
}

/** GET đã trả 200 và trang đã nhận hết thân. */
export const isGetOk = ({ method, status, end }: ApiEvent): boolean =>
  method === 'GET' && status === 200 && end === 'finished';

/** Một yêu cầu được gửi (`status` là `null`) hoặc một phản hồi vừa tới. `id` nhận ra yêu cầu. */
export interface NetStep<T> {
  id: T;
  method: string;
  path: string;
  status: number | null;
}

/** Yêu cầu GET `/me` đầu tiên được GỬI sau khi `denied` nhận 403. Gửi trước mà về sau thì bỏ. */
export function firstMeAfterDenied<T>(
  steps: readonly NetStep<T>[],
  denied: { method: string; path: string },
): { denied: T | null; me: T | null } {
  const at = steps.findIndex(
    ({ method, path, status }) =>
      status === 403 && method === denied.method && path === denied.path,
  );
  if (at < 0) return { denied: null, me: null };
  const me = steps
    .slice(at + 1)
    .find(({ method, path, status }) => status === null && method === 'GET' && path === '/me');
  return { denied: steps[at]!.id, me: me?.id ?? null };
}

/** `:id` khớp một số nguyên dương, `*` khớp đúng một đoạn, còn lại so đúng chữ. */
export function matchesApi(pattern: string, path: string): boolean {
  const want = pattern.split('/');
  const got = path.split('/');
  return (
    want.length === got.length &&
    want.every((part, i) =>
      part === ':id' ? /^[1-9]\d*$/.test(got[i]!) : part === '*' ? got[i] !== '' : part === got[i],
    )
  );
}

export async function expectMenu(
  page: PwPage,
  labels: readonly string[],
  label: string,
): Promise<void> {
  await expectEventually(async () => {
    const links = await page.locator('nav').getByRole('link').allInnerTexts();
    return links.map((text) => text.trim()).join('|') === labels.join('|');
  }, `${label}: sai menu`);
}

export async function expectTabTitle(page: PwPage, prefix: string, label: string): Promise<void> {
  await expectEventually(
    async () => (await page.title()) === `${prefix} – VPM Service`,
    `${label}: sai tiêu đề tab`,
  );
}

export type HeldOutcome = 'delivered' | 'cancelled' | 'error';

/** Chỉ tính là trang tự hủy khi trình duyệt báo hủy và helper không tự hủy. */
export const failedOutcome = (
  errorText: string | undefined,
  helperAborted: boolean,
): HeldOutcome => (!helperAborted && errorText === 'net::ERR_ABORTED' ? 'cancelled' : 'error');

export interface HeldGet<T> {
  /** Thân phản hồi 200 của máy chủ thật, trang chưa nhận. */
  received: Promise<T>;
  /** Kết cục tới lúc này. `null`: vẫn đang giữ. */
  outcome: () => HeldOutcome | null;
  /** Thả phản hồi rồi chờ kết cục. */
  release: () => Promise<HeldOutcome>;
}

/** Giữ phản hồi THẬT của GET kế tiếp tới đúng `apiPath`. Gọi trước thao tác làm phát GET. */
export async function holdNextGet<T>(page: PwPage, apiPath: string): Promise<HeldGet<T>> {
  const received = Promise.withResolvers<T>();
  const gate = Promise.withResolvers<void>();
  let held: Request | null = null;
  let helperAborted = false;
  let outcome: HeldOutcome | null = null;
  received.promise.catch(() => undefined);
  page.on('requestfinished', (req) => {
    if (req === held) outcome ??= 'delivered';
  });
  page.on('requestfailed', (req) => {
    if (req === held) outcome ??= failedOutcome(req.failure()?.errorText, helperAborted);
  });
  await page.route(
    (url) => url.pathname === `/api/v1${apiPath}`,
    async (route) => {
      if (held !== null || route.request().method() !== 'GET') {
        await route.fallback();
        return;
      }
      held = route.request();
      try {
        const response = await route.fetch();
        if (response.status() !== 200) throw new Error();
        received.resolve(await readJson<T>(response, 'GET đang giữ'));
        await gate.promise;
        if (outcome === null) await route.fulfill({ response });
      } catch {
        received.reject(new Error('Phản hồi được giữ phải là 200 từ máy chủ thật'));
        helperAborted = true;
        await route.abort().catch(() => undefined);
        outcome ??= 'error';
      }
    },
  );
  return {
    received: received.promise,
    outcome: () => outcome,
    release: async () => {
      gate.resolve();
      await expectEventually(
        () => Promise.resolve(outcome !== null),
        'Phản hồi được giữ phải tới trang hoặc bị trang hủy',
      );
      return outcome!;
    },
  };
}

/** Phải gọi `page.clock.install()` trước lần `goto` đầu tiên. Mốc kiểm lại phiên là 60 giây. */
export async function returnToTab(page: PwPage, afterMs: number): Promise<void> {
  await page.clock.fastForward(afterMs);
  await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
}

export async function signOutFromHeader(page: PwPage): Promise<void> {
  await clickSafely(
    page.getByTestId('app-header').getByRole('button', { name: 'Đăng xuất', exact: true }),
    'Đăng xuất',
  );
  await expectPath(page, '/dang-nhap');
}

/** ADMIN sửa người dùng, chỉ đổi phần trong `patch`. */
export async function patchUserViaApi(
  apiCall: ApiCallFn,
  adminSession: RealSession,
  userId: number,
  patch: Partial<UpdateUserInput>,
): Promise<void> {
  const before = await safely(
    () => getUserViaApi(apiCall, adminSession, userId),
    'Không đọc được người dùng cần sửa',
  );
  const res = await apiCall(adminSession, 'PUT', `/users/${userId}`, {
    data: putBodyOf(before, patch),
  });
  expect(res.status(), 'PUT /users/:id phải trả 200').toBe(200);
}

/** ADMIN thay bộ quyền của một vai trò tự tạo. */
export async function setRolePermissionsViaApi(
  apiCall: ApiCallFn,
  adminSession: RealSession,
  roleCode: string,
  permissions: readonly Permission[],
): Promise<void> {
  const roles = await safely(
    () => listRolesViaApi(apiCall, adminSession),
    'Không đọc được danh sách vai trò',
  );
  const role = roles.find((item) => item.code === roleCode);
  if (role === undefined) {
    throw new Error('Không tìm thấy vai trò cần sửa');
  }
  const res = await apiCall(adminSession, 'PUT', `/roles/${role.id}`, {
    data: {
      name_vi: role.name_vi,
      name_en: role.name_en,
      permissions: [...permissions],
      base_version: role.version,
    },
  });
  expect(res.status(), 'PUT /roles/:id phải trả 200').toBe(200);
}

/** Lọc AD-05 theo thực thể và mã đối tượng, chờ đúng GET đó, rồi trả tổng mà màn đang hiện. */
export async function filterAuditOnScreen(
  page: PwPage,
  entity: { code: string; label: string },
  entityId: number,
): Promise<number> {
  await safely(async () => {
    await page.getByRole('combobox', { name: 'Thực thể', exact: true }).click();
    await page.getByRole('option', { name: entity.label, exact: true }).click();
    await page.getByLabel('Mã đối tượng', { exact: true }).fill(String(entityId));
  }, 'Không điền được bộ lọc nhật ký');
  const [response] = await safely(
    () =>
      Promise.all([
        page.waitForResponse((res) => {
          const { pathname, searchParams } = new URL(res.url());
          return (
            pathname === '/api/v1/audit' &&
            searchParams.get('entity') === entity.code &&
            searchParams.get('entity_id') === String(entityId)
          );
        }),
        page.getByRole('button', { name: 'Lọc', exact: true }).click(),
      ]),
    'Màn phải gửi GET /audit đúng bộ lọc',
  );
  expect(response.status(), 'GET /audit của màn phải trả 200').toBe(200);
  const { total } = await safely(
    async () => (await response.json()) as Page<AuditLogDto>,
    'Không đọc được nhật ký',
  );
  await expectEventually(
    async () =>
      (await page.getByTestId('audit-table-total').textContent())?.trim() ===
      `Tổng ${total} bản ghi`,
    'Tổng trên màn nhật ký phải khớp phản hồi',
  );
  return total;
}

/** Không chuỗi nào còn trong trang (kể cả giá trị ô nhập), kho trình duyệt, URL hay lịch sử. */
export async function expectNoTrace(
  page: PwPage,
  needles: readonly string[],
  label: string,
): Promise<void> {
  const kept = await safely(
    () =>
      page.evaluate(
        (items) => {
          const places = [
            document.documentElement.outerHTML,
            ...Array.from(
              document.querySelectorAll('input, textarea'),
              (el) => (el as HTMLInputElement | HTMLTextAreaElement).value,
            ),
            JSON.stringify({ ...localStorage }),
            JSON.stringify({ ...sessionStorage }),
            window.location.href,
            JSON.stringify(window.history.state),
          ];
          return items.some((item) => places.some((place) => place.includes(item)));
        },
        [...needles],
      ),
    'Không đọc được trang',
  );
  expectSafe(!kept, label);
}
```

`signOutFromHeader`, `filterAuditOnScreen` và `patchUserViaApi` cũng dùng ở Q1 khi cần. Mọi hàm khác lấy từ fixture đang có: đăng nhập trên trang đang mở là `signInOnOpenPage`, dựng người đã đổi mật khẩu là `createReadyUser` (`equipment.fixture.ts`), đổi ngôn ngữ là `setLocaleViaApi` (`sla.fixture.ts`), nhật ký của một bản ghi là `listAuditForRecord` (`sla.fixture.ts`).

##### 5.4. `e2e/real/phan-quyen-gd1.spec.ts`, trọn tệp

Bảng `SCREENS` và bốn `RoleView` là **kỳ vọng viết tay**, đã đo trên trình duyệt với cả bốn vai. Chép nguyên tệp, chỉ sửa khi `dev` đã đổi so với `0edc4fa`.

```ts
import type { Browser, Locator, Page as PwPage, Request, Response } from '@playwright/test';
import type { EquipmentListItemDto, MeDto, Page, Permission } from '@vpm/shared';
import { expectExactIdSet, expectSafe } from '../helpers';
import {
  createBranch,
  createCustomer,
  expectForbidden,
  isWrite,
  openCustomersPage,
  openDialogBy,
  readCustomersTotal,
  saveAndClose,
} from './customers.fixture';
import { getEquipmentViaApi, openEquipmentDetail } from './equipment-detail.fixture';
import {
  createEquipmentViaApi,
  createReadyUser,
  readEquipmentRowIds,
  readEquipmentTotal,
  signInOnOpenPage,
} from './equipment.fixture';
import { checkButton, readCountsViaApi } from './excel.fixture';
import { expect, readJson, type RealSession, test, WEB_ORIGIN } from './fixture';
import {
  type ApiTrace,
  expectMenu,
  expectNoTrace,
  expectTabTitle,
  failedOutcome,
  firstMeAfterDenied,
  holdNextGet,
  isGetOk,
  matchesApi,
  type NetStep,
  patchUserViaApi,
  returnToTab,
  setRolePermissionsViaApi,
  signOutFromHeader,
  traceApi,
} from './gd1.fixture';
import { calendarRow, listAuditForRecord, setLocaleViaApi } from './sla.fixture';
import {
  type ApiCallFn,
  createAndLoginRoleUser,
  createFourLevelStationTree,
  createTeamViaApi,
  type CreateTestUserInput,
  createUserViaApi,
  type LoginSessionFn,
} from './teams.fixture';
import {
  blankPages,
  clickSafely,
  closeSafely,
  expectCount,
  expectEventually,
  expectPath,
  expectState,
  expectText,
  fillField,
  safely,
  uniqueSuffix,
} from './users.fixture';

type Locale = 'vi' | 'en';
const NO_ACCESS = { vi: 'Không có quyền', en: 'Access denied' } as const;
const NOT_FOUND = { vi: 'Không tìm thấy trang', en: 'Page not found' } as const;

interface ScreenData {
  customerId: number;
  customerName: string;
  branchId: number;
  equipmentId: number;
  serialNo: string;
}

interface ScreenContract {
  code: string;
  path: (d: ScreenData) => string;
  tab: Record<Locale, string>;
  heading: Record<Locale, string> | ((d: ScreenData) => string);
  /** AD-03, AD-04 đang dùng cấp 2 (ghi ở #147), các màn khác cấp 1. */
  headingLevel?: 2;
  /** Phần tử chỉ có khi dữ liệu của màn đã về. */
  ready: (page: PwPage, d: ScreenData) => Locator;
  /** GET phải phát ra và trả 200. `:id` được thay bằng id của bản ghi đang mở. */
  must: readonly string[];
  /** GET tham chiếu được phép, cũng phải trả 200. */
  mayRead: readonly string[];
}

const ALWAYS: readonly string[] = ['/me', '/me/preferences'];
const byTestId = (id: string) => (page: PwPage) => page.getByTestId(id);

const SCREENS: readonly ScreenContract[] = [
  {
    code: 'AUTH-02',
    path: () => '/tai-khoan',
    tab: { vi: 'Tài khoản', en: 'Account' },
    heading: { vi: 'Tài khoản', en: 'Account' },
    ready: (page) =>
      page.getByRole('heading', { level: 2, name: /^(Thông tin cá nhân|Personal profile)$/ }),
    must: [],
    mayRead: [],
  },
  {
    code: 'AD-01',
    path: () => '/nguoi-dung',
    tab: { vi: 'Người dùng', en: 'Users' },
    heading: { vi: 'Người dùng và vai trò', en: 'Users and roles' },
    ready: byTestId('users-total'),
    must: ['/users'],
    mayRead: ['/roles', '/stations', '/teams'],
  },
  {
    code: 'AD-02',
    path: () => '/tram',
    tab: { vi: 'Trạm dịch vụ', en: 'Service stations' },
    heading: { vi: 'Trạm dịch vụ', en: 'Service stations' },
    ready: byTestId('stations-total'),
    must: ['/stations'],
    mayRead: [],
  },
  {
    code: 'AD-03',
    path: () => '/danh-muc',
    tab: { vi: 'Danh mục', en: 'Catalogs' },
    heading: { vi: 'Danh mục hệ thống', en: 'System catalogs' },
    headingLevel: 2,
    ready: (page) => page.locator('[data-catalog-row]').first(),
    must: ['/catalog/*'],
    mayRead: [],
  },
  {
    code: 'AD-04',
    path: () => '/cau-hinh',
    tab: { vi: 'Cấu hình hệ thống', en: 'System settings' },
    heading: { vi: 'Cấu hình hệ thống', en: 'System settings' },
    headingLevel: 2,
    ready: byTestId('timezone-readonly-note'),
    must: ['/settings'],
    mayRead: [],
  },
  {
    code: 'AD-05',
    path: () => '/nhat-ky',
    tab: { vi: 'Nhật ký thao tác', en: 'Audit log' },
    heading: { vi: 'Nhật ký thao tác', en: 'Audit log' },
    ready: byTestId('audit-table-total'),
    must: ['/audit'],
    mayRead: [],
  },
  {
    code: 'AD-06',
    path: () => '/nhom-ktv',
    tab: { vi: 'Nhóm KTV', en: 'Technician teams' },
    heading: { vi: 'Nhóm KTV', en: 'Technician teams' },
    ready: byTestId('teams-total'),
    must: ['/teams'],
    mayRead: ['/stations'],
  },
  {
    code: 'CU-01',
    path: () => '/khach-hang',
    tab: { vi: 'Khách hàng', en: 'Customers' },
    heading: { vi: 'Khách hàng', en: 'Customers' },
    ready: (page, d) => page.getByTestId(`customer-row-${d.customerId}`),
    must: ['/customers'],
    mayRead: [],
  },
  {
    code: 'CU-02',
    path: (d) => `/khach-hang/${d.customerId}`,
    tab: { vi: 'Chi tiết khách hàng', en: 'Customer detail' },
    heading: (d) => d.customerName,
    ready: (page, d) => page.getByTestId(`branch-row-${d.branchId}`),
    must: [
      '/customers/:id',
      '/customers/:id/branches',
      '/customers/:id/contacts',
      '/customers/:id/config',
    ],
    mayRead: ['/catalog/*'],
  },
  {
    code: 'EQ-01',
    path: () => '/thiet-bi',
    tab: { vi: 'Thiết bị', en: 'Equipment' },
    heading: { vi: 'Thiết bị', en: 'Equipment' },
    ready: (page, d) => page.getByTestId(`equipment-row-${d.equipmentId}`),
    must: ['/equipment'],
    mayRead: ['/catalog/*', '/stations', '/customers', '/sla/levels'],
  },
  {
    code: 'EQ-02',
    path: (d) => `/thiet-bi/${d.equipmentId}`,
    tab: { vi: 'Chi tiết thiết bị', en: 'Equipment detail' },
    heading: (d) => d.serialNo,
    ready: byTestId('equipment-basic'),
    must: [
      '/equipment/:id',
      '/equipment/:id/modules',
      '/equipment/:id/tickets',
      '/equipment/:id/log',
    ],
    mayRead: ['/catalog/*'],
  },
  {
    code: 'EQ-03',
    path: () => '/thiet-bi/nhap',
    tab: { vi: 'Nhập thiết bị', en: 'Import equipment' },
    heading: { vi: 'Nhập thiết bị', en: 'Import equipment' },
    ready: checkButton,
    must: [],
    mayRead: [],
  },
  {
    code: 'SLA-01',
    path: () => '/sla',
    tab: { vi: 'Mức SLA', en: 'SLA levels' },
    heading: { vi: 'Mức SLA và cấu hình khách hàng', en: 'SLA levels and customer config' },
    ready: byTestId('sla-levels-count'),
    must: ['/sla/levels'],
    mayRead: ['/customers'],
  },
  {
    code: 'SLA-02',
    path: () => '/lich-lam-viec',
    tab: { vi: 'Lịch làm việc', en: 'Work calendars' },
    heading: { vi: 'Lịch làm việc và ngày lễ', en: 'Work calendars and holidays' },
    ready: (page) => calendarRow(page, { customer_id: null, station_id: null }),
    must: ['/sla/calendars'],
    mayRead: ['/stations'],
  },
];

type Override = Partial<Pick<ScreenContract, 'must' | 'mayRead' | 'ready'>>;

interface RoleView {
  menu: Record<Locale, readonly string[]>;
  /** Màn mở được. `{}`: đúng bảng chung. Có khóa thì khóa đó thay bảng chung. */
  open: Readonly<Record<string, Override>>;
}

const CU02_WITHOUT_CONFIG: Override = {
  must: ['/customers/:id', '/customers/:id/branches', '/customers/:id/contacts'],
};

const ADMIN_VIEW: RoleView = {
  menu: {
    vi: [
      'Khách hàng',
      'Thiết bị',
      'Nhập thiết bị',
      'Người dùng',
      'Trạm dịch vụ',
      'Nhóm KTV',
      'Danh mục',
      'Cấu hình hệ thống',
      'Mức SLA',
      'Lịch làm việc',
      'Nhật ký thao tác',
      'Tài khoản',
    ],
    en: [
      'Customers',
      'Equipment',
      'Import equipment',
      'Users',
      'Service stations',
      'Technician teams',
      'Catalogs',
      'System settings',
      'SLA levels',
      'Work calendars',
      'Audit log',
      'Account',
    ],
  },
  open: Object.fromEntries(SCREENS.map(({ code }) => [code, {}])),
};

const COORD_VIEW: RoleView = {
  menu: {
    vi: ['Khách hàng', 'Thiết bị', 'Nhóm KTV', 'Nhật ký thao tác', 'Tài khoản'],
    en: ['Customers', 'Equipment', 'Technician teams', 'Audit log', 'Account'],
  },
  open: {
    'AUTH-02': {},
    'AD-05': {},
    'AD-06': {},
    'CU-01': {},
    'CU-02': CU02_WITHOUT_CONFIG,
    'EQ-01': { mayRead: ['/catalog/*', '/stations', '/customers'] },
    'EQ-02': {},
  },
};

const ACCOUNT_ONLY_VIEW: RoleView = {
  menu: { vi: ['Tài khoản'], en: ['Account'] },
  open: { 'AUTH-02': {} },
};

const CUSTOM_PERMISSIONS: readonly Permission[] = ['role.manage', 'customer.view', 'sla.manage'];
const CUSTOM_VIEW: RoleView = {
  menu: {
    vi: ['Khách hàng', 'Người dùng', 'Mức SLA', 'Lịch làm việc', 'Tài khoản'],
    en: ['Customers', 'Users', 'SLA levels', 'Work calendars', 'Account'],
  },
  open: {
    'AUTH-02': {},
    'AD-01': { must: ['/roles'], mayRead: [], ready: byTestId('roles-total') },
    'CU-01': {},
    'CU-02': CU02_WITHOUT_CONFIG,
    'SLA-01': {},
    'SLA-02': {},
  },
};

/** Chỉ in mẫu viết sẵn: đường lạ có thể mang tên hay S/N, không được vào log. */
const describePath = (path: string): string =>
  [...ALWAYS, ...SCREENS.flatMap(({ must, mayRead }) => [...must, ...mayRead])].find((item) =>
    matchesApi(item, path),
  ) ?? 'đường lạ';

/** Mỗi chỗ sai một dòng: GET thiếu, GET thừa, GET không trọn vẹn 200, yêu cầu ghi. */
function findTraceProblems(
  events: ReturnType<ApiTrace['events']>,
  screen: Pick<ScreenContract, 'must' | 'mayRead'>,
  openId: number | null,
): string[] {
  const exact = (item: string) => item.replace(':id', String(openId));
  const allowed = [...ALWAYS, ...screen.must.map(exact), ...screen.mayRead];
  const problems: string[] = [];
  for (const event of events) {
    const shown = describePath(event.path);
    if (event.method !== 'GET') problems.push(`ghi ở ${shown}`);
    else if (!allowed.some((item) => matchesApi(item, event.path))) problems.push(`thừa ${shown}`);
    else if (!isGetOk(event))
      problems.push(`${event.status ?? 'chưa có mã'}, ${event.end} ở ${shown}`);
  }
  for (const item of screen.must) {
    if (!events.some((event) => isGetOk(event) && matchesApi(exact(item), event.path))) {
      problems.push(`thiếu ${item}`);
    }
  }
  return problems;
}

async function checkScreen(
  page: PwPage,
  trace: ApiTrace,
  screen: ScreenContract,
  d: ScreenData,
  locale: Locale,
): Promise<void> {
  const path = screen.path(d);
  const last = Number(path.split('/').at(-1));
  trace.clear();
  await page.goto(path);
  await expectTabTitle(page, screen.tab[locale], screen.code);
  const heading = typeof screen.heading === 'function' ? screen.heading(d) : screen.heading[locale];
  await expectText(
    page.getByRole('heading', { level: screen.headingLevel ?? 1 }).first(),
    heading,
    screen.code,
  );
  // Không thấy dữ liệu thì vẫn so tập GET, để lỗi nêu đúng yêu cầu nào chưa về.
  const shown = await expectState(screen.ready(page, d), 'visible', screen.code).then(
    () => true,
    () => false,
  );
  if (shown) await page.waitForLoadState('networkidle');
  const problems = findTraceProblems(trace.events(), screen, Number.isInteger(last) ? last : null);
  expect(
    shown ? problems : ['chưa thấy dữ liệu của màn', ...problems],
    `${screen.code}: dữ liệu và yêu cầu của màn`,
  ).toEqual([]);
}

/** Trang báo lỗi: đúng tiêu đề, có đọc phiên và không gọi gì khác. */
async function checkMessagePage(
  page: PwPage,
  trace: ApiTrace,
  path: string,
  title: string,
): Promise<void> {
  trace.clear();
  await page.goto(path);
  await expectText(page.getByRole('heading', { level: 1 }), title, 'Trang báo lỗi');
  await expectTabTitle(page, title, 'Trang báo lỗi');
  await page.waitForLoadState('networkidle');
  const events = trace.events();
  expectSafe(
    events.length > 0 && events.every((event) => isGetOk(event) && event.path === '/me'),
    'Trang báo lỗi chỉ được GET /me và phải thành công',
  );
}

async function checkRole(
  session: RealSession,
  view: RoleView,
  data: ScreenData,
  apiCall: ApiCallFn,
  withLiveServers: <T>(action: () => Promise<T>) => Promise<T>,
): Promise<void> {
  for (const locale of ['vi', 'en'] as const) {
    await setLocaleViaApi(apiCall, session, locale);
    const page = await session.context.newPage();
    const trace = traceApi(page);
    for (const screen of SCREENS) {
      await test.step(`${screen.code} ${locale}`, async () => {
        const override = view.open[screen.code];
        await withLiveServers(() =>
          override === undefined
            ? checkMessagePage(page, trace, screen.path(data), NO_ACCESS[locale])
            : checkScreen(page, trace, { ...screen, ...override }, data, locale),
        );
      });
    }
    await expectMenu(page, view.menu[locale], `Menu ${locale}`);
    await page.close();
  }
}

/** Bọc helper cũ để lỗi dựng người không in tên đăng nhập. */
const loginAs = (
  browser: Browser,
  apiCall: ApiCallFn,
  loginSession: LoginSessionFn,
  adminSession: RealSession,
  input: Omit<CreateTestUserInput, 'full_name' | 'all_stations'>,
) =>
  safely(
    () =>
      createAndLoginRoleUser(browser, apiCall, loginSession, adminSession, {
        full_name: 'Người Dùng Thử',
        all_stations: false,
        ...input,
      }),
    'Không dựng được người dùng của vai',
  );

async function readOwnMe(response: Response | null, userId: number): Promise<MeDto> {
  if (response === null) throw new Error('GET /me phải có phản hồi');
  expect(response.status(), 'GET /me phải trả 200').toBe(200);
  const me = await readJson<MeDto>(response, 'GET /me');
  expectSafe(me.id === userId, 'Phải vẫn là cùng một người');
  return me;
}

/** Làm `action` rồi trả GET `/me` kế tiếp. Bị 403 thì dùng `readMeAfterDenied`. */
async function readNextMe(
  page: PwPage,
  userId: number,
  action: () => Promise<unknown>,
): Promise<MeDto> {
  const [response] = await Promise.all([
    safely(
      () =>
        page.waitForResponse(
          (res) => res.request().method() === 'GET' && new URL(res.url()).pathname === '/api/v1/me',
          { timeout: 10_000 },
        ),
      'Trang phải đọc lại phiên',
    ),
    action(),
  ]);
  return readOwnMe(response, userId);
}

/**
 * Làm `action`, chờ đúng yêu cầu `denied` nhận 403 `FORBIDDEN`, rồi trả `/me` của chính yêu cầu
 * mà trang GỬI sau phản hồi 403 đó.
 */
async function readMeAfterDenied(
  page: PwPage,
  userId: number,
  denied: { method: string; path: string },
  action: () => Promise<void>,
): Promise<MeDto> {
  const steps: NetStep<Request>[] = [];
  const add = (req: Request, status: number | null) => {
    const { pathname } = new URL(req.url());
    const path = pathname.replace(/^\/api\/v1/, '');
    steps.push({ id: req, method: req.method(), path, status });
  };
  const onRequest = (req: Request) => add(req, null);
  const onResponse = (res: Response) => add(res.request(), res.status());
  page.on('request', onRequest);
  page.on('response', onResponse);
  try {
    await action();
    await expectEventually(
      () => Promise.resolve(firstMeAfterDenied(steps, denied).denied !== null),
      'Thao tác khi đã mất quyền phải nhận 403',
    );
    await expectEventually(
      () => Promise.resolve(firstMeAfterDenied(steps, denied).me !== null),
      'Trang phải đọc lại phiên sau 403',
    );
  } finally {
    page.off('request', onRequest);
    page.off('response', onResponse);
  }
  const found = firstMeAfterDenied(steps, denied);
  const refusal = await safely(() => found.denied!.response(), 'Không đọc được phản hồi 403');
  const { code } = await readJson<{ code?: string }>(refusal!, 'phản hồi 403');
  expectSafe(code === 'FORBIDDEN', 'Phải từ chối đúng mã FORBIDDEN');
  return readOwnMe(
    await safely(() => found.me!.response(), 'Không đọc được phản hồi GET /me'),
    userId,
  );
}

/** Yêu cầu gửi trước mốc này chắc chắn đã được ghi lại. */
const flushRequests = (page: PwPage) =>
  safely(
    () => page.evaluate(() => fetch('/logo-vpm.png').then(() => undefined)),
    'Không gửi được yêu cầu làm mốc',
  );

const button = (scope: PwPage | Locator, name: string) =>
  scope.getByRole('button', { name, exact: true });

test.describe('GĐ1: quyền và phiên trên mọi màn', () => {
  test.afterEach(async ({ context }) => {
    await blankPages(context);
  });

  async function seedScreens(apiCall: ApiCallFn, adminSession: RealSession) {
    const suffix = uniqueSuffix();
    const tree = await createFourLevelStationTree(apiCall, adminSession, suffix);
    const customer = await createCustomer(apiCall, adminSession, `Khách ${suffix}`);
    const branch = await createBranch(apiCall, adminSession, customer.id, `Nhánh ${suffix}`);
    const machine = await createEquipmentViaApi(apiCall, adminSession, {
      serial_no: `SN-${suffix}`,
      customer_id: customer.id,
      branch_id: branch.id,
      station_id: tree.level2.id,
    });
    const data: ScreenData = {
      customerId: customer.id,
      customerName: customer.name,
      branchId: branch.id,
      equipmentId: machine.id,
      serialNo: machine.serial_no,
    };
    return { suffix, stationId: tree.level1.id, data };
  }

  test('P1a: ADMIN mở đủ 14 màn, vi và en', async ({ adminSession, apiCall, withLiveServers }) => {
    test.setTimeout(180_000);
    const ok = { method: 'GET', path: '/customers/7', status: 200, end: 'finished' } as const;
    const read = { ...ok, path: '/catalog/OS' };
    const contract = { must: ['/customers/:id'], mayRead: ['/catalog/*'] };
    const problems = (...events: Parameters<typeof findTraceProblems>[0]) =>
      findTraceProblems(events, contract, 7);
    expect(problems(ok, read)).toEqual([]);
    expect(problems({ ...ok, path: '/customers/8' })).toEqual([
      'thừa /customers/:id',
      'thiếu /customers/:id',
    ]);
    expect(problems(ok, { ...read, status: 500 })).toEqual(['500, finished ở /catalog/*']);
    expect(problems(ok, { ...read, status: null, end: 'failed' })).toEqual([
      'chưa có mã, failed ở /catalog/*',
    ]);
    expect(problems(ok, { ...read, status: null, end: 'pending' })).toEqual([
      'chưa có mã, pending ở /catalog/*',
    ]);
    expect(problems(ok, { ...read, end: 'failed' })).toEqual(['200, failed ở /catalog/*']);
    expect(problems(ok, { ...ok, method: 'PUT' })).toEqual(['ghi ở /customers/:id']);
    expect(problems(ok, { ...ok, path: '/la/chuoi-danh-dau' })).toEqual(['thừa đường lạ']);

    const { data } = await seedScreens(apiCall, adminSession);
    await checkRole(adminSession, ADMIN_VIEW, data, apiCall, withLiveServers);
  });

  test('P1b: COORD mở đúng 7 màn, 7 màn kia bị chặn, vi và en', async ({
    adminSession,
    apiCall,
    browser,
    loginSession,
    withLiveServers,
  }) => {
    test.setTimeout(180_000);
    const { data, stationId, suffix } = await seedScreens(apiCall, adminSession);
    const coord = await loginAs(browser, apiCall, loginSession, adminSession, {
      username: `coord.${suffix}`,
      role_codes: ['COORD'],
      station_ids: [stationId],
    });
    try {
      await checkRole(coord.session, COORD_VIEW, data, apiCall, withLiveServers);
      await expectForbidden(
        await apiCall(coord.session, 'GET', `/customers/${data.customerId}/config`),
        'COORD đọc cấu hình khách hàng',
      );
    } finally {
      await coord.close();
    }
  });

  test('P1c: TEAM_LEAD, ENG, CUSTOMER_SIGNER chỉ có Tài khoản, vi và en', async ({
    adminSession,
    apiCall,
    browser,
    loginSession,
    withLiveServers,
  }) => {
    test.setTimeout(240_000);
    const { data, stationId, suffix } = await seedScreens(apiCall, adminSession);
    const paths = ['/audit', '/equipment/export', `/equipment/${data.equipmentId}/log`];
    const coord = await loginAs(browser, apiCall, loginSession, adminSession, {
      username: `coord.${suffix}`,
      role_codes: ['COORD'],
      station_ids: [stationId],
    });
    try {
      for (const path of paths) {
        const res = await apiCall(coord.session, 'GET', path);
        expect(res.status(), 'Đối chứng: COORD phải đọc được').toBe(200);
      }
    } finally {
      await coord.close();
    }
    for (const role of ['TEAM_LEAD', 'ENG', 'CUSTOMER_SIGNER'] as const) {
      const user = await loginAs(browser, apiCall, loginSession, adminSession, {
        username: `${role.toLowerCase()}.${suffix}`,
        role_codes: [role],
        station_ids: role === 'CUSTOMER_SIGNER' ? [] : [stationId],
        ...(role === 'CUSTOMER_SIGNER'
          ? { customer_id: data.customerId, branch_ids: [data.branchId] }
          : {}),
      });
      try {
        expect(user.session.me.permissions.includes('team.view'), role).toBe(role === 'TEAM_LEAD');
        await checkRole(user.session, ACCOUNT_ONLY_VIEW, data, apiCall, withLiveServers);
        for (const path of paths) {
          await expectForbidden(await apiCall(user.session, 'GET', path), `${role} gọi thẳng API`);
        }
      } finally {
        await user.close();
      }
    }
  });

  test('P1d: vai trò tự tạo chỉ mở đúng màn theo quyền, vi và en', async ({
    adminSession,
    apiCall,
    loginWithPermissions,
    withLiveServers,
  }) => {
    test.setTimeout(180_000);
    const { data } = await seedScreens(apiCall, adminSession);
    const custom = await loginWithPermissions({ permissions: CUSTOM_PERMISSIONS });
    await checkRole(custom, CUSTOM_VIEW, data, apiCall, withLiveServers);
  });

  test('P2: chưa đăng nhập thì mọi màn về đăng nhập, không gọi API nghiệp vụ', async ({
    adminSession,
    apiCall,
    browser,
    withLiveServers,
  }) => {
    const { data } = await seedScreens(apiCall, adminSession);
    const context = await browser.newContext({ baseURL: WEB_ORIGIN });
    try {
      const page = await context.newPage();
      const trace = traceApi(page);
      for (const screen of SCREENS) {
        await test.step(screen.code, async () => {
          const path = screen.path(data);
          trace.clear();
          await withLiveServers(() => page.goto(path).then(() => undefined));
          await expectPath(page, `/dang-nhap?next=${encodeURIComponent(path)}`);
          await expectState(button(page, 'Đăng nhập'), 'visible', 'Nút Đăng nhập');
          await page.waitForLoadState('networkidle');
          const events = trace.events();
          expectSafe(
            events.length > 0 &&
              events.every(
                (event) => event.method === 'GET' && event.path === '/me' && event.status === 401,
              ),
            'Chưa đăng nhập thì chỉ được GET /me và nhận 401',
          );
        });
      }
    } finally {
      await closeSafely(context);
    }
  });

  test('P3: id sai và /moi báo không tìm thấy, không gọi API nghiệp vụ, vi và en', async ({
    adminSession,
    apiCall,
    withLiveServers,
  }) => {
    for (const locale of ['vi', 'en'] as const) {
      await setLocaleViaApi(apiCall, adminSession, locale);
      const page = await adminSession.context.newPage();
      const trace = traceApi(page);
      for (const path of ['/khach-hang/0', '/thiet-bi/2147483648', '/thiet-bi/moi']) {
        await withLiveServers(() => checkMessagePage(page, trace, path, NOT_FOUND[locale]));
      }
      await page.close();
    }
  });

  test('P8: mất quyền khi hộp đang mở', async ({
    adminSession,
    apiCall,
    loginWithPermissions,
    withLiveServers,
  }) => {
    // Đối chứng: `/me` gửi trước 403 mà về sau 403, PUT `/me`, hay 403 của yêu cầu khác đều bị bỏ.
    const denied = { method: 'POST', path: '/customers' };
    const step = (id: string, method: string, path: string, status: number | null) => ({
      id,
      method,
      path,
      status,
    });
    const refused = step('ghi', 'POST', '/customers', 403);
    const late = [
      step('sớm', 'GET', '/me', null),
      refused,
      step('sớm', 'GET', '/me', 200),
      step('sửa', 'PUT', '/me', null),
    ];
    expect(firstMeAfterDenied(late, denied)).toEqual({ denied: 'ghi', me: null });
    expect(firstMeAfterDenied([...late, step('đúng', 'GET', '/me', null)], denied).me).toBe('đúng');
    const other = [step('đọc', 'GET', '/customers', 403), step('sau', 'GET', '/me', null)];
    expect(firstMeAfterDenied(other, denied)).toEqual({ denied: null, me: null });

    const suffix = uniqueSuffix();
    const customer = await createCustomer(apiCall, adminSession, `Khách ${suffix}`);
    const user = await loginWithPermissions({
      permissions: ['customer.view', 'customer.manage'],
    });
    const roleCode = user.me.roles[0]!;
    const page = await user.context.newPage();
    const trace = traceApi(page);
    await withLiveServers(() => openCustomersPage(page));
    const total = await readCustomersTotal(page);
    const draft = `Nháp ${suffix}`;
    const dialog = await openDialogBy(page, button(page, 'Tạo khách hàng'), 'Tạo khách hàng');
    await fillField(dialog, 'Tên khách hàng', draft);
    await fillField(dialog, 'Địa chỉ đăng ký', `Số 1 ${suffix}`);
    await setRolePermissionsViaApi(apiCall, adminSession, roleCode, ['customer.view']);
    trace.clear();
    const viewer = await readMeAfterDenied(
      page,
      user.me.id,
      { method: 'POST', path: '/customers' },
      () => clickSafely(button(dialog, 'Lưu'), 'Lưu'),
    );
    expect(viewer.permissions).toEqual(['customer.view']);
    await expectState(dialog, 'hidden', 'Hộp tạo khách hàng');
    await expectCount(button(page, 'Tạo khách hàng'), 0, 'Nút Tạo khách hàng');
    await expectState(page.getByTestId(`customer-row-${customer.id}`), 'visible', 'Danh sách');
    await expectNoTrace(page, [draft, `Số 1 ${suffix}`], 'Nháp phải mất');
    await expectEventually(
      () =>
        Promise.resolve(
          trace.events().some((event) => isGetOk(event) && event.path === '/customers'),
        ),
      'Danh sách phải tải lại sau khi đổi quyền',
    );
    const counts = await readCountsViaApi(apiCall, adminSession);
    expect(counts.customers, 'Không được có khách hàng mới').toBe(total);

    await setRolePermissionsViaApi(apiCall, adminSession, roleCode, []);
    // Từ khóa mới thì khóa truy vấn mới, nên màn chắc chắn gửi GET.
    await fillField(page, 'Tìm khách hàng', customer.name);
    trace.clear();
    const nobody = await readMeAfterDenied(
      page,
      user.me.id,
      { method: 'GET', path: '/customers' },
      () => clickSafely(button(page, 'Tìm'), 'Tìm'),
    );
    expect(nobody.permissions).toEqual([]);
    await expectText(page.getByRole('heading', { level: 1 }), NO_ACCESS.vi, 'Tiêu đề');
    await expectNoTrace(page, [customer.name], 'Tên khách hàng phải mất');
    await expectMenu(page, ['Tài khoản'], 'Menu sau khi mất quyền');
  });

  test('P9: thu trạm khi hộp nhóm đang mở', async ({
    adminSession,
    apiCall,
    loginWithPermissions,
    withLiveServers,
  }) => {
    const suffix = uniqueSuffix();
    const tree = await createFourLevelStationTree(apiCall, adminSession, suffix);
    const stations = [tree.level1.id, tree.otherRoot.id] as const;
    const teams = [];
    for (const [index, stationId] of stations.entries()) {
      const lead = await safely(
        () =>
          createUserViaApi(apiCall, adminSession, {
            username: `tn${index}.${suffix}`,
            full_name: `Trưởng ${index} ${suffix}`,
            role_codes: ['TEAM_LEAD'],
            station_ids: [stationId],
            all_stations: false,
          }),
        'Không dựng được trưởng nhóm',
      );
      teams.push(
        await createTeamViaApi(apiCall, adminSession, {
          station_id: stationId,
          name: `Nhóm ${index} ${suffix}`,
          lead_user_id: lead.user.id,
          active: true,
        }),
      );
    }
    const [teamA, teamB] = teams as [(typeof teams)[0], (typeof teams)[0]];
    const user = await loginWithPermissions({
      permissions: ['team.view', 'team.manage'],
      stationIds: stations,
    });
    const page = await user.context.newPage();
    const trace = traceApi(page);
    await page.clock.install();
    await withLiveServers(() => page.goto('/nhom-ktv').then(() => undefined));
    await openDialogBy(page, button(page, `Sửa nhóm ${teamB.name}`), 'Sửa nhóm');
    const dialog = page.getByRole('dialog');
    await patchUserViaApi(apiCall, adminSession, user.me.id, { station_ids: [stations[0]] });

    expect(user.me.stations.all, 'Người thử phải theo từng trạm').toBe(false);
    trace.clear();
    await returnToTab(page, 10_000);
    await flushRequests(page);
    expect(trace.events().length, 'Mới 10 giây thì chưa đọc lại phiên').toBe(0);
    await expectState(dialog, 'visible', 'Hộp sửa nhóm');

    const me = await readNextMe(page, user.me.id, () => returnToTab(page, 61_000));
    // Máy chủ trả trạm được gán kèm mọi trạm con.
    const inA = [tree.level1.id, tree.level2.id, tree.level3.id, tree.level4.id];
    expect(me.stations.all).toBe(false);
    expectExactIdSet(me.stations.ids, inA, 'Trạm còn lại của người dùng');
    await expectState(dialog, 'hidden', 'Hộp sửa nhóm');
    await expectState(button(page, `Sửa nhóm ${teamA.name}`), 'visible', 'Nhóm của trạm A');
    await expectNoTrace(page, [teamB.name], 'Nhóm của trạm B phải mất');
    const events = trace.events();
    expect(events.filter(({ method }) => method !== 'GET').length).toBe(0);
    expectSafe(
      events.some((event) => isGetOk(event) && event.path === '/teams'),
      'Danh sách nhóm phải tải lại',
    );
  });

  test('P10: phản hồi cũ sau khi thu trạm', async ({
    adminSession,
    apiCall,
    loginWithPermissions,
    withLiveServers,
  }) => {
    const suffix = uniqueSuffix();
    const tree = await createFourLevelStationTree(apiCall, adminSession, suffix);
    const customer = await createCustomer(apiCall, adminSession, `Khách ${suffix}`);
    const stations = [tree.level1.id, tree.otherRoot.id] as const;
    const machines = [];
    for (const [index, stationId] of stations.entries()) {
      machines.push(
        await createEquipmentViaApi(apiCall, adminSession, {
          serial_no: `SN${index}-${suffix}`,
          customer_id: customer.id,
          station_id: stationId,
        }),
      );
    }
    const ids = machines.map(({ id }) => id);
    const user = await loginWithPermissions({
      permissions: ['equipment.view'],
      stationIds: stations,
    });

    expect(user.me.stations.all, 'Người thử phải theo từng trạm').toBe(false);

    // Đối chứng: lỗi của chính helper hay lỗi mạng không được tính là trang tự hủy.
    expect(failedOutcome('net::ERR_ABORTED', false)).toBe('cancelled');
    expect(failedOutcome('net::ERR_ABORTED', true)).toBe('error');
    expect(failedOutcome('net::ERR_FAILED', false)).toBe('error');

    // Đối chứng: không đổi trạm thì phản hồi được giữ vẫn tới trang.
    const control = await user.context.newPage();
    const kept = await holdNextGet<Page<EquipmentListItemDto>>(control, '/equipment');
    await withLiveServers(() => control.goto('/thiet-bi').then(() => undefined));
    expectExactIdSet(
      (await kept.received).items.map(({ id }) => id),
      ids,
      'Đối chứng',
    );
    expect(await kept.release()).toBe('delivered');
    await expectState(control.getByTestId(`equipment-row-${ids[1]}`), 'visible', 'Máy trạm B');
    expectExactIdSet(
      await readEquipmentRowIds(control),
      ids,
      'Đối chứng không thu trạm phải hiện đủ hai máy',
    );
    expect(await readEquipmentTotal(control)).toBe(2);
    await control.close();

    const page = await user.context.newPage();
    await page.clock.install();
    const held = await holdNextGet<Page<EquipmentListItemDto>>(page, '/equipment');
    await withLiveServers(() => page.goto('/thiet-bi').then(() => undefined));
    expectExactIdSet(
      (await held.received).items.map(({ id }) => id),
      ids,
      'Phản hồi đang giữ',
    );
    expect(held.outcome(), 'Yêu cầu phải đang được giữ').toBeNull();
    await page.evaluate((testId) => {
      const flags = window as unknown as { __seen?: boolean };
      const selector = `[data-testid="${testId}"]`;
      flags.__seen = false;
      // Xét cả nút vừa thêm, để bắt dòng được thêm rồi gỡ trong cùng một đợt.
      new MutationObserver((records) => {
        const added = records.flatMap(({ addedNodes }) => [...addedNodes]);
        flags.__seen ||= added.some(
          (node) =>
            node instanceof Element &&
            (node.matches(selector) || node.querySelector(selector) !== null),
        );
      }).observe(document.body, { childList: true, subtree: true });
    }, `equipment-row-${ids[1]}`);
    await patchUserViaApi(apiCall, adminSession, user.me.id, { station_ids: [stations[0]] });
    const me = await readNextMe(page, user.me.id, () => returnToTab(page, 61_000));
    // Máy chủ trả trạm được gán kèm mọi trạm con.
    const inA = [tree.level1.id, tree.level2.id, tree.level3.id, tree.level4.id];
    expect(me.stations.all).toBe(false);
    expectExactIdSet(me.stations.ids, inA, 'Trạm còn lại của người dùng');
    await expectState(page.getByTestId(`equipment-row-${ids[0]}`), 'visible', 'Máy trạm A');
    expect(await readEquipmentTotal(page)).toBe(1);
    // Trang phải tự hủy TRƯỚC khi phản hồi được thả.
    await expectEventually(
      () => Promise.resolve(held.outcome() !== null),
      'Trang phải hủy yêu cầu cũ',
    );
    expect(await held.release()).toBe('cancelled');
    await flushRequests(page);
    const seen = await page.evaluate(() => (window as unknown as { __seen?: boolean }).__seen);
    expect(seen, 'Máy trạm B không được hiện dù thoáng qua').toBe(false);
    expectExactIdSet(await readEquipmentRowIds(page), [ids[0]!], 'Danh sách sau khi thả');
    await expectNoTrace(page, [machines[1]!.serial_no], 'Máy trạm B phải mất');
  });

  test('P11: hai tab, đổi người', async ({
    adminSession,
    apiCall,
    browser,
    loginSession,
    withLiveServers,
  }) => {
    const suffix = uniqueSuffix();
    const tree = await createFourLevelStationTree(apiCall, adminSession, suffix);
    const customer = await createCustomer(apiCall, adminSession, `Khách ${suffix}`);
    const people = [];
    for (const [index, stationId] of [tree.level1.id, tree.otherRoot.id].entries()) {
      const machine = await createEquipmentViaApi(apiCall, adminSession, {
        serial_no: `SN${index}-${suffix}`,
        customer_id: customer.id,
        station_id: stationId,
      });
      const fullName = `Điều Phối ${index} ${suffix}`;
      const account = await createReadyUser(browser, apiCall, loginSession, adminSession, {
        username: `dp${index}.${suffix}`,
        full_name: fullName,
        role_codes: ['COORD'],
        station_ids: [stationId],
        all_stations: false,
      });
      people.push({ machine, account, fullName });
    }
    const [first, second] = people as [(typeof people)[0], (typeof people)[0]];
    const context = await browser.newContext({ baseURL: WEB_ORIGIN });
    try {
      const tab1 = await context.newPage();
      await withLiveServers(() => tab1.goto('/dang-nhap').then(() => undefined));
      await signInOnOpenPage(tab1, first.account);
      await clickSafely(tab1.locator('nav').getByRole('link', { name: 'Thiết bị' }), 'Thiết bị');
      await expectState(
        tab1.getByTestId(`equipment-row-${first.machine.id}`),
        'visible',
        'Máy của người 1',
      );
      const tab2 = await context.newPage();
      await withLiveServers(() => tab2.goto('/tai-khoan').then(() => undefined));
      await signOutFromHeader(tab2);
      await expectEventually(
        () => Promise.resolve(new URL(tab1.url()).pathname === '/dang-nhap'),
        'Tab 1 phải về đăng nhập',
      );
      await expectState(button(tab1, 'Đăng nhập'), 'visible', 'Nút Đăng nhập ở tab 1');
      const old = [first.machine.serial_no, first.fullName];
      await expectNoTrace(tab1, old, 'Tab 1 còn dữ liệu người 1');

      await signInOnOpenPage(tab2, second.account);
      await expectText(tab1.getByTestId('header-user-name'), second.fullName, 'Tên ở tab 1');
      await clickSafely(tab1.locator('nav').getByRole('link', { name: 'Thiết bị' }), 'Thiết bị');
      await expectState(
        tab1.getByTestId(`equipment-row-${second.machine.id}`),
        'visible',
        'Máy của người 2',
      );
      await expectNoTrace(tab1, old, 'Tab 1 còn dữ liệu người 1 sau khi đổi người');
    } finally {
      await closeSafely(context);
    }
  });

  test('P12: nhật ký ghi đúng hai người', async ({
    adminSession,
    apiCall,
    loginWithPermissions,
    withLiveServers,
  }) => {
    test.setTimeout(120_000);
    const suffix = uniqueSuffix();
    const tree = await createFourLevelStationTree(apiCall, adminSession, suffix);
    const customer = await createCustomer(apiCall, adminSession, `Khách ${suffix}`);
    const { id } = await createEquipmentViaApi(apiCall, adminSession, {
      serial_no: `SN-${suffix}`,
      customer_id: customer.id,
      station_id: tree.level1.id,
    });
    const other = await loginWithPermissions({
      permissions: ['equipment.view', 'equipment.manage', 'customer.view'],
    });
    const mine = await adminSession.context.newPage();
    const theirs = await other.context.newPage();
    await withLiveServers(() => openEquipmentDetail(mine, id));
    await withLiveServers(() => openEquipmentDetail(theirs, id));
    const open = (page: PwPage) => openDialogBy(page, button(page, 'Sửa thiết bị'), 'Sửa thiết bị');
    const mineDialog = await open(mine);
    const theirDialog = await open(theirs);
    const log = () => listAuditForRecord(apiCall, adminSession, 'equipment', id);
    const seen = new Set((await log()).map((row) => row.id));
    const fresh = async () =>
      (await log())
        .filter((row) => !seen.has(row.id) && (row.field === 'contract_no' || row.field === 'note'))
        .map((row) => {
          const expected = row.field === 'note' ? `Ghi chú ${suffix}` : `HD-${suffix}`;
          const valueOk = row.old_value === null && row.new_value === expected;
          return `${row.field}:${row.user_id}:${valueOk}`;
        });
    await fillField(theirDialog, 'Số hợp đồng', `HD-${suffix}`);
    await saveAndClose(theirDialog);
    await fillField(mineDialog, 'Ghi chú', `Ghi chú ${suffix}`);
    const [conflict] = await Promise.all([
      mine.waitForResponse((res) => isWrite(res.request(), 'PUT', `/equipment/${id}`)),
      clickSafely(button(mineDialog, 'Lưu'), 'Lưu'),
    ]);
    expect(conflict.status()).toBe(409);
    expectExactIdSet(await fresh(), [`contract_no:${other.me.id}:true`], 'Nhật ký sau 409');
    await clickSafely(button(mineDialog, 'Tải bản mới'), 'Tải bản mới');
    await fillField(mineDialog, 'Ghi chú', `Ghi chú ${suffix}`);
    await saveAndClose(mineDialog);
    const saved = await getEquipmentViaApi(apiCall, adminSession, id);
    expectSafe(
      saved.contract_no === `HD-${suffix}` && saved.note === `Ghi chú ${suffix}`,
      'Phải còn cả hai',
    );
    expectExactIdSet(
      await fresh(),
      [`contract_no:${other.me.id}:true`, `note:${adminSession.me.id}:true`],
      'Nhật ký của hai người',
    );
    await expectPath(mine, `/thiet-bi/${id}`);
  });
});
```

##### 5.5. `e2e/real/quan-tri-gd1.spec.ts`

```ts
interface Totals { stations: number; users: number; teams: number; customers: number; slaLevels: number; equipment: number }

const PRICE_HEADERS = ['Giá niêm yết', 'Giá bán', 'Giá quyết toán', 'Giá vốn'] as const;
/** Số tự dựng, khác nhau. Chỉ so trong `expectSafe`. */
const PRICES = [71300001, 71300002, 71300003, 71300004] as const;

async function readTotals(apiCall: ApiCallFn, adminSession: RealSession): Promise<Totals> {
  const read = async (path: string): Promise<number> => {
    const res = await apiCall(adminSession, 'GET', path);
    expect(res.status(), 'GET đếm dữ liệu phải trả 200').toBe(200);
    const body = await readJson<unknown[] | { total: number }>(res, 'GET đếm dữ liệu');
    return Array.isArray(body) ? body.length : body.total;
  };
  return {
    stations: await read('/stations'),
    users: await read('/users?page=1&page_size=1'),
    teams: await read('/teams'),
    customers: await read('/customers?page=1&page_size=1'),
    slaLevels: await read('/sla/levels'),
    equipment: await read('/equipment?page=1&page_size=1'),
  };
}

/** Bấm Xuất Excel ở EQ-01 đang mở, không lọc. `readWorkbook` là fixture nên phải truyền vào. */
async function exportOnScreen(
  page: PwPage,
  readWorkbook: (file: Buffer) => Promise<ExcelCell[][]>,
): Promise<ExcelCell[][]> {
  const sent = trackParams(page, '/equipment/export');
  const { file } = await captureDownload(page, '/equipment/export', () =>
    clickSafely(page.getByRole('button', { name: 'Xuất Excel', exact: true }), 'Xuất Excel'),
  );
  expectSafe(
    sent.length === 1 && sameParams(sent[0], {}),
    'Lệnh xuất phải có đúng một GET và không có tham số',
  );
  return readWorkbook(file);
}

/** Giá trị của một cột theo tiêu đề, bỏ dòng đầu. */
function columnValues(rows: readonly ExcelCell[][], header: string): string[] {
  const at = (rows[0] ?? []).findIndex((cell) => cell === header);
  expectSafe(at >= 0, 'Tệp xuất phải có cột cần đọc');
  return rows.slice(1).map((row) => String(row[at] ?? ''));
}
```

`sameParams`, `trackParams` nhập từ `equipment.fixture.ts`. So với `{}` chứ không liệt kê khóa cấm, vì danh sách máy có 13 khóa lọc. Đầu ca Q1 đặt đối chứng (vào): `sameParams({ branch_id: '1' }, {})` và `sameParams({ has_modules: 'false' }, {})` đều là `false`. Bước 17, 19, 23 dùng chung helper này.

Lịch **không** nằm trong `Totals`, vì mỗi lần ghi lịch sinh bản mới với `id` khác.

#### 6. Kỳ vọng từng màn

Nằm trọn trong `SCREENS`, `ADMIN_VIEW`, `COORD_VIEW`, `ACCOUNT_ONLY_VIEW`, `CUSTOM_VIEW` ở mục 5.4. Bốn điều dễ hiểu sai:

- Người chỉ có `role.manage` mở AD-01 thì chỉ GET `/roles`, **không** GET `/users` (`UsersPage.tsx:16–23`).
- COORD và vai tự tạo không được GET `/customers/:id/config`. COORD không được GET `/sla/levels` ở EQ-01.
- EQ-02 không tự GET `/equipment/:id/bios-password` với bất kỳ ai. Trạm, khách hàng, chi nhánh, mức SLA chỉ tải khi mở hộp sửa.
- GET chi tiết phải đúng id của bản ghi đang mở và trả 200, nên mở máy A mà tải máy B thì ca đỏ.

#### 7. Pha và thao tác

| Luồng | Bình thường | Bị từ chối hoặc xung đột | Đổi người, quyền, trạm | Ca |
|---|---|---|---|---|
| Đọc danh sách máy | dòng và tổng khớp API | – | GET đang chờ bị hủy, tải lại theo trạm mới | P10, P11, Q1 |
| Đọc danh sách khách hàng | dòng hiện đủ | 403: đọc lại `/me`, rồi "Không có quyền" | không còn tên khách hàng trong trang | P8 |
| Đọc chi tiết máy | đủ khối | 404: câu lỗi, không còn dữ liệu cũ | mở URL cũ sau khi máy rời phạm vi: 404 | Q1 |
| Tạo khách hàng | một POST | 403: đọc lại `/me` | hộp và nháp biến mất, 0 bản ghi mới | P8 |
| Sửa nhóm KTV | một PUT | – | thu trạm: hộp biến mất, 0 PUT | P9, Q1 |
| Sửa máy | một PUT, thân không có khóa giá | 409: giữ nháp, "Tải bản mới" | – | P12, Q1 |
| Ghi lịch, ngày lễ | mỗi lần lưu sinh `id` mới | 409 khi dùng `id` cũ | – | Q1 bước 9 |
| Phiên | menu theo quyền | 401: về đăng nhập | hai tab báo nhau | P11 |

Khóa truy vấn có `userId` nhưng **không** có trạm. Khi cùng người bị thu trạm, ba lớp cùng bảo vệ: `cancelQueries` và `clear` trong `clearScope`, và việc gỡ cả màn trong lúc kiểm lại phiên (`router.tsx:315–320`). Đã thử bỏ hai lớp đầu: P10 vẫn xanh nhờ lớp thứ ba. Vì vậy P10 chứng minh **kết quả** (phản hồi cũ bị hủy, máy ngoài phạm vi không xuất hiện). Từng lớp do `SessionProvider.test.tsx` giữ.

#### 8. Lỗi và ô nhập

| Mã | Khi nào | Chỗ hiện mong đợi | Ca |
|---|---|---|---|
| 401 `UNAUTHENTICATED` | tab kia đã đăng xuất | về `/dang-nhap` | P11 |
| 403 `FORBIDDEN` khi ghi, khi đọc | mất quyền lúc đang mở màn | hộp đóng, nút biến mất; rồi trang "Không có quyền" | P8 |
| 403 `FORBIDDEN` gọi thẳng API | TEAM_LEAD, ENG, CUSTOMER_SIGNER đọc nhật ký, xuất dữ liệu (QĐ-f) | không hiện trên màn | P1c |
| 404 `NOT_FOUND` | URL máy đã rời phạm vi | "Không tìm thấy dữ liệu yêu cầu." trong trang | Q1 bước 21 |
| 409 `STALE_VERSION` | hai người sửa một máy | trong hộp, nút "Tải bản mới" | P12 |
| 409 `STALE_VERSION` của lịch | gửi `id` của bản lịch cũ (#154) | chỉ gọi API | Q1 bước 9 |

Ô và nút mà Q1 dùng:

| Màn | Ô, nút (nhãn vi) | Mẫu có sẵn |
|---|---|---|
| AD-02 | `Thêm trạm gốc`, `Thêm trạm con cho <tên>`, Tên trạm, Tỉnh, Thành phố, `Lưu` | `teams.spec.ts` ca 07A-2 |
| AD-01 | `Tạo người dùng`; Tên đăng nhập, Họ và tên, ô chọn vai trò (`roleNameOf`), ô chọn trạm; `Cấp lại mật khẩu cho <họ tên>`, `Xác nhận cấp lại`, `Đã ghi lại, đóng` | `users.spec.ts` ca 08-8, 08-14; `takeTempPassword` |
| AD-06 | `Tạo nhóm`, `Sửa nhóm <tên>`; Trạm dịch vụ, Tên nhóm, Trưởng nhóm | `teams.spec.ts` ca 07B-1 |
| CU-01, CU-02 | `Tạo khách hàng`, `Thêm chi nhánh`, `Thêm liên hệ`, `Sửa liên hệ <tên>`; Tên khách hàng, Địa chỉ đăng ký, Tên chi nhánh; Tên liên hệ, Giới tính, Di động, Chức danh | `customers.spec.ts` 10-4, 10-5; `customer-contacts.spec.ts` |
| SLA-01 | `Thêm mức SLA`, `Sửa mức SLA <tên>`; mỗi nhánh ba ô giờ `sla-<nhánh>-response_hours`, `-handling_hours`, `-tat_hours` và một ô **phút** `-early_arrival_warn_minutes` | `sla.spec.ts` ca 11-2 |
| SLA-02 | `Thêm lịch`; phạm vi, Khách hàng, Trạm; giờ **cả ba loại ngày** (mục 12.3 bước 9) | `sla.spec.ts:1185–1202`; `openCalendarDialog(…, 'Sửa ngày lễ')`, `fillHoliday`, `saveDialog` |
| AD-03 | nhóm `Loại máy (Model)`, dòng `[data-catalog-code="CM200"]`, ô `parent_code`, `catalog-save-button` | `settings.spec.ts:435–448, 726–744` |
| EQ-01 | Dòng máy, Trạm, `Xóa bộ lọc`, `Xuất Excel` | `equipment.spec.ts` ca 12-E3 |
| EQ-02 | `Sửa thiết bị`: ô `Trạm`; `Gắn liên hệ`: `contact-option-<id>` | `equipment-detail.spec.ts:153–155, 299` |
| EQ-03 | `openImportPage`, `uploadWorkbook`, `runCheck`, `confirmImport`, `expectStat` | `excel.fixture.ts` |

#### 9. Bản dịch

Không thêm khóa nào. Thiếu chữ hoặc chữ sai thì báo trưởng nhóm, không sửa tệp ngôn ngữ trong task này.

#### 10. Bảng tiêu chí đạt

Mọi ca xanh ngay trên mã đã gộp là `[Hồi quy]`. **Đối chứng** có hai kiểu:

- **(vào)**: đầu vào sai nằm sẵn trong tệp kiểm thử, chạy mỗi lần.
- **(sửa tạm)**: sửa đúng một chỗ trong **mã web**, chạy ca, dán dòng `FAIL` vào PR, khôi phục, chạy lại cho xanh. Không sửa mã máy chủ. `git diff` phải trống ngoài tệp kiểm thử trước khi commit.

##### 10.1. Vitest `management.test.tsx`

| Ca | Khẳng định | Đối chứng |
|---|---|---|
| R1 | Route thật khớp bảng: đúng nhóm, đường, quyền, tiêu đề, mục menu, thứ tự menu | (vào) R2–R7 |
| R2–R7 | Thiếu route, sai quyền, thiếu một quyền trong nhóm, thừa route (cả đường đã biết nằm sai nhóm), sai thứ tự menu, màn chi tiết lọt vào menu: mỗi lỗi ra đúng danh sách sai | chính là đầu vào sai |
| R8 | Có đúng một quyền cần thiết thì vào được. Có mọi quyền **khác** thì không | (sửa tạm) `hasRouteAccess` trả `true` cho `permission` |
| R9 | Nhãn vi, en đúng bảng | (vào) dùng nhầm khóa `nav:teams` cho `nav:users` thì ra `AD-01 vi`, `AD-01 en` |
| R10 | `moi`, `0`, `-1`, `01`, `1.5`, `abc`, `2147483648` không phải route ở cả hai màn chi tiết; `2147483647` là route | (sửa tạm) bỏ giới hạn trên trong `isValidRouteId` |
| R11 | Route tĩnh thắng `:id` dù đứng sau. Dùng đường tĩnh là số (`/thiet-bi/1`), vì chuỗi `nhap` vốn không khớp `:id` | (sửa tạm) vòng lặp đầu của `matchRouteRule` bỏ `isStaticPattern` |

##### 10.2. Vitest bản build

| Ca | Khẳng định | Đối chứng |
|---|---|---|
| B1 | Bản thường không có chuỗi cấm, gồm cả chuỗi mới | (vào) tệp tạm chứa `ktv.mb1` phải bị bắt |
| B3 | Bản thường có đủ chín module route quản trị | (vào) bỏ `sla.tsx` khỏi danh sách module thì hàm trả đúng `sla.tsx` |
| B4 | Bản demo có mọi chuỗi trong `LIVE_IN_DEMO` | (vào) thư mục tạm thiếu một chuỗi thì tập `token` thiếu đúng chuỗi đó |
| B5 `[Hồi quy]` | Các ca đang có, gồm 13-N1, vẫn xanh | đối chứng sẵn có |

##### 10.3. Playwright `phan-quyen-gd1.spec.ts`

Dữ liệu của P1: cây trạm `createFourLevelStationTree`, một khách hàng, một chi nhánh, một máy ở tầng 2. Người theo trạm được gán **tầng 1**, `all_stations: false`.

| Ca | Khẳng định | Đối chứng |
|---|---|---|
| P1a | ADMIN, vi rồi en: 14 màn đúng tiêu đề tab, tiêu đề trang, dữ liệu đã hiện, mọi GET trong bảng, trả 200 **và nhận hết thân**, 0 yêu cầu ghi; menu 12 mục đúng thứ tự | (vào) `findTraceProblems` bắt sai id, mã 500, GET bị hủy, GET chưa xong, GET lỗi giữa chừng, yêu cầu ghi; đường lạ không bị in ra |
| P1b | COORD, vi rồi en: 7 màn mở được, 7 màn "Không có quyền" chỉ GET `/me`; menu 5 mục; gọi thẳng `GET /customers/:id/config` nhận 403 | (sửa tạm) đổi quyền `/tram` ở `routes/management/teams.tsx` thành `team.manage` |
| P1c (QĐ-f) | TEAM_LEAD, ENG, CUSTOMER_SIGNER: chỉ mở được Tài khoản. Gọi thẳng `GET /audit`, `/equipment/export`, `/equipment/:id/log` nhận 403 `FORBIDDEN` | (vào) COORD gọi cùng ba lệnh nhận 200; TEAM_LEAD có `team.view` mà vẫn bị chặn ở `/nhom-ktv` |
| P1d | Vai tự tạo `role.manage, customer.view, sla.manage`: đúng 6 màn, đúng GET, menu 5 mục | (sửa tạm) `NavMenu` bỏ lọc `hasRouteAccess` |
| P2 | Chưa đăng nhập, mở từng màn trong 14 màn: về `/dang-nhap?next=<đường đã mã hóa>`, chỉ GET `/me` nhận 401 | (sửa tạm) thay điều kiện `isKnownRoute` ở `router.tsx:297` bằng `false` |
| P3 | ADMIN, vi rồi en: `/khach-hang/0`, `/thiet-bi/2147483648`, `/thiet-bi/moi` hiện "Không tìm thấy trang", chỉ GET `/me` | (sửa tạm) bỏ giới hạn trên trong `isValidRouteId` |
| P8 | Mất quyền ghi rồi mất quyền xem khi đang mở màn. Mỗi lần: đúng yêu cầu nhận 403 `FORBIDDEN`, rồi trang mới gửi GET `/me`, 200, cùng người, bộ quyền mới | (vào) `firstMeAfterDenied` bỏ `/me` gửi trước 403 mà về sau, PUT `/me`, và 403 của yêu cầu khác; (sửa tạm) bỏ `background('forbidden')` trong `SessionProvider.tsx`: báo "Trang phải đọc lại phiên sau 403" |
| P9 | Thu trạm khi hộp sửa nhóm đang mở | (vào) trở lại tab sau 10 giây thì 0 yêu cầu, hộp còn; (sửa tạm) bỏ so `stations.ids` trong `hasScopeChanged` |
| P10 | Phản hồi cũ của danh sách máy bị hủy, máy ngoài phạm vi mới không xuất hiện dù chỉ thoáng qua | (vào) không thu trạm thì phản hồi được giữ **tới** trang, hiện đủ hai máy; `failedOutcome` không tính lỗi mạng hay lỗi của helper là trang tự hủy; (sửa tạm) bỏ so `stations.ids` |
| P11 | Hai tab: đăng xuất và đổi người ở tab 2 thì tab 1 theo | (sửa tạm) bỏ `postSessionEvent(channel, 'logout')` trong `reset` |
| P12 (QĐ2) | Hai người cùng sửa một máy: nhật ký chỉ có đúng dòng của lần lưu thành công, đúng người | (vào) ngay sau 409 chỉ có dòng của người kia, chưa có dòng của ADMIN |

Thân ca có trọn ở mục 5.4. Ba chỗ dễ sửa hỏng:

- **P8:** dùng `readMeAfterDenied`, không dùng `readNextMe`: chỉ nhận GET `/me` được **gửi** sau phản hồi 403 của đúng yêu cầu. Bước hai phải nhập từ khóa mới, vì từ khóa cũ thì khóa truy vấn không đổi, màn có thể không gửi GET.
- **P9, P10:** phải truyền `stationIds`, nếu không `stations.all` là `true` và ca kiểm nhầm điều kiện. `/me` trả trạm được gán **kèm mọi trạm con**, nên tập đúng của A là bốn trạm. `page.clock.install()` đứng trước `goto` đầu tiên.
- **P10:** gắn `MutationObserver` trước khi thu trạm. Kết cục `cancelled` phải có **trước** khi thả phản hồi. Không dùng `openEquipmentPage` vì hàm đó chờ danh sách.

##### 10.4. Playwright `quan-tri-gd1.spec.ts`

| Ca | Khẳng định | Đối chứng |
|---|---|---|
| Q1 | Luồng trọn vẹn ở mục 12.3, một ca, chia bằng `test.step`, `test.setTimeout(300_000)` | (vào) máy 3 ở `Trạm Khác` không bao giờ hiện với COORD, còn ADMIN luôn thấy đủ ba máy; số ở bước 18 lớn hơn 0 trước khi về 0 ở bước 22 |
| Q4 `[Bố cục]` | 15 màn ở **bốn khổ** (`VIEWPORTS`), ADMIN, vi: không tràn ngang. Ở 390 và 360: vùng bấm đủ 48px (`touchTargetsSafely`), chữ ô nhập từ 16px (`expectMobileInputFont`, chỉ khi màn có ô nhập). Chụp ảnh ở 1440×900 và 390×844 khi có `VPM_SCREENSHOT_DIR` | helper đã có đối chứng ở `e2e/helpers.spec.ts` |

Q4 tự khai mảng 15 cặp `[mã màn, đường dẫn]` trong tệp của mình. Mỗi màn chờ xong mới đo và chụp: tiêu đề tab đúng (`expectTabTitle`) và dữ liệu đã hiện. Dấu hiệu dữ liệu lấy như cột `ready` của `SCREENS` (mục 5.4): AD-03 là dòng `[data-catalog-row]` đầu tiên (có ở cả bảng và thẻ điện thoại), AUTH-02 là tiêu đề khối `Thông tin cá nhân`. Hai ngoại lệ: EQ-03 gọi `expectImportPage` (`excel.fixture.ts:57`), AUTH-01 là nút `Đăng nhập`, bản tiếng Anh là `Sign in`. Không dùng `header-user-name` hay `catalog-group-select`, vì chúng hiện cả khi màn chưa có dữ liệu. Sau đó cuộn tới nút, liên kết hoặc ô nhập **cuối cùng đang hiện** trong `main` và kiểm bằng `inViewportSafely`. Ảnh tiếng Anh: AUTH-01 đổi bằng `language-picker` (mẫu `auth.spec.ts:129`), màn khác dùng `setLocaleViaApi`. AUTH-01 mở ở context **chưa đăng nhập** (`browser.newContext`), phần tử kiểm là cả trang vì màn này không có menu. Dữ liệu Q4: một khách hàng, một chi nhánh, một máy **không có giá, không có BIOS**.

#### 11. Bẫy

1. **Ca xanh ngay từ đầu.** Chưa chạy đối chứng thì chưa tính là xong.
2. **404 không làm trang đọc lại phiên.** Thu trạm rồi bấm Lưu sẽ ra 404 và hộp vẫn mở. P9 phải đi đường trở lại tab.
3. **Không chờ thật 60 giây, không chờ cứng.** `check:test-safety` bắt `setTimeout`, `waitForTimeout`. Cần mốc thì dùng `flushRequests`. Đừng lấy `/favicon.ico` làm mốc: Playwright chặn yêu cầu này.
4. **Giữ phản hồi phải `route.fetch()` trước khi thu quyền**, như `holdNextGet` đang làm.
5. **`adminSession` dùng `context` mặc định của ca.** Mọi bước COORD ở context riêng.
6. **Mỗi ca có CSDL mới.** Không truyền dữ liệu giữa các ca.
7. **Không in dữ liệu khi đỏ.** So bằng `expectSafe`, `expectText`, `expectNoTrace`. Khách hàng, chi nhánh lấy từ `customers.fixture.ts`; người dùng, liên hệ dựng qua `safely(() => …, 'câu cố định')`, vì `createAndLoginRoleUser`, `createContact` và các hàm cùng loại ở `audit.fixture.ts` có thể đưa tên vào câu lỗi. **Không nhập hàm dựng dữ liệu trực tiếp từ `audit.fixture.ts`** nếu chưa bọc. `roleNameOf`, `loginAndChangeOnScreen` và mọi helper cũ tự gọi `res.json()` cũng phải bọc `safely`, vì lỗi giải mã có thể in một phần phản hồi, kể cả CSRF. Đọc JSON bằng `readJson`. Mỗi `describe` có `afterEach` gọi `blankPages(context)`; context tự mở thì `closeSafely` trong `finally`.
8. **Không chụp khi hộp mật khẩu tạm đang mở.** `maybeCaptureScreenshot` đã chặn. Ảnh không được có giá hay BIOS.
9. **`dist/`** bị build demo ghi đè, và mỗi lần sửa tạm `src/` phải build lại. Dùng lệnh `e2e:real`, không chạy `playwright test` rời.
10. **`id` của lịch đổi sau mỗi lần lưu (#154).** Đọc lại bằng `getCalendarViaApi` trước lần ghi sau.
11. **Xuất tệp có giá sinh thêm dòng nhật ký** `equipment_export` (QĐ-e). Lệnh xuất kiểm lại trước khi trả tệp: mất quyền thì 403, máy trong kết quả ra ngoài phạm vi thì 409 `EXPORT_SCOPE_CHANGED`. Đếm nhật ký thì đọc ngay trước thao tác cần kiểm.
12. **Lỗi thật của màn.** Dừng, báo trưởng nhóm kèm ca đỏ. Không sửa kỳ vọng, không bỏ ca, không sửa mã màn.

#### 12. Các bước

##### 12.1. 15A

1. Tạo `management.test.tsx`, chạy `pnpm --filter @vpm/web exec vitest run src/routes/management.test.tsx`.
2. Sửa `build-no-mock.test.ts` (B1, B3, B4), chạy `pnpm --filter @vpm/web test:build`.
3. Tạo `gd1.fixture.ts`, `phan-quyen-gd1.spec.ts`. Chạy `pnpm --filter @vpm/web e2e:real phan-quyen-gd1.spec.ts` (khoảng 3 phút). Chạy lại ba lần liên tiếp cho P9, P10, P11.
4. Chạy từng đối chứng (sửa tạm) của R8, R10, R11, P1b, P1d, P2, P3, P8–P11, dán `FAIL`, khôi phục.
5. Chạy lệnh B và `pnpm check:test-safety`.

##### 12.2. 15B

1. Viết Q1 rồi Q4. Chạy `pnpm --filter @vpm/web e2e:real quan-tri-gd1.spec.ts`.
2. Chạy lệnh B và `pnpm check:test-safety`.
3. Đặt `VPM_SCREENSHOT_DIR` ngoài kho rồi chạy Q4: 15 màn × 2 khổ tiếng Việt (30 ảnh), thêm 15 ảnh tiếng Anh ở 1440×900. Tên `<mã màn>-<vi|en>-<khổ>.png`. Đính vào PR, không commit.
4. Lập bảng đối chiếu vào issue đợt: màn, vai trò, ngôn ngữ, ca chứng minh (gồm ca cũ ở mục 2), bốn khổ đã đo (mỗi khổ một ô: 1440, 1280, 390, 360), ảnh.

##### 12.3. Ca Q1

Đọc `readTotals` trước bước 1. Mỗi lần lưu kiểm đúng **một** yêu cầu ghi, tải lại trang, rồi đối chiếu bằng API.

| Bước | Người | Việc trên màn | Kiểm |
|---|---|---|---|
| 1 | ADMIN | `/tram`: tạo `Trạm Cha`, `Trạm Con` dưới cha, `Trạm Khác` | `parent_id` đúng, cây sau tải lại đúng |
| 2 | ADMIN | `/nguoi-dung`: tạo hai trưởng nhóm ở `Trạm Con` (vai trò Trưởng nhóm KTV), một COORD ở `Trạm Cha`. Lấy mật khẩu tạm bằng `takeTempPassword` | vai trò và trạm đúng |
| 3 | ADMIN | Cấp lại mật khẩu cho COORD, `takeTempPassword` | mật khẩu mới khác mật khẩu đầu (`expectSafe`) |
| 4 | ADMIN | `/nhom-ktv`: tạo nhóm ở `Trạm Con`, trưởng nhóm 1 | nhóm đúng trạm |
| 5 | COORD, context riêng | `loginAndChangeOnScreen` bằng mật khẩu cấp lại (hàm đã kiểm màn "Đổi mật khẩu bắt buộc") | menu đúng 5 mục |
| 6 | COORD | `/nhom-ktv`: đổi sang trưởng nhóm 2 | tên, trạm, thành viên giữ nguyên; 0 GET `/users` |
| 7 | ADMIN | `/khach-hang`: tạo khách hàng, thêm chi nhánh | đọc lại đúng |
| 8 | ADMIN | `/sla`: tạo mức. Mở lại, khai cả hai nhánh: phản hồi 2, xử lý 4, TAT 8 giờ; cảnh báo 30 phút | hai nhánh đúng số đã khai |
| 9 | ADMIN | `/lich-lam-viec`: tạo lịch `Khách hàng tại trạm` cho khách bước 7 và `Trạm Con`: ngày thường 08:00–17:00, thứ Bảy 08:00–12:00, đánh dấu Chủ nhật nghỉ; lưu. Mở `Sửa ngày lễ` của dòng đó, thêm một ngày lễ ở dòng số 1, lưu | cả hai lần lưu được. Đúng một lịch của cặp đó, giờ làm không đổi, có ngày lễ, `id` khác lần lưu đầu. (vào) `PUT /sla/holidays` với `calendar_id` của lần lưu đầu và `base_version` mới nhất: 409 `STALE_VERSION`, lịch không đổi |
| 10 | ADMIN | `/danh-muc`: gán dòng `CRS` cho `CM200` | các model khác không đổi |
| 11 | ADMIN | `/thiet-bi/nhap`: chọn tệp ba máy, `runCheck` | 3 dòng hợp lệ, số máy chưa đổi |
| 12 | ADMIN | `confirmImport` | tạo 3, số máy tăng đúng 3 |
| 13 | COORD | `/khach-hang` rồi chi tiết | thấy khách hàng, không có khối cấu hình |
| 14 | COORD | Thêm một liên hệ, sửa chức danh | còn sau tải lại |
| 15 | COORD | `/thiet-bi`, bốn lượt, mỗi lượt chờ bằng `afterEquipmentList` với đúng bộ lọc ghi ở đây: (a) mở trang, không lọc `{}`; (b) chọn Dòng máy `CRS`, `{ equipment_line: 'CRS' }`; (c) bấm `Xóa bộ lọc`, `{}`, rồi chọn Trạm `Trạm Cha`, `{ station_id: String(<id Trạm Cha>) }`; (d) bấm `Xóa bộ lọc`, `{}`. Nút `Xóa bộ lọc` **chỉ có khi đang lọc** | (a) máy 1, 2; (b) máy 1; (c) máy 1, 2 (gồm trạm con, #164); (d) máy 1, 2, nút `Xóa bộ lọc` không còn |
| 16 | COORD | Mở máy 1, gắn liên hệ của bước 14 | liên hệ còn sau tải lại |
| 17 | COORD | Mở lại `/thiet-bi`, chờ `{}`, xuất Excel | GET xuất không mang bộ lọc; tập S/N đúng máy 1, 2; không cột giá, không cột `Mật khẩu BIOS` |
| 18 | COORD | `/nhat-ky`: `filterAuditOnScreen` theo máy 1, với `equipment` (Thiết bị) rồi `equipment_contact` (Liên hệ thiết bị) | tổng **cả hai** lớn hơn 0 |
| 19 | ADMIN | Chi tiết máy 1, `Sửa thiết bị`: đổi `Trạm` sang `Trạm Khác`. Về `/thiet-bi`, xuất Excel | thân PUT không có khóa giá; khách hàng, chi nhánh, mức SLA, liên hệ giữ nguyên; tệp có đủ ba máy và bốn giá của máy 1 đúng số ở bước 11 |
| 20 | COORD | Mở lại `/thiet-bi` | tổng 1, đúng máy 2 |
| 21 | COORD | `page.goto` thẳng URL cũ của máy 1 (không dùng `openEquipmentDetail`, hàm đó chờ khối nội dung) | GET `/equipment/:id` nhận 404, câu lỗi hiện, `expectNoTrace` với S/N máy 1 |
| 22 | COORD | `/nhat-ky`: lọc lại như bước 18 | tổng 0 ở cả hai. (vào) ADMIN lọc như vậy vẫn thấy cả hai lớn hơn 0 |
| 23 | COORD | `/thiet-bi`, xuất Excel | tập S/N đúng một máy 2 |
| 24 | ADMIN | `readTotals` lần cuối | trạm +3, người dùng +3, nhóm +1, khách hàng +1, mức SLA +1, máy +3 |

Tệp nhập của bước 11, dòng đầu là tiêu đề:

| Số seri (S/N) | Mã máy (Terminal No.) | Loại thiết bị | Khách hàng | Chi nhánh | Trạm dịch vụ | Mức SLA | bốn cột của `PRICE_HEADERS` |
|---|---|---|---|---|---|---|---|
| `SN1-<hậu tố>` | `TM1-<hậu tố>` | CM200 | khách hàng bước 7 | chi nhánh bước 7 | Trạm Con | mức bước 8 | bốn số của `PRICES` |
| `SN2-<hậu tố>` | `TM2-<hậu tố>` | I60XL | như trên | như trên | Trạm Con | để trống | để trống |
| `SN3-<hậu tố>` | `TM3-<hậu tố>` | I60XL | như trên | như trên | Trạm Khác | để trống | để trống |

##### 12.4. Trưởng nhóm làm

- Bản thường: đi lại luồng Q1 bằng tay với một ADMIN và một COORD.
- Bản demo: `pnpm --filter @vpm/web e2e` xanh. Đi tay luồng thư → giao → KTV xử lý, ký → điều phối xem → ngân hàng ký, và nhánh trả lại. Các ca của #61 phải còn nguyên.
- Lập bảng ĐẠT/CHƯA ĐẠT của "Xong đợt khi": SHA và bốn job CI, 70/70 thư, số ca qua từng bộ, hai PR 15A và 15B, hạn mức, lỗi lọt.

#### 13. Để lại cho sau

- Lỗi của màn nào tìm thấy thì về đúng task hoặc issue của màn đó.
- Lịch sử ticket thật của máy (M5), khi đó phép kiểm `/tickets` của bản thường phải xem lại.

#### 14. Câu hỏi cho chủ dự án

Không còn câu nào. **Trưởng nhóm đã chốt:**

- **T1.** Bỏ mười ca của bản trước (P4–P7, P11b, P13, Q2, Q3, Q5, Q6), rút gọn P2, P3 và rút P12a–c còn một ca P12, vì `dev` đã có ca giữ phần còn lại (mục 2). Việc ghi đúng người sau xung đột chỉ kiểm đại diện trên `equipment`; khách hàng và liên hệ của máy có ca chống ghi đè riêng. Bộ e2e thật chạy một worker trong CI nên ca trùng chỉ làm chậm.
- **T2.** AD-06 có thứ tự menu 55 trong mã. Bảng route của kế hoạch đã sửa theo.
- **T3.** Ảnh cuối đợt chụp từ bản của `e2e:real` (`--mode e2e-real`), chỉ khác bản thường ở chỗ không đọc tệp cấu hình môi trường. Ghi rõ trong báo cáo.

**Chưa kiểm được:** Q1, Q4, B1, B3, B4 ở dạng ca hoàn chỉnh. Riêng phép kiểm truy vấn của `exportOnScreen` và dấu hiệu sẵn sàng của AD-03, AUTH-02, EQ-03 ở khổ máy tính và điện thoại đã chạy thử xanh. P1b từng đỏ một lần trong khoảng 24 lượt nháp (AD-06 chưa hiện dữ liệu sau 5 giây), chưa rõ nguyên nhân, chạy lại không gặp. `checkScreen` nay báo rõ GET nào chưa về. Gặp lại thì gửi trưởng nhóm dòng đó, không tăng thời gian chờ.

## Điểm cần soát

| Điểm | Phải xem bằng chứng | Task |
|---|---|---|
| Nguồn phiên | Tìm `x-vpm-client` không phân biệt hoa thường trong `apps/api/src`. Chỉ login đọc header. Hai ca gửi ngược thất bại khi quay về cách cũ. Kiểm cả /audit và Excel | 1, 6, 12–14 |
| Đúng phạm vi | Gọi trực tiếp có cookie và CSRF đúng. Kiểm 403 thiếu quyền, 404 ngoài phạm vi khi API quy định, 422 D45 và D38. Đối chiếu số đếm, gợi ý, tệp tải về và trang 2. Không chấp nhận chỉ ẩn nút | 5–15 |
| Bí mật và dữ liệu cá nhân | So JSON, nhật ký, biểu mẫu, cache, lỗi, ảnh và báo cáo CI. Giá bị loại khỏi DTO khi không được xem. BIOS chỉ hiện qua thao tác riêng. Cấu hình không nạp trước khi thiếu quyền | 1–2, 4–15 |
| Ranh giới hai bản | Kiểm toàn bộ tệp build thường theo `test/build-no-mock.test.ts`, kể cả source map. Không có worker, `mau/`, `msw`, `__mock`, `vpm-mock-db`, tài khoản và tên ảnh mẫu. Demo vẫn chặn yêu cầu chưa có handler | 2–5, 15 |
| Dữ liệu cũ | Phiên cũ, truy vấn đến muộn, mất quyền cùng user id, khóa ngoài null, phiên bản SLA cũ, thay module thiếu dòng, giá bị xóa do bỏ trường | 1, 2, 5–8, 10–15 |
| Chữ và bố cục | Khóa vi/en, thông báo từng dòng, nhãn trợ năng, `LEFT/RIGHT`, vùng bấm chỉ ở hai khổ điện thoại, tràn bên trong hộp thoại và phần tử cuối trang (#61) | 2–15 |
| Độ tin cậy kiểm thử | Ca đỏ đúng nguyên nhân và xanh sau sửa. Không chỉ kiểm mã HTTP. Có đối chứng dữ liệu trước/sau. CI không có lỗi chưa xử lý khi đóng CSDL như #81 | Tất cả |

## Xong đợt khi

Trưởng nhóm lập bảng **ĐẠT / CHƯA ĐẠT** cho từng dòng, kèm liên kết PR, lần chạy CI, ca kiểm và ảnh. Kết luận **ĐẠT** khi đủ mọi dòng. Còn thiếu bằng chứng hoặc quyết định chặn thì ghi **CHƯA ĐẠT**, nêu rõ task, lỗi và bước tiếp.

- 19/19 task đã gộp vào `dev` (vẫn 15 màn), gồm hai PR máy chủ (Task 1, 8V), một PR khung dùng chung (Task 7K), hai PR riêng cho AD-02 (Task 7A), AD-06 (Task 7B), hai PR cho AD-01 (Task 8A, 8B) và một PR cho EQ-01 (Task 12), bốn PR cho EQ-02 (Task 13: 13V #167, 13N #173, 13A, 13B), hai PR cho EQ-03 (Task 14: 14A, 14B). Không còn lỗi **Phải sửa**.
- Trên cùng commit `dev`, bốn job `check`, `web`, `api-postgres`, `quet-bao-mat` xanh. Dán kết quả lint, typecheck, build, test, 70/70 thư, design:lint, test:build, e2e demo và e2e thật. Ghi số qua/tổng từng bộ, giải thích ca chỉ chạy trên PostgreSQL. Không có lỗi chưa xử lý.
- 15/15 màn chạy với API thật. Có bảng đối chiếu quyền, cả vi/en, ít nhất 30 ảnh cuối đợt ở hai khổ. Kiểm bốn chiều rộng theo quy ước. Kiểm Q3 cho COORD ở CU-01, CU-02, Q4 giữ tham chiếu khi thiếu quyền và Q5 chỉ lưu bộ lọc trong danh sách trắng. Luồng liên màn Task 15 và các ca từ chối đều qua.
- Task 1 nâng cấp theo Q1 thu hồi phiên cũ một lần, giữ mốc đã thu hồi. Việc 35 qua hai chiều, nguồn ghi đúng, APP không lấy được giá và BIOS. #53 mục 6 kiểm riêng hai vế `username` dạng email, chỉ che khi thiếu `user.manage`. AD-05 đúng phạm vi việc 34. Không lộ dữ liệu khi đổi người hoặc đổi quyền. D38 và D45 qua cả UI lẫn API.
- Không còn ba kiểu tạm M2–M4 và nơi nhập chúng. Bản thường không có dấu vết giả lập theo bộ kiểm. Các ca demo đợt 1.3 (mốc #61 là 42/42 e2e) và ca mới đều qua. Trưởng nhóm đã tự kiểm hai bản, không triển khai lên mạng trong đợt.
- PR `dev → main` có báo cáo theo [mục lục kế hoạch](../README.md). Ghi `agy usage`, hạn mức Codex đầu/cuối đợt, tổng token soát trên Claude. Theo từng người và công cụ ghi số lỗi đúng đã sửa, sai, bỏ qua có lý do. Liệt kê lỗi lọt sau gộp, PR và lớp soát lẽ ra phải bắt, kể cả khi số lỗi bằng 0. Chỉ chủ dự án gộp vào `main`.

## Để lại cho đợt sau

- GĐ3 chốt cách app khai loại lúc đăng nhập, nối ticket và KTV, lịch sử sửa chữa và thay linh kiện, xử lý thiếu SLA hoặc chi nhánh (việc 33), ký và gửi thư thực tế, cảnh báo và tính lại SLA. Không tự thêm `POST /sla/recalculate` khi chưa có controller.
- Hợp đồng chính thức về giờ A–D và cách áp ngày lễ còn chờ mục 16.2. Chưa tự nhập số liệu hợp đồng. Các khóa cấu hình chưa có ở M1, cảnh báo chất lượng Terminal No., gán SLA hàng loạt và các phần giản lược B10 giữ theo lộ trình cũ.
- #53 mục 6 còn việc máy chủ che `user_preference` trong nhật ký, gồm `filters_json`. Q5 chỉ giới hạn dữ liệu giao diện lưu.
- #53 còn quan hệ nhóm khi chuyển cây trạm (1, 12), mục 5, 8–11, COUNT/OFFSET sâu và việc sau #86. Không mở lại các mục đã xử lý ở #81. Theo dõi pool môi trường thật ở đợt hạ tầng.

## Giao việc

Giao agy qua Orca. Bảng ghi model đầy đủ của người làm. Người soát chính chạy `codex exec` chỉ đọc từ phiên trưởng nhóm, không giao qua worker Orca.

- **Sol** là Codex `gpt-6.2-sol` medium, **Astra** là Codex `gpt-6.3-astra` high. Soát mã tối đa ba lượt. Không thêm Opus song song.
- **Terra** là Codex `gpt-6.1-terra` medium, kiểm giao diện, e2e và ảnh ở hai khổ. Trưởng nhóm tự kiểm cuối.
- **BM** là lượt bảo mật riêng theo `REVIEW.md` mục 5, Codex Sol chạy `security-audit` và `vbs-scan-security` với luật dự án. Chạy song song lượt soát mã, trưởng nhóm gộp lỗi, bỏ trùng và xác minh trước khi giao sửa. Task 3, 9, 11 không gắn BM cố định. Nếu diff thực tế của bất kỳ task nào đụng đăng nhập, phiên, quyền, phạm vi, dữ liệu nhạy cảm, tệp tải lên, mã hóa hoặc log thì luôn thêm BM.

| Task | Độ khó | `--model` agy | Người soát | Lý do chọn effort | Phụ thuộc trực tiếp |
|---|---|---|---|---|---|
| 1. Loại client và che username | phức tạp | `gemini-4-neon-high` | Astra + BM | Migration, phiên, giá và che từng vế theo quyền | – |
| 2. DTO thật và demo | phức tạp | `gemini-4-neon-high` | Astra + Terra + BM | Đổi dữ liệu lưu, quyền và luồng ký mẫu | – |
| 3. Song ngữ | vừa | `gemini-4-neon-medium` | Sol + Terra | Khóa và mã kiểm tự động, kiểm bộ chọn ngôn ngữ | – |
| 4. E2E thật | phức tạp | `gemini-4-neon-high` | Astra + BM | Cookie, CSRF, CI và cách ly dữ liệu | – |
| 5. AUTH và route | phức tạp | `gemini-4-neon-high` | Astra + Terra + BM | Buộc đổi, nhiều tab, quyền động | 1–4 |
| 6. AD-05, tùy chọn | phức tạp | `gemini-4-neon-high` | Astra + Terra + BM | Che dữ liệu, phạm vi, bộ lọc từng người | 5 |
| 7A. AD-02 | phức tạp | `gemini-4-neon-high` | Astra + Terra + BM | Cây trạm, phạm vi và làm mới phiên | 6 |
| 7K. Khung CRUD | phức tạp | `gemini-4-neon-high` | Astra + BM | Lõi ghi có phạm vi, đọc lại phiên, chuyển ba hook `settings.ts` không đổi hành vi | 7A, 9 |
| 7B. AD-06 | phức tạp | `gemini-4-neon-high` | Astra + Terra + BM | Quyền đổi trưởng, thay thành viên | 7A, 7K |
| 8A. AD-01 Người dùng | phức tạp | `gemini-4-neon-high` | Astra + Terra + BM | Gán vai trò, trạm, D45, mật khẩu tạm | 7B |
| 8V. Kiểm phiên bản | phức tạp | `implementer` Opus high | Astra + BM | Migration, thứ tự 404 và 409, ghi đồng thời, 105 lệnh PUT trong kiểm thử | 8A |
| 8B. AD-01 Vai trò | phức tạp | `gemini-4-neon-high` | Astra + Terra + BM | Bộ quyền, vai trò được bảo vệ, đọc lại phiên | 8V |
| 9. AD-03, AD-04 | vừa | `gemini-4-neon-medium` | Sol + Terra | Schema cố định, kiểm được từng giới hạn | 6 |
| 10. CU | phức tạp | `gemini-4-neon-high` | Astra + Terra + BM | Quyền đọc, ghi khác nhau và cấu hình nhạy cảm | 6, 7K, 8A, 8V, 8B |
| 11. SLA | phức tạp | `gemini-4-neon-high` | Astra + Terra | Phiên bản độc lập, thay lịch, lễ và thời điểm áp dụng | 6, 7K, 8A, 8V |
| 12. EQ-01 | phức tạp | `gemini-4-neon-high` | Astra + Terra + BM | Phạm vi, 13 bộ lọc, tra mã và dữ liệu theo quyền | 9–11 |
| 13. EQ-02 | phức tạp | Claude Opus 5.6 high | Astra + Terra + BM | Bảy khối, ghi thay thế, chặn ghi đè, BIOS và liên hệ | 12 |
| 14. EQ-03, xuất | phức tạp | `gemini-4-neon-high` | Astra + Terra + BM | Tệp, CSRF, quyền bổ sung và ghi theo nhóm máy | 13 |
| 15. Kiểm liên màn | vừa | `gemini-4-neon-medium` | Sol + Terra + BM | Ma trận và kết quả đã nêu, chỉ thêm kiểm thử | 8B, 14 |

**Thứ tự và giải xung đột**

- Khởi động 1–4 độc lập. 5 chờ đủ 1–4, tiếp đến 6. Sau 6, chạy 7A và 9. Khi cả hai đã gộp, chạy 7K. Sau 7K, chạy 7B → 8A → 8V → 8B. Sau 8B, chạy 10A rồi 10B. Sau 8V, chạy 11 song song với 8B và 10. Khi 9–11 đã gộp, chạy 12 → 13 → 14. Task 15 chờ cả 8B và 14. Mỗi nhánh có worktree riêng. Tránh chạy nhiều bộ e2e trên máy thiếu RAM.
- Giữa Task 2 và 3, PR gộp sau đồng bộ khóa `samples:customers.columns.level` và `samples:customers.levels.{VIP,MEDIUM,NORMAL}` vi/en và kiểm lại bản mẫu. Tệp chung của các task song song 7A, 7B và 8A–14 là `packages/api-client/src/index.ts`. Task 10 đổi ruột `pages/users/CustomerField.tsx`, giữ chữ ký cho Task 11. Chỉ thêm export của tệp mình. PR gộp sau hợp nhất `dev` mới nhất, giữ đủ export mỗi nhóm đúng một lần, chạy lại B. Không sửa chung router, menu, `nav.json`, `errors.json` hoặc fixture ngoài phân công. Nếu cần thay giao diện chung, trưởng nhóm xếp nối tiếp trước khi giao.
- Chủ dự án gộp Task 1 và 8V (migration, mã phân quyền), 4 (CI), 5 (điều hướng theo quyền) và mọi PR đụng mã phân quyền, migration hay tệp cần duyệt theo `AGENTS.md` mục 6. Đối chiếu cả quyền trên web và logic che dữ liệu. PR còn lại trưởng nhóm gộp khi CI xanh và soát đạt. Worker không tự gộp.

**Vòng soát**

- Lượt đầu soát toàn diff. Lượt 2–3 chỉ kiểm mục chưa đóng và diff mới từ lượt trước. Lỗi cùng loại báo một lần. Lỗi có từ trước ghi issue riêng.
- Chỉ chuyển người sửa sớm sau lượt 2 khi worker sửa sai cùng một mục hai lần hoặc cần thiết kế lại. Hết lượt 3 còn **Phải sửa** thì dừng, báo và hỏi chủ dự án trước khi xử lý tiếp. Không tự hạ nhãn.
- Khi chuyển người sửa, trưởng nhóm giao lỗi khoanh vùng cho `gpt-6.2-sol` high, lỗi kiến trúc cho `gpt-6.3-astra` high. Model đã soát PR không tự sửa lỗi mình bắt, trừ lỗi kiến trúc cần Astra trên PR do Astra soát: vẫn giao Astra, ghi rõ trong PR, phần sửa do reviewer Opus soát. Người được giao sửa trong worktree, không commit hay push. Trưởng nhóm tự kiểm đỏ → xanh và CI.
- Không dùng Carbon. Nếu Sol hoặc Astra hết hạn mức khi soát mã agy, dùng reviewer Sonnet cho việc vừa, Opus cho việc phức tạp. Nếu Gemini hết hạn mức, báo chủ dự án, tiếp tục trên cùng nhánh bằng Codex theo độ khó, sau đó mới đến Claude qua agy. Mã Codex viết do reviewer Sonnet soát việc vừa, Opus soát việc phức tạp. Giữ nguyên nguyên tắc khác họ model và ghi rõ mọi thay đổi người làm, người soát trong báo cáo.

### Prompt giao việc mẫu

Chép nguyên task, bộ tệp tương ứng, K7, chữ ký và khóa dùng chung từ các task nguồn, kết luận Q, bẫy của task, cảnh báo chữ viết cứng trong Ràng buộc chung cho mọi màn và lệnh kiểm tra vào issue.

> Đọc `AGENTS.md`, `REVIEW.md` và issue #<số>. Làm Task <N> trong `docs/plans/gd1/1-4-giao-dien-quan-tri.md`. Đọc mục Quyết định kỹ thuật, bảng route, Ràng buộc chung, Điểm cần soát, task phụ thuộc và các mục đặc tả liên quan. Đối chiếu controller và kiểu shared trước khi viết. Với giao diện, đọc phần A của `ung-dung-web.md` và `DESIGN.md`. Dùng skill `ui-ux-pro-max` nếu có, theo DESIGN.md khi khác nhau. Chú ý ngay từ đầu các bẫy <chép bẫy của task>. Tạo nhánh `gd1/<số>-<mô-tả>` từ `dev`. Chỉ sửa tệp được giao. Viết và chạy kiểm thử đỏ trước, rồi viết mã và chạy đủ <chép từng lệnh A hoặc B>. Dán kết quả đã loại bí mật và ảnh hai khổ nếu có giao diện. Chỗ chưa rõ dừng phần đó và hỏi trong issue. Lỗi môi trường hoặc công cụ quá 15 phút thì commit phần đã làm, push nhánh task và báo hiện tượng. Mở PR vào `dev` theo mẫu, ghi `Closes #<số>`, căn cứ, rủi ro, hoàn tác và câu hỏi còn mở. Không tự gộp. Báo `ĐẠT` hoặc `CHƯA ĐẠT` kèm lý do và `TIẾP THEO`.
