# GĐ1 đợt 1.4 – Giao diện quản trị GĐ1 nối API thật

> Mỗi task là một issue GitHub, nhãn `gđ1` và độ khó. Trưởng nhóm giao sau khi chủ dự án duyệt kế hoạch. Worker đọc `AGENTS.md`, task, các quyết định và điểm cần soát bên dưới. Viết kiểm thử trước. Theo dõi tiến độ trên issue.

## Mục tiêu

Người quản trị đăng nhập, cấp tài khoản, lập cây trạm và nhóm KTV, khai báo khách hàng, lịch, SLA, nhập máy và kiểm tra nhật ký ngay trên web. Điều phối viên quản lý nhóm trong phạm vi trạm, sửa liên hệ, tra máy và xem nhật ký theo quyền. Nghiệm thu **15 màn hình** bằng trình duyệt gọi NestJS thật, cả tiếng Việt và tiếng Anh.

Dùng lại khung [đợt 1.3](1-3-khung-web-ban-mau.md) và API [đợt 1.2](1-2-nen-tang-api.md). Bản mẫu vẫn đi trọn luồng ticket bằng MSW. Hai thay đổi máy chủ của đợt này là gắn loại client vào phiên (việc 35) và che tên đăng nhập dạng email trên nhật ký (#53 mục 6).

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
| AD-06 | `/nhom-ktv` | `team.manage` theo mục 8. `team.view` riêng chỉ cho phép đọc API nhóm theo phạm vi | `nav:teams` | 60 | 7B |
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

### Task 8B – AD-01 thẻ Vai trò

**Phức tạp.** FR-M1-12, D36, D45, Q5. Sau 8A. Một PR. Thêm phần ghi và tùy chọn cột vào thẻ Vai trò đã có. Quyền `role.manage`.

**Đọc trước** Mục "Giao diện mã", "Bẫy" và mã đã gộp của 8A, `khung-crud.md` mục 3 và 4, `packages/shared/src/schemas/roles.ts`, `packages/shared/src/permissions.ts`, `M1/roles.service.ts:85–265`. Trưởng nhóm cập nhật số dòng theo mã 8A trước khi giao.

**Tệp được sửa**

| Tệp | Việc |
|---|---|
| `client/endpoints/roles.ts`, `client/index.ts`, `packages/api-client/test/roles.test.ts` | Thêm `createRole`, `updateRole`. Tệp kiểm thử mới |
| `queries/roles.ts`, `queries/roles.test.tsx` | Thêm hook ghi. Tệp kiểm thử mới |
| `pages/users/RolesTab.tsx`, `pages/users/{RoleFormModal.tsx,role-form.ts}` | Sửa thẻ, thêm hộp sửa và logic thuần |
| `pages/users/{RolesTab.test.tsx,RoleFormModal.test.tsx,role-form.test.ts}` | Mới |
| `i18n/{vi,en}/users.json` | Chỉ thêm khóa trong `roles` |
| `e2e/real/roles.spec.ts` | Mới. Dùng lại `users.fixture.ts` |

Không sửa thẻ Người dùng và kiểm thử của 8A, trừ ca kiểm "thẻ Vai trò không có nút ghi" nếu có.

**Hợp đồng máy chủ dễ làm sai**

- `POST /roles` gửi `code,name_vi,name_en,permissions`. `PUT /roles/:id` không nhận `code`, thay toàn bộ `permissions`. Mã theo `ROLE_CODE_RE`, chỉ chữ hoa, số và gạch dưới.
- `ADMIN` luôn trả 422 `ROLE_PROTECTED` khi sửa. `CUSTOMER_SIGNER` sửa được tên, `permissions` phải là `[]`.
- Người gọi không phải ADMIN: thêm quyền mình thiếu hoặc sửa vai trò mình đang giữ trả 403 `FORBIDDEN`. Quyền vai trò **đã có** mà người gọi thiếu thì được giữ, nên PUT phải gửi lại quyền đó.
- Trùng mã trả 409 `CONFLICT` với `details.field = 'code'`. Không có `GET /roles/:id`, bản gốc lấy từ dòng trong `GET /roles`.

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
buildRoleUpdateInput(draft, base: RoleDto): UpdateRoleInput    // CUSTOMER_SIGNER luôn permissions []
validateRoleDraft(draft, mode): Partial<Record<'code' | 'name_vi' | 'name_en', string>>
```

`permissions` gửi theo thứ tự của `PERMISSIONS`. `me.roles` đọc từ phiên sống lúc phát lệnh.

**Giao diện đã chốt**

- `RolesTab` thêm `useListPreferences({ screenCode: 'AD-01', tableKey: 'roles', allowedColumns: AD01_COLUMNS, allowedFilters: buildAd01Filters(roles, true), sourcesReady: rolesQuery.isSuccess })`. Truyền đủ `allowedFilters` như thẻ Người dùng, vì lưu từ thẻ này lọc lại `filters_json` đang có. Truyền `{}` là xóa bộ lọc của thẻ kia.
- Quyền chọn bằng `CheckboxPicker` của 8A, nhãn `users:permissions.*`, xếp theo `PERMISSIONS`. Khóa mục bằng `lockedReason` theo `isPermissionLocked`. Vai trò không có quyền nào vẫn lưu được.
- Dòng `ADMIN` khóa thao tác Sửa và có chú thích "Vai trò được bảo vệ". `CUSTOMER_SIGNER` mở hộp sửa, phần quyền khóa kèm chú thích. Mã chỉ nhập khi tạo, sai mẫu thì báo tại ô, không tự đổi sang chữ hoa. Chưa có API xóa vai trò nên không có nút xóa.
- Người gọi sửa vai trò mình đang giữ mà không phải ADMIN: không đoán trước ở giao diện, hiện lỗi 403 ở thông báo chung.

**Bảng trạng thái bất đồng bộ** Áp dụng các dòng chung và cách làm của 08-S1a, S3a, S5a.

| ID | Tình huống | Hành động bắt buộc |
|---|---|---|
| 08-S1b | Mở sửa khi `GET /roles` đang tải, lỗi hoặc dòng đã mất | Chốt bản gốc từ đúng dòng khi truy vấn đã xong. Kiểm lại ngay trước PUT, thiếu thì 0 PUT, có nút Tải lại trong hộp |
| 08-S4b | Sửa vai trò mình đang giữ | Chờ `refreshSession()` rồi mới làm mới. `/me` lỗi thì chỉ thử lại đọc phiên. Quyền đổi làm tăng thế hệ thì dừng, không báo "đã lưu" trên phiên mới |
| 08-S5b | Ghi vai trò rồi chuyển sang thẻ Người dùng, quay lại | Khóa `roles` không chặn ghi ở thẻ Người dùng. Quay lại thì tải mới và thoát pha chờ |

**Bảng tiêu chí đạt** Cách viết, đối chứng và bảng bằng chứng như 8A.

| ID | Ca và khẳng định | Tệp | Bỏ điều kiện → khẳng định phải đỏ |
|---|---|---|---|
| 08-F4 | `role-form.ts`: quyền người gọi thiếu nhưng bản gốc có thì không khóa và vẫn được gửi. Quyền thiếu cả hai thì khóa. `CUSTOMER_SIGNER` gửi `[]`. Mã sai mẫu, tên trống báo đúng ô | `role-form.test.ts` | Bỏ vế bản gốc trong `isPermissionLocked` → quyền đang có bị khóa |
| 08-C2 | URL, body, CSRF. PUT không có `code`, giữ `permissions: []` | `api-client/test/roles.test.ts` | Bỏ `permissions` khỏi body **sau** `parse` → body thiếu khóa |
| 08-18 | Tạo vai trò ở màn, thấy ngay trong ô vai trò của thẻ Người dùng, gán cho một người. Sửa: thêm một quyền **và** bỏ một quyền. GET vai trò còn đúng mã và hai tên, GET vai trò và `/me` của người **chỉ có** vai trò đó đúng tập quyền mới. Nhật ký `role` đúng id, trường `permissions`, giá trị trước và sau | `RoleFormModal.test.tsx`, e2e `expectExactIdSet` | Gộp quyền cũ vào tập gửi → quyền đã bỏ vẫn còn trong body |
| 08-19 | `ADMIN` khóa Sửa. `CUSTOMER_SIGNER` đổi tên được, body `permissions: []`. API: sửa `ADMIN` hoặc cấp quyền cho người ký trả 422 `ROLE_PROTECTED` | `RolesTab.test.tsx`, `RoleFormModal.test.tsx`, e2e `[Hồi quy]` cho API | Bỏ `disabled` theo mã → nút Sửa của `ADMIN` bấm được |
| 08-20b | Tạo trùng mã trên màn: 409 hiện tại ô mã, giữ nháp, đổi mã rồi lưu được | e2e | – |
| 08-E2 | 409 tại ô mã, 403, 422 `ROLE_PROTECTED`, 429 `RATE_LIMITED` với `details.reason = LOCK_TIMEOUT` ở thông báo chung. vi/en, giữ nháp, nút mở lại | `RoleFormModal.test.tsx` | Bỏ `code` khỏi `fields` → lỗi 409 rơi sang thông báo chung |
| 08-13b | Cache có cột `users.*`, lọc `locked: false` và `role`. Lưu cột ở thẻ Vai trò: PUT còn nguyên cả ba | `RolesTab.test.tsx`, e2e tải lại | Truyền `allowedFilters: {}` → `filters_json` rỗng |
| 08-W2 | Như 08-W1 cho hai lệnh. Vai trò mình giữ gọi `/me` đúng một lần, vai trò khác 0 lần | `queries/roles.test.tsx` | Đổi thành `'never'` → 0 lần |
| 08-2b, 08-4b | `[Hồi quy]` Phiên APP: hai lệnh ghi vai trò 403 `WEB_SESSION_REQUIRED`. Người có `role.manage` không phải ADMIN: tạo hoặc thêm quyền mình thiếu, sửa vai trò mình giữ đều 403. ADMIN đọc lại không đổi | e2e `apiCall` | – |
| 08-21b | 08-S1b, S4b, S5b, mỗi dòng một ca bằng `createDeferred` | `RolesTab.test.tsx`, `RoleFormModal.test.tsx` | S1b: giữ nguyên lượt mở và id, làm dòng đó mất khỏi cache ngay trước khi gọi callback, bỏ kiểm trước PUT → 1 PUT. S4b: giữ `/me` bằng `createDeferred`, kiểm chưa làm mới khóa nào, đổi chính sách thành `'never'` → làm mới chạy trước. S5b: dùng `lockId: 'users'` → thẻ Người dùng bị khóa |
| 08-22b | `[Bố cục]` Thẻ Vai trò, hộp sửa có đủ 16 quyền. Bốn khổ và vùng bấm như 08-22a | e2e | – |

**Các bước** (1) Client, `role-form.ts`: C2, F4. (2) Hook ghi: W2. (3) `RolesTab`: 08-13b, 08-19, S5b. (4) `RoleFormModal`: 08-18, E2, S1b, S4b. (5) E2E, chia ca theo dữ liệu cần dựng: hành trình vai trò, vai trò bảo vệ và hồi quy API, tùy chọn hai bảng, bố cục. (6) Đối chứng đỏ, `pnpm check:test-safety`, lệnh B, ảnh, PR.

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

**Phức tạp.** FR-M2-01–08, D9, D10, D25, D40, D54. Sau 6 và 7K. Áp dụng Q3–Q5.

**Tệp được sửa** Bộ `customers`. Thêm `components/{CustomerPicker,CustomerPicker.test}.tsx` dùng chung cho tra khách hàng nhiều trang. Task 8A và 10 đều cần `getCustomer`, `useGetCustomer`: PR gộp trước thêm theo chữ ký ở Task 8A, PR gộp sau dùng lại và bỏ bản của mình. Nếu làm song song Task 8A hoặc 11, hai task đó dùng hook Task 2, không phụ thuộc component mới.

**Kiểm thử viết trước**

1. Tạo pháp nhân có tên với khoảng trắng và nháy đơn thừa. Tải lại thấy tên đã chuẩn hóa. Tìm, lọc hoạt động, phân trang, mở theo id rồi Back giữ cả trang và lọc. Kiểm URL sạch và đổi phiên không khôi phục lượt tìm cũ. Đổi tên, địa chỉ, email, mức và trạng thái. Thiếu tên hoặc địa chỉ → lỗi tại ô. Q5 chỉ lưu `active`, bỏ `q` của khách hàng và liên hệ.
2. Tạo chi nhánh không loại, chọn loại rồi xóa về null. Kiểm biên tọa độ, kể cả 0. Tìm liên hệ theo tên và số, thêm, sửa, chuyển trang. Không dùng liên hệ khác khách hàng. COORD mở CU-01 chỉ xem, vào CU-02 thêm và sửa liên hệ, không có nút ghi khách hàng hoặc chi nhánh, không thấy hay tải cấu hình. Gọi thẳng GET và PUT cấu hình với phiên và CSRF hợp lệ → 403. Kiểm cả vai trò thiếu `customer.view` không tải danh sách tham chiếu theo Q4.
3. ADMIN đọc cấu hình mặc định, sửa To/Cc, bật tắt từng sự kiện, thêm hai kiểu quy tắc D10 rồi tải lại. Kiểm email sai, sự kiện lạ, pattern trống, trường ngoài schema. COORD xem nhật ký cấu hình chỉ thấy `***`. Chuyển người hoặc chuyển id trong lúc đang tải không lộ cấu hình trước.
4. Kiểm riêng `CustomerPicker` với khách hàng ở trang 2, nhãn dự phòng khi đổi trang và khi thiếu quyền, đổi id, xóa lọc, ô bắt buộc và không gọi GET khi bị khóa.

**Làm**

| Route | Hợp đồng và quyền |
|---|---|
| `GET /customers?q=&active=`, `GET /customers/:id` | `customer.view`, trang và `CustomerDto` |
| `POST /customers`, `PUT /customers/:id` | `customer.manage`, `name,alias,register_address,email,level,active`. Mức theo `CUSTOMER_LEVELS` hoặc null |
| `GET/POST /customers/:id/branches`, `PUT /customers/:id/branches/:branchId` | Đọc `BranchDto[]` theo `customer.view`, ghi theo `customer.manage`. Tên, địa chỉ, loại, công ty CIT, vĩ độ, kinh độ |
| `GET/POST /customers/:id/contacts`, `PUT /customers/:id/contacts/:contactId` | Đọc `Page<ContactDto>` theo `customer.view`, tìm bằng `q`. Ghi theo `contact.manage`. Tên, giới tính và di động bắt buộc. Có chức danh, công việc, số văn phòng, số nhà, email |
| `GET/PUT /customers/:id/config` | Cả hai cần `customer.manage`. Đọc `CustomerConfigDto`, gửi `UpdateCustomerConfigInput`. Thiếu quyền thì không dựng thẻ cấu hình hoặc phát yêu cầu |

- Cấu hình hiện tại có `is_default` chỉ đọc. Ghi đủ `bank_notify_config` gồm `to,cc` tối đa 20 địa chỉ mỗi danh sách, `events` đủ bảy cờ theo `BANK_NOTIFY_EVENTS`, và `d10_review_rules` tối đa 50 dòng `{ match, pattern }` với `prefix` hoặc `contains`. Không tự đặt mặc định, không gửi thư.
- CU-01 dùng `useListView<Partial<ListCustomersQuery>>('CU-01')` theo Task 6. Mở chi tiết bằng cách thêm mục lịch sử mới. Sau ghi khách hàng, chi nhánh hoặc liên hệ làm mới `customers`, `equipment` và `audit` để cả chi tiết và liên hệ máy ở Task 13 đọc lại.
- `client/endpoints/customers.ts` xuất `listContacts(http: Http, customerId: number, query?: Partial<ListContactsQuery>, signal?: AbortSignal): Promise<Page<ContactDto>>`. `queries/customers.ts` xuất `useListContacts(customerId: number | null, query?: Partial<ListContactsQuery>, enabled?: boolean): UseQueryResult<Page<ContactDto>, Error>`. Khóa `['customers', 'listContacts', userId, customerId, query ?? null]`. Chỉ bật khi có id hợp lệ và `customer.view`. Task 13 dùng để tìm liên hệ theo khách hàng, tách khỏi GET liên hệ đã gắn vào máy.
- `components/CustomerPicker.tsx` xuất `CustomerPicker` và `CustomerPickerProps` gồm `value: number | null`, `onChange: (value: number | null) => void`, `fallbackLabel?: string | null`, `clearable?: boolean`, `required?: boolean`, `disabled?: boolean`, `error?: string`, `label?: string`. Các cờ mặc định false. Dùng `customers:picker.label`, `customers:picker.search`, `common:missingPermission`. Tự kiểm `customer.view` theo Q4. Thiếu quyền hoặc `disabled` thì khóa, không tải hay phát `onChange`. Tìm và phân trang bằng `useListCustomers`, giữ nhãn đã chọn theo id hoặc `fallbackLabel` khi ngoài trang. Xóa trả null nếu `clearable` và không bắt buộc. Task 12 cho xóa, Task 13 bắt buộc và truyền `equipment.customer.name` cho id hiện tại.

**Bẫy** Giao diện ẩn nhưng máy chủ vẫn phải chặn. `customers.controller.ts` dòng 146–155 đã yêu cầu `customer.manage` cho cả GET và PUT, `apps/api/test/m2/customer-config.e2e.test.ts` dòng 72–100 kiểm COORD nhận 403. Giữ kiểm hồi quy, không đổi API. Không dùng DTO danh sách làm cấu hình. Dùng `active` để ngừng khách hàng. Không gọi DELETE khi API chưa có. Không thêm tài khoản ngân hàng. Không chuyển bộ kiểm SĐT của demo sang màn thật. Không ghi dữ liệu tìm liên hệ vào URL trang hay mặc định.

**Kiểm tra xong** Chạy riêng `pnpm --filter @vpm/web e2e:real customers.spec.ts`, sau đó chạy B. **Ảnh** Danh sách có lọc, chi nhánh trống loại, COORD sửa liên hệ và cấu hình của ADMIN ở 1440×900 và 390×844. Dùng danh sách người nhận trống khi chụp.

### Task 11 – SLA-01 mức, cam kết, cấu hình và SLA-02 lịch, ngày lễ

**Phức tạp.** Issue #98. FR-M4-01–05, D17, D22, D41, D48–D50, Q4, Q5. Sau 6, 7K và 8A (dùng lại `CustomerField`, `useGetCustomer`). Hai route kiểm cùng quyền `sla.manage`. Viết lại 22/12/2026 theo mã thật. Bước 1–4 làm SLA-01, bước 5–6 làm SLA-02, tách được thành hai PR nếu chủ dự án chọn.

**Đọc trước**

- K3–K10, bảng route SLA-01 và SLA-02, Q4, Q5, Quy ước tệp cho Task 6–14 (cả bảng trạng thái chung và helper), hợp đồng `useListPreferences` ở Task 6, lệnh B.
- [`khung-crud.md`](../../thiet-ke/giao-dien/khung-crud.md) mục 3.1–3.6, đoạn cuối 3.8, mục 4 và 6.
- Đặc tả mục 4.2 (các D trên), 5.4, 6.4 (`work_calendar`, `holiday`, `sla_config`), dòng SLA-01, SLA-02 ở mục 8, 16.2 dòng 2–4.

**Hiện trạng đã kiểm tại `73ec0a6`** `M4/` là `apps/api/src/modules/m4-sla-config/`.

| Đã có, dùng lại | Chỗ |
|---|---|
| `listSlaLevels`, `slaKeys`, `useListSlaLevels(enabled?)` | `client/endpoints/sla.ts`, `queries/sla.ts:7–20`. Người dùng hiện tại: `pages/samples/SlaPage.tsx:25` (bản mẫu) |
| Schema, DTO, `SLA_CONFIG_DEFAULTS` | `packages/shared/src/schemas/sla.ts` |
| Mẫu hook ghi có `lockId`, kiểm lại thế hệ, xác nhận tải lại | `queries/teams.ts:99–208` |
| Mẫu trang: `openSeq`, chờ tải lại, 403/404, chặn callback cũ | `pages/teams/TeamsPage.tsx:90–215,332–375` |
| Mẫu ô số dạng chữ, kiểm bằng schema shared | `pages/settings/settings-form.ts:36–75` |
| `useListStations` | `queries/org.ts` |
| `CustomerField`, `CheckboxPicker`, `useGetCustomer`, `useDeniedQuery` | Do 8A tạo (`pages/users/`, `queries/customers.ts`). Chưa có trên `dev`. Trưởng nhóm đối chiếu chữ ký thật trước khi giao |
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
- **`id` và `base_version` phải lấy từ cùng một DTO.** `PUT /sla/holidays` chép giờ làm từ lịch có `calendar_id` gửi lên, không phải từ bản mới nhất (`M4/calendars.service.ts:638–660`). Ghép `id` cũ với `base_version` mới thì máy chủ nhận, và giờ làm bị đưa về bản cũ. `PUT /sla/calendars/:id` bỏ `holidays` cũng chép ngày lễ theo cách đó (`:489–501`).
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

1. Gặp 409 `STALE_VERSION`: giữ nguyên bản đang nhập, khóa nút lưu, hiện nút "Tải bản mới" trong hộp.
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
| 11-19 | Nguồn tham chiếu, câu thông báo của ca 1, 2, 4 kiểm cả vi và en. (1) Một tên khách hàng trả lỗi: chỉ ô đó hiện "Chưa tải được tên", các dòng khác và nút sửa vẫn dùng được. (2) Trạm ngoài danh sách được xem hiện câu riêng, không hiện id. (3) Cấu hình đang có sửa hợp lệ và nút Lưu mở được, nhấn Enter trong ô tìm của `CustomerField`: 0 lần gọi hook ghi. (4) Lỗi tải trạm: khóa ô trạm, có nút thử lại trong hộp | `CalendarsPage.test.tsx`, `CustomerConfigPanel.test.tsx` | Ca 1: gộp lỗi tên vào lỗi bảng → mất bảng. Ca 2: hiện id khi không tìm thấy → thấy id. Ca 3: bỏ `preventDefault()` khi Enter và đặt ô tìm trong `<form>` của cấu hình → 1 lần gọi hook ghi. Ca 4: để ô trạm mở khi GET lỗi → ô bấm được |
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
4. SLA-01: route, trang, hộp mức, khối cấu hình, `StaleVersionPanel`. Ca 11-1 đến 11-5, phần cam kết và cấu hình của 11-11, 11-13, 11-14, 11-16.
5. SLA-02: trang lịch, hộp giờ làm, `EffectiveFromField`. Ca 11-6 đến 11-9, 11-12, 11-19.
6. Hộp ngày lễ. Ca 11-10, phần lịch và ngày lễ của 11-11, 11-13, 11-16.
7. E2E, chia ca theo dữ liệu cần dựng: mức và cam kết, cấu hình khách hàng, lịch và ngày lễ, hai phiên, quyền, bố cục.
8. Đối chứng đỏ còn thiếu, `pnpm check:test-safety`, lệnh B, ảnh, mở PR.

**Kiểm tra xong** Trong lúc làm chỉ chạy tệp liên quan: `pnpm --filter @vpm/web exec vitest run <tệp> -t "<ID>:"`, `pnpm --filter @vpm/api-client exec vitest run test/sla.test.ts`, `pnpm --filter @vpm/web e2e:real sla.spec.ts`. Trước khi mở PR chạy B và `pnpm check:test-safety`. PR có bảng `ID | tệp:dòng ca | điều kiện đã bỏ (tệp:dòng) | dòng FAIL thật`.

**Chủ dự án duyệt cùng kế hoạch** Đặc tả chưa nói, kế hoạch chọn mặc định an toàn. Đổi ý thì sửa trước khi giao.

1. Không cho áp dụng sớm hơn mốc của bản đang có, vì bản đó sẽ đè lại bản sửa.
2. Chấp nhận giới hạn khi lịch sử không tăng dần theo thời điểm, không bổ sung API ở task này.
3. Hai người sửa cùng một ô hoặc cùng một ngày lễ: người lưu sau phải chọn từng mục.
4. Tên và trạng thái mức SLA: người ghi sau thắng, theo API hiện có.

**Ảnh** Bảng mức và hai nhánh cam kết, cấu hình mặc định chưa lưu, bảng lịch có một lịch chưa áp dụng, hộp ngày lễ, khối xung đột phiên bản. Hai khổ 1440×900 và 390×844, đủ vi/en.

### Task 12 – EQ-01 danh sách, bộ lọc và tra nhanh thiết bị

**Phức tạp.** FR-M3-02, 06, mục 5.3.1, D3, D37, D46–D48. Sau 9–11. Áp dụng Q4, Q5.

**Tệp được sửa** Bộ `equipment`. Dùng `CustomerPicker` và các hook đã có. Đặt tên trang danh sách là `pages/equipment/EquipmentListPage.tsx`. Tệp này xuất `EquipmentListPage()` và giữ biến `appliedQuery: Partial<ListEquipmentQuery>` dùng chung cho danh sách và nút xuất ở Task 14.

**Kiểm thử viết trước**

1. Máy ở trạm con, máy ngoài trạm, máy chưa khai chi nhánh, trạng thái, SLA. Kiểm riêng từng bộ lọc, kết hợp dòng máy và `has_sla=false`, kết quả rỗng, trang 2, đổi lọc về trang 1. So `total` với API. Không thấy hoặc đếm được máy ngoài phạm vi. Ngay ở Task 12, đi từ trang 2 có lọc tới `/tai-khoan` rồi Back, kiểm cả query đầu tiên và giao diện khôi phục đúng, URL không chứa bộ lọc. Đổi phiên rồi Back không khôi phục dữ liệu cũ.
2. Tra chuỗi giữ số 0 đầu và khoảng trắng biên. Kiểm bốn kết quả theo mục 5.3.1, kể cả null → `KHONG_CON_SU_DUNG` khi khớp một máy. Phản hồi tra mã luôn thiếu trường nhạy cảm.
3. Thiếu `customer.view` hoặc `sla.manage` thì kiểm Q4 với khách hàng, chi nhánh và mức SLA. Theo Q5, EQ-01 chỉ lưu `equipment_status`, `service_status`, `equipment_type`, `equipment_line`, `has_sla`, `has_modules`. Kiểm cả lưu rồi tải lại khi có mã tìm tự do, ID và cờ false.
4. Đối chiếu danh sách giữa WEB đủ quyền nhạy cảm, WEB thiếu quyền và APP. Không có khóa giá khi bị chặn, kể cả sau khi đổi người.
5. So query do `toEquipmentExportQuery` dựng với query danh sách đủ 13 bộ lọc, có `false`, mã có số 0 đầu và phân trang. Kiểm không sửa đối số, không lấy giá trị ô đang nhập dở.

**Làm**

- `GET /equipment` theo `ListEquipmentQuery`. Cho lọc `serial_no,terminal_no,equipment_type,equipment_line,station_id,customer_id,branch_id,equipment_status,service_status,has_modules,sla_level_id,has_sla,contract_no`. Đổi khách hàng thì bỏ chi nhánh cũ. Dùng nhãn danh mục theo locale. Dòng máy lấy từ model theo D46. Không gọi `/sla/levels` khi thiếu `sla.manage`, tên mức hiện có lấy từ `sla_level`.
- Dùng `useListView<Partial<ListEquipmentQuery>>('EQ-01')` của Task 6 với `appliedQuery`. Khi đổi lọc và về trang 1, ghi cả hai cùng lúc. Trong `client/endpoints/equipment.ts` xuất `type EquipmentExportQuery = Omit<Partial<ListEquipmentQuery>, 'page' | 'page_size'>` và `toEquipmentExportQuery(filters: Partial<ListEquipmentQuery>): EquipmentExportQuery` qua `client/index.ts`. Sao chép đúng 13 trường lọc đã áp dụng, bỏ `undefined`, giữ `false` và chuỗi nguyên dạng. Dùng chung hàm này khi dựng query list rồi thêm hai trường phân trang cho riêng list. `exportEquipmentQuerySchema` của API cũng bỏ hai trường này.
- `GET /equipment/lookup?no_type=1&code=…` (S/N), loại 2 cho Terminal No. Dùng `EquipmentLookupResponse` gồm `result,items`, id ở `LookupItem.equipment_id`. Hiện `TIM_THAY`, `KHONG_TIM_THAY`, `KHONG_CON_SU_DUNG`, `NHIEU_KET_QUA` qua bản dịch. Không chuyển sang tạo ticket thật. Xuất `lookupEquipment(http: Http, query: LookupEquipmentQuery, signal?: AbortSignal): Promise<EquipmentLookupResponse>` và `useEquipmentLookup(query: LookupEquipmentQuery | null, enabled?: boolean): UseQueryResult<EquipmentLookupResponse, Error>` ở `queries/equipment.ts`. Không gọi khi query null. Dùng `['equipment', 'lookupEquipment', userId, query]`. Nếu tách `EquipmentLookup.tsx`, xuất `EquipmentLookup` với `onOpen?: (equipmentId: number) => void`, chỉ bật mở khi được truyền callback.

**Bẫy** Không ép mã thành số, không tính lại tổng sau phân trang. Chỉ bật liên kết chi tiết và thao tác tạo máy khi Task 13 bổ sung EQ-02. Task 14 dùng lại chính bộ lọc đang áp dụng để xuất.

**Kiểm tra xong** Chạy riêng `pnpm --filter @vpm/web e2e:real equipment.spec.ts`, sau đó chạy B. **Ảnh** Bộ lọc, máy thiếu SLA và các kết quả tra nhanh ở 1440×900 và 390×844. Không chụp giá.

### Task 13 – EQ-02 chi tiết, tạo, sửa thiết bị, giá, BIOS và liên hệ

**Phức tạp.** FR-M2-03, FR-M3-01, 04, 05, D3, D37, D46–D49. Sau 12. Áp dụng Q4.

**Tệp được sửa** Bộ `equipment-detail` và `pages/equipment/*.tsx` (kể cả tra nhanh và kiểm thử) để mở chi tiết, thêm nút tạo theo quyền và giữ trang khi quay lại. Dùng lại `CustomerPicker`, `AuditTable` và hook danh sách của Task 12.

**Kiểm thử viết trước**

1. Từ danh sách hoặc tra nhanh, mở đúng máy, kiểm bảy khối kể cả giá trị null, cây module và hai lịch sử chưa có dữ liệu GĐ1. Back giữ trang và bộ lọc. Gọi thẳng chi tiết và các route con ngoài phạm vi → 404 với người có quyền chức năng. Kiểm id sai theo Task 5 và kiểm tạo máy không đăng ký `/thiet-bi/moi`.
2. Tạo máy, gán SLA từng máy, bỏ mức về null, thay trạm ngoài phạm vi → 404. Trùng serial → 409. Thử chi nhánh khác khách, mức ngừng, đổi khách khi còn liên hệ. Gắn hai liên hệ, gỡ một và đọc lại. COORD làm được phần liên hệ, không ghi được máy.
3. Với ADMIN WEB, đổi một ô thường giữ đủ bốn giá và BIOS. Đọc BIOS theo thao tác riêng có nhật ký `BIOS_PASSWORD_VIEWED`. Bỏ qua, thay nguyên văn có khoảng trắng, xóa rõ ràng. Kiểm đóng hộp và đổi người không còn giá trị cũ.
4. Với COORD, vai trò quản lý máy thiếu quyền nhạy cảm và phiên APP có quyền, kiểm JSON không có khóa giá, nhật ký che cả hai vế, không có điều khiển nhạy cảm khi thiếu quyền. Đọc BIOS → 403. Gửi thẳng một giá null hoặc BIOS → 403 với người có quyền ghi nhưng thiếu quyền nhạy cảm. Kiểm ghi bình thường vẫn giữ dữ liệu gốc.
5. Có quyền xem và quản lý máy nhưng thiếu `customer.view` hoặc `sla.manage`. Kiểm Q4 khi sửa trường khác, giữ nguyên khách hàng, chi nhánh, liên hệ và mức SLA, không tải nguồn bị cấm.

**Làm**

- `GET /equipment/:id` → `EquipmentDetailDto`. Hiện đủ bảy khối dưới đây. Quyền đọc `equipment.view`.

| Khối | Nguồn |
|---|---|
| Cơ bản, lắp đặt (2 khối) | DTO chi tiết, tham chiếu lồng như Task 2, ngày, hệ điều hành, hợp đồng, bảo hành, ghi chú |
| Liên hệ | `contacts` hoặc `GET /equipment/:id/contacts` → `ContactDto[]`. `contact.manage` được PUT cùng đường dẫn với `{ contact_ids }` đủ danh sách, tối đa 200. Tìm theo khách hàng của máy |
| Cây module | `GET /equipment/:id/modules` → `EquipmentModuleNodeDto[]`, đọc `children`, cho phép serial trống |
| Nhật ký thay linh kiện | Trạng thái chưa có dữ liệu đến GĐ3. Chưa có route riêng |
| Lịch sử ticket | `GET /equipment/:id/tickets` → `Page<never>` rỗng ở GĐ1 |
| Nhật ký thay đổi | `GET /equipment/:id/log` → `Page<AuditLogDto>`, chỉ gửi phân trang |

- Từ EQ-01 mở hộp thoại hoặc ngăn kéo tạo ngay trên `/thiet-bi` khi có `equipment.manage`. Không thêm route. Tạo thành công dùng `EquipmentDetailDto.id` trả về để đi tới `/thiet-bi/:id`. Danh sách và tra nhanh đều mở chi tiết bằng điều hướng thêm mục lịch sử, giữ nguyên bản nhớ Task 12. Quyền này cho phép `POST /equipment`, `PUT /equipment/:id` theo `createEquipmentSchema`, `updateEquipmentSchema`. Gửi đủ trường thay thế, gồm serial, mã model, khách hàng và trạm bắt buộc. Không gửi các đối tượng đọc, `equipment_line` hay `module_count`. Dùng `has_bios_password` làm chỉ báo, không suy ra quyền.
- Trên web có `equipment.view_sensitive` mới hiển thị giá và nút xem riêng `GET /equipment/:id/bios-password` → `EquipmentBiosPasswordDto`. Không tải trước. Phân biệt giá bị bỏ khỏi DTO và giá null. Thiếu khóa giá trên bản đọc thì không tự điền null vào PUT. Thu hồi dữ liệu cũ khi nhận 403 hoặc 404, kể cả khi có dữ liệu trong cache. Khi được phép sửa giá, gửi đủ `list_price,sales_price,settlement_price,cost_price`. Bỏ `bios_password` để giữ, gửi null khi xác nhận xóa, không trim khi đặt mới.
- Dùng `useListContacts` Task 10 để tìm, `AuditTable` Task 6 để đọc nhật ký. Các khóa trong `queries/equipment-detail.ts` có dạng `['equipment', tênHàmĐọc, userId, id, ...]` với `getEquipment`, `getEquipmentModules`, `getEquipmentContacts`, `getEquipmentTickets`, `getEquipmentLog`. Hai danh sách phân trang nối thêm query. Ghi máy, liên hệ và đọc BIOS có ghi nhật ký thì làm mới `equipment` và `audit`. Không lưu BIOS trong cache.

**Bẫy** PUT thiếu giá của người đủ quyền có thể xóa giá. Người thiếu quyền không gửi cả khóa rỗng. APP không nhận giá kể cả ADMIN. Kiểm cả cache, DOM, hộp thoại và lỗi khi đổi quyền. Không thêm API thay linh kiện giả.

**Kiểm tra xong** Chạy riêng `pnpm --filter @vpm/web e2e:real equipment-detail.spec.ts`, sau đó chạy B. **Ảnh** Bảy khối, cây module, gắn liên hệ và màn thiếu quyền nhạy cảm ở 1440×900 và 390×844. Không chụp giá hoặc BIOS.

### Task 14 – EQ-03 nhập ba loại tệp và xuất từ EQ-01

**Phức tạp.** FR-M1-09, FR-M3-03, 07, D3, D52–D54. Sau 13.

**Tệp được sửa** Bộ `excel`, `client/http.ts`, `packages/api-client/test/http.test.ts`, `pages/equipment/*.tsx` (gắn nút xuất ở `EquipmentListPage.tsx` và kiểm thử), `apps/api/test/helpers/{web-server,web-excel}.ts`, `e2e/real/fixture.ts`. Dùng thư viện Excel đã có ở gói API để dựng và đọc tệp kiểm thử qua fixture. Không thêm thư viện Excel vào web.

**Kiểm thử viết trước**

| Ca | Kết quả cần kiểm |
|---|---|
| Tải mẫu ba loại, tệp sai định dạng, quá 10 MB, quá 20.000 dòng | Đúng tệp xlsx và tiêu đề tiếng Việt. Báo lỗi dịch được, gồm 413 hoặc 400 theo API. Không ghi |
| Nhập thử rồi đổi tệp, loại, chế độ hoặc tùy chọn chi nhánh | Xóa kết quả cũ, yêu cầu chạy thử lại. Không cho gửi hai lần khi đang chạy |
| Mã chuỗi có số 0 đầu và ô số, một dòng lỗi | Giữ mã chuỗi. Dịch `CELL_MUST_BE_TEXT` đúng dòng, cột. `VALID_ONLY` chỉ nhập phần hợp lệ, `ALL_OR_NOTHING` không ghi khi còn lỗi |
| Hai dòng cùng chi nhánh mới, khác giá trị địa chỉ | Bật tạo với đủ hai quyền. Chạy thử liệt kê một chi nhánh và cảnh báo `BRANCH_VALUE_MISMATCH`, bộ đếm ghi bằng 0. Nhập thật cùng tùy chọn tạo đúng một. Tắt tạo → `REF_NOT_FOUND` |
| Một máy có một dòng module sai, máy khác hợp lệ | `VALID_ONLY` bỏ cả máy lỗi, hiện cả `EQUIPMENT_HAS_ERRORS` với cột null. Máy hợp lệ thay toàn bộ module một cấp. Không mất module máy lỗi |
| Nhập liên hệ đã có và liên hệ mới | Giữ liên kết cũ, không nhân đôi liên hệ đã khớp, thêm đúng liên kết mới. Máy ngoài trạm và máy không có cho cùng `REF_NOT_FOUND` khi nhập module, liên hệ |
| COORD xuất theo bộ lọc trang 2, không có quyền nhập | Xuất toàn bộ tập lọc trong trạm, không giới hạn theo trang. Không có bốn cột giá và BIOS. Tải mẫu và nhập trực tiếp → 403 |
| Thiếu `customer.manage` bật tạo chi nhánh, thiếu `equipment.view_sensitive` gửi cột giá hoặc BIOS | Cả chạy thử và nhập thật bị chặn 403. So cả mẫu theo quyền. Với ADMIN WEB tệp xuất có giá, luôn bỏ BIOS |

**Làm**

- Mở rộng `createHttp` hỗ trợ FormData và trả Blob khi thành công, giữ xử lý JSON lỗi cả khi tải tệp, 401 theo thế hệ phiên, hủy yêu cầu và CSRF. Không gán Content-Type cho FormData để trình duyệt đặt boundary. Thu hồi object URL sau tải. Bổ sung `RequestOptions.responseType?: 'json' | 'blob'`, mặc định JSON. Giữ `Http.onForbidden` Task 5. `client/endpoints/excel.ts` xuất `exportEquipment(http: Http, query: EquipmentExportQuery, signal?: AbortSignal): Promise<Blob>`.
- `GET /equipment/import/template?kind=…` với `equipment`, `modules` hoặc `contacts` và các lệnh nhập cần `equipment.manage`. Gửi `file,mode,dry_run` vào `POST /equipment/import`, `/equipment/import-modules`, `/equipment/import-contacts`. Boolean dạng chuỗi `true` hoặc `false`. Riêng thiết bị có `create_missing_branches`, mặc định tắt, cần thêm `customer.manage` để bật.
- Hiện rõ cảnh báo thay toàn bộ cấu hình từng máy trước khi nhập module. Yêu cầu gom đủ dòng cùng máy. Chạy thử trước, xác nhận nhập thật cùng tệp và tham số, chỉ đổi `dry_run`. Hiện `ImportResult` gồm `total_rows,valid_rows,imported_rows,created,updated,branches_created,errors,warnings`. Phân biệt dự kiến và đã tạo. Dùng `translateImportIssue(t, item)` Task 3 cho cả `errors` và `warnings`. Sau nhập thật, kể cả ghi một phần, làm mới `['equipment']`, `['customers']` và `['audit']` theo K7, gồm cả chi tiết máy, module, chi nhánh và liên hệ.
- `GET /equipment/export` cần `equipment.view`, gọi `exportEquipment(http, toEquipmentExportQuery(appliedQuery), signal)` ngay tại EQ-01. Không lấy từ `filters_json` hay gửi `page,page_size`. Vượt 50.000 dòng → 400 `VALIDATION_FAILED`, hướng dẫn lọc hẹp hơn. Giữ ca kiểm giới hạn trong API, dùng tệp nhỏ ở trình duyệt.
- Cho Task 15, bổ sung vào `e2e/real/fixture.ts` hai fixture `makeWorkbook(rows: ExcelCell[][]): Promise<Buffer>` (dòng đầu là tiêu đề) và `readWorkbook(file: Buffer): Promise<ExcelCell[][]>` (trang tính đầu, gồm tiêu đề). Xuất `type ExcelCell = string | number | boolean | Date | null`. Qua IPC dùng `serialization: 'advanced'` để giữ Buffer và Date; đầu nhận nhận về `Uint8Array` thuần nên phải bọc `Buffer.from(...)` trước khi `makeWorkbook` trả kết quả và trước khi `readWorkbook` xử lý. `web-excel.ts` dùng `writeXlsxFile` và `readSheet` như kiểm thử M3, giữ kiểu ô. Không đưa dữ liệu tệp ra đĩa hay log.

**Bẫy** HTTP 200 vẫn có thể chứa lỗi dòng. Không tự gộp chi nhánh, đếm số ghi từ `valid_rows` hay bỏ tùy chọn ở lượt nhập thật. Không lưu tệp hoặc nội dung ô trong cache bền, log, ảnh hay kho.

**Kiểm tra xong** Chạy riêng `pnpm --filter @vpm/web e2e:real excel.spec.ts`, sau đó chạy B. **Ảnh** Chọn ba loại nhập, chạy thử có lỗi và cảnh báo, xác nhận thay module, kết quả và nút xuất theo quyền ở 1440×900 và 390×844.

---

### Task 15 – Kiểm thử liên màn và đối chiếu hai bản build

**Vừa.** Sau 8B và 14. Không kiêm issue sửa lỗi ngoài phạm vi.

**Tệp được sửa** `e2e/real/{quan-tri-gd1,phan-quyen-gd1}.spec.ts`, `test/build-no-mock.test.ts`, `routes/management.test.tsx`. Bằng chứng và báo cáo ở issue, PR.

**Kiểm thử viết trước**

1. Lập bảng kỳ vọng độc lập theo 15 dòng route, đối chiếu khóa và thứ tự menu (kể cả màn không lên menu), tiêu đề, quyền mở thẳng, nội dung và API phát ra cho từng màn ở cả hai ngôn ngữ. Bỏ một route, bỏ điều kiện quyền hoặc để lẫn trang mẫu phải làm kiểm thử đỏ. Không sinh kỳ vọng từ chính danh sách route đang kiểm. Đối chiếu `authRoutes`, `accountRoutes` và `managementRoutes` với bảng độc lập. Thử cả id sai, đường dẫn nhập tĩnh và `/thiet-bi/moi` không tồn tại.
2. Qua UI thật, ADMIN tạo trạm cha và con, tạo người dùng và trưởng nhóm, cấp lại mật khẩu. COORD đổi mật khẩu bắt buộc, đổi trưởng nhóm trạm con. ADMIN lập khách hàng, chi nhánh, mức SLA, lịch có lễ, gán dòng máy, chạy thử và nhập máy. COORD vào CU-01 chỉ xem, thêm và sửa liên hệ ở CU-02 mà không thấy hay tải cấu hình, gắn liên hệ, lọc máy, xuất Excel, đọc nhật ký. Đối chiếu thay đổi sau tải lại và số ghi với dữ liệu dựng ban đầu.
3. ADMIN chuyển máy ra ngoài phạm vi. COORD tải lại danh sách, mở URL cũ, xem nhật ký và xuất lại. Không còn dòng hoặc số đếm của máy. Kiểm đăng xuất, đổi người, Back và hai tab. Thử vai trò tự tạo không cùng bộ quyền với vai trò mặc định. Kiểm Q4 khi thiếu quyền đọc nguồn, Q5 trên PUT tùy chọn và hai vế `username` dạng email theo `user.manage` trên AD-05. Thêm ca giữ cùng user id, rút quyền hoặc thu hẹp trạm khi hộp thoại đang mở, kích hoạt đọc lại phiên qua 403 `FORBIDDEN` hoặc trở lại tab sau mốc kiểm phiên và kiểm phản hồi chậm không phục hồi dữ liệu. Kiểm Back ở CU-01, EQ-01 và dùng `makeWorkbook`, `readWorkbook` của Task 14 cho nhập, xuất.
4. Mở bản thường không có MSW, tài khoản mẫu, ảnh mẫu, màn chỉ xem hoặc API ticket. Build demo và đi lại luồng thư → giao → KTV xử lý, ký → điều phối xem → ngân hàng ký, cả nhánh trả lại. Bảo toàn các ca của #61.

**Làm** Bổ sung các ca liên màn và kiểm ranh giới build. Dùng dữ liệu tự dựng mới mỗi lần. Có lỗi ở màn nào thì trưởng nhóm giao lại đúng task hoặc mở issue sửa riêng. Không thay đổi kết quả mong đợi cho khớp lỗi.

**Bẫy** Ca đã xanh trên mã gộp là hồi quy. Chứng minh phép kiểm bằng tình huống đối chứng sai. Không dùng MSW cho bản thật, không dùng cookie ADMIN cho bước COORD. Không dùng lại `dist/` demo để nghiệm thu bản thường.

**Kiểm tra xong** Chạy riêng `pnpm --filter @vpm/web e2e:real quan-tri-gd1.spec.ts phan-quyen-gd1.spec.ts`, sau đó chạy B từ đầu. **Ảnh** Mỗi màn có ít nhất một ảnh ở 1440×900 và một ảnh ở 390×844 trên bản thường cuối đợt. Ghi màn, vai trò và ngôn ngữ. Trưởng nhóm tự đi lại hai luồng và kiểm ảnh.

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

- 18/18 task đã gộp vào `dev` (vẫn 15 màn), gồm một PR máy chủ (Task 1), một PR khung dùng chung (Task 7K), hai PR riêng cho AD-02 (Task 7A), AD-06 (Task 7B), hai PR cho AD-01 (Task 8A, 8B) và hai PR riêng cho EQ-01 (Task 12), EQ-02 (Task 13). Không còn lỗi **Phải sửa**.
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
| 8B. AD-01 Vai trò | phức tạp | `gemini-4-neon-high` | Astra + Terra + BM | Bộ quyền, vai trò được bảo vệ, đọc lại phiên | 8A |
| 9. AD-03, AD-04 | vừa | `gemini-4-neon-medium` | Sol + Terra | Schema cố định, kiểm được từng giới hạn | 6 |
| 10. CU | phức tạp | `gemini-4-neon-high` | Astra + Terra + BM | Quyền đọc, ghi khác nhau và cấu hình nhạy cảm | 6, 7K |
| 11. SLA | phức tạp | `gemini-4-neon-high` | Astra + Terra | Phiên bản độc lập, thay lịch, lễ và thời điểm áp dụng | 6, 7K, 8A |
| 12. EQ-01 | phức tạp | `gemini-4-neon-high` | Astra + Terra + BM | Phạm vi, 13 bộ lọc, tra mã và dữ liệu theo quyền | 9–11 |
| 13. EQ-02 | phức tạp | `gemini-4-neon-high` | Astra + Terra + BM | Bảy khối, ghi thay thế, giá, BIOS và liên hệ | 12 |
| 14. EQ-03, xuất | phức tạp | `gemini-4-neon-high` | Astra + Terra + BM | Tệp, CSRF, quyền bổ sung và ghi theo nhóm máy | 13 |
| 15. Kiểm liên màn | vừa | `gemini-4-neon-medium` | Sol + Terra + BM | Ma trận và kết quả đã nêu, chỉ thêm kiểm thử | 8B, 14 |

**Thứ tự và giải xung đột**

- Khởi động 1–4 độc lập. 5 chờ đủ 1–4, tiếp đến 6. Sau 6, chạy 7A và 9. Khi cả hai đã gộp, chạy 7K. Sau 7K, chạy 7B → 8A → 8B song song với 10. Sau 8A, chạy 11 song song với 8B và 10. Khi 9–11 đã gộp, chạy 12 → 13 → 14. Task 15 chờ cả 8B và 14. Mỗi nhánh có worktree riêng. Tránh chạy nhiều bộ e2e trên máy thiếu RAM.
- Giữa Task 2 và 3, PR gộp sau đồng bộ khóa `samples:customers.columns.level` và `samples:customers.levels.{VIP,MEDIUM,NORMAL}` vi/en và kiểm lại bản mẫu. Tệp chung của các task song song 7A, 7B và 8A–14 là `packages/api-client/src/index.ts`. Task 8A và 10 còn chung `endpoints/customers.ts`, `queries/customers.ts`. Chỉ thêm export của tệp mình. PR gộp sau hợp nhất `dev` mới nhất, giữ đủ export mỗi nhóm đúng một lần, chạy lại B. Không sửa chung router, menu, `nav.json`, `errors.json` hoặc fixture ngoài phân công. Nếu cần thay giao diện chung, trưởng nhóm xếp nối tiếp trước khi giao.
- Chủ dự án gộp Task 1 (migration và kiểm quyền), 4 (CI), 5 (điều hướng theo quyền) và mọi PR đụng mã phân quyền, migration hay tệp cần duyệt theo `AGENTS.md` mục 6. Đối chiếu cả quyền trên web và logic che dữ liệu. PR còn lại trưởng nhóm gộp khi CI xanh và soát đạt. Worker không tự gộp.

**Vòng soát**

- Lượt đầu soát toàn diff. Lượt 2–3 chỉ kiểm mục chưa đóng và diff mới từ lượt trước. Lỗi cùng loại báo một lần. Lỗi có từ trước ghi issue riêng.
- Chỉ chuyển người sửa sớm sau lượt 2 khi worker sửa sai cùng một mục hai lần hoặc cần thiết kế lại. Hết lượt 3 còn **Phải sửa** thì dừng, báo và hỏi chủ dự án trước khi xử lý tiếp. Không tự hạ nhãn.
- Khi chuyển người sửa, trưởng nhóm giao lỗi khoanh vùng cho `gpt-6.2-sol` high, lỗi kiến trúc cho `gpt-6.3-astra` high. Model đã soát PR không tự sửa lỗi mình bắt, trừ lỗi kiến trúc cần Astra trên PR do Astra soát: vẫn giao Astra, ghi rõ trong PR, phần sửa do reviewer Opus soát. Người được giao sửa trong worktree, không commit hay push. Trưởng nhóm tự kiểm đỏ → xanh và CI.
- Không dùng Carbon. Nếu Sol hoặc Astra hết hạn mức khi soát mã agy, dùng reviewer Sonnet cho việc vừa, Opus cho việc phức tạp. Nếu Gemini hết hạn mức, báo chủ dự án, tiếp tục trên cùng nhánh bằng Codex theo độ khó, sau đó mới đến Claude qua agy. Mã Codex viết do reviewer Sonnet soát việc vừa, Opus soát việc phức tạp. Giữ nguyên nguyên tắc khác họ model và ghi rõ mọi thay đổi người làm, người soát trong báo cáo.

### Prompt giao việc mẫu

Chép nguyên task, bộ tệp tương ứng, K7, chữ ký và khóa dùng chung từ các task nguồn, kết luận Q, bẫy của task, cảnh báo chữ viết cứng trong Ràng buộc chung cho mọi màn và lệnh kiểm tra vào issue.

> Đọc `AGENTS.md`, `REVIEW.md` và issue #<số>. Làm Task <N> trong `docs/plans/gd1/1-4-giao-dien-quan-tri.md`. Đọc mục Quyết định kỹ thuật, bảng route, Ràng buộc chung, Điểm cần soát, task phụ thuộc và các mục đặc tả liên quan. Đối chiếu controller và kiểu shared trước khi viết. Với giao diện, đọc phần A của `ung-dung-web.md` và `DESIGN.md`. Dùng skill `ui-ux-pro-max` nếu có, theo DESIGN.md khi khác nhau. Chú ý ngay từ đầu các bẫy <chép bẫy của task>. Tạo nhánh `gd1/<số>-<mô-tả>` từ `dev`. Chỉ sửa tệp được giao. Viết và chạy kiểm thử đỏ trước, rồi viết mã và chạy đủ <chép từng lệnh A hoặc B>. Dán kết quả đã loại bí mật và ảnh hai khổ nếu có giao diện. Chỗ chưa rõ dừng phần đó và hỏi trong issue. Lỗi môi trường hoặc công cụ quá 15 phút thì commit phần đã làm, push nhánh task và báo hiện tượng. Mở PR vào `dev` theo mẫu, ghi `Closes #<số>`, căn cứ, rủi ro, hoàn tác và câu hỏi còn mở. Không tự gộp. Báo `ĐẠT` hoặc `CHƯA ĐẠT` kèm lý do và `TIẾP THEO`.
