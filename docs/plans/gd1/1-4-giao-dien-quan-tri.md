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
| K7 | Khóa truy vấn gồm người xem, tài nguyên, id, bộ lọc và trang nếu có. Truyền `signal` qua client. Khi đọc lại `/me` thấy đổi phiên, mất quyền hoặc thu hẹp trạm, hủy truy vấn cũ, xóa dữ liệu không còn được thấy và đóng biểu mẫu liên quan. Chống phản hồi cũ đến trễ, kể cả cùng id người dùng. Ghi xong làm mới cả danh sách, chi tiết, lựa chọn liên quan và nhật ký. |
| K8 | Dùng `Page<T>` cho người dùng, nhật ký, khách hàng, liên hệ khách hàng, thiết bị, lịch sử ticket và nhật ký máy. Gửi `page` từ 1, `page_size` mặc định 50, tối đa 200. Hiện đúng `total`. Đổi lọc về trang 1. Tra cứu tham chiếu phải tìm được cả trang sau. Danh sách nhỏ trả mảng như controller. Không tự thêm phân trang vào hợp đồng mảng. |
| K9 | Trường gửi theo schema đầu vào, tách khỏi DTO đọc. Giữ `false`, `0`, `null` và trường bỏ qua đúng nghĩa. Thời điểm hiện `dd/MM/yyyy HH:mm` theo `+07:00`. Ngày thuần giữ `YYYY-MM-DD` khi gửi, không đổi ngày qua UTC. Mã nghiệp vụ giữ nguyên khi truyền. |
| K10 | Hai bộ chữ `i18n/{vi,en}/<khu-vực>.json`. Dịch lỗi theo `code`, mã lạ dùng `errors:UNKNOWN`. Dùng đường dẫn trường đã kiểm để đặt lỗi dưới ô. Không in `message`, JSON lỗi, token hay nội dung trường bí mật. Không đưa mật khẩu, BIOS vào Query cache, kể cả biến và kết quả mutation. Giữ trong bộ nhớ cục bộ tối thiểu, xóa khi đóng, đổi bản ghi hay kết thúc phiên. |

### Bảng route bản thường

Giữ các đường dẫn đã có. Trang con dùng id nguyên dương. Cột `nav` ghi khóa tiêu đề ở cả hai ngôn ngữ. Menu trái dùng cùng khóa, xếp theo `order` tăng dần sau khi lọc quyền. Dấu – là màn không có mục riêng trên menu. Các thao tác bên trong còn kiểm theo task.

| Màn | Đường dẫn web | Quyền | `nav` | `order` | Task |
|---|---|---|---|---|---|
| AUTH-01 | `/dang-nhap` | Công khai | `nav:login` | – | 5 |
| AUTH-02 | `/tai-khoan` | Đã đăng nhập. Khi buộc đổi mật khẩu chỉ mở phần đổi mật khẩu và đăng xuất | `nav:account` | 120 | 5 |
| AD-01 | `/nguoi-dung` | `user.manage` hoặc `role.manage`, tách hai thẻ | `nav:users` | 40 | 8 |
| AD-02 | `/tram` | `station.manage` | `nav:stations` | 50 | 7 |
| AD-03 | `/danh-muc` | `catalog.manage` | `nav:catalog` | 70 | 9 |
| AD-04 | `/cau-hinh` | `settings.manage` | `nav:settings` | 80 | 9 |
| AD-05 | `/nhat-ky` | `audit.view` | `nav:audit` | 110 | 6 |
| AD-06 | `/nhom-ktv` | `team.manage` theo mục 8. `team.view` riêng chỉ cho phép đọc API nhóm theo phạm vi | `nav:teams` | 60 | 7 |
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
| Q4 | **✔ Đã chốt 18/12/2026:** Giữ quyền API, không thêm endpoint tra cứu. Chỉ tải tham chiếu khi đủ quyền theo `me.permissions`. Khi thiếu, khóa ô chọn, giữ giá trị hiện có và dùng tệp ngôn ngữ để nêu rõ quyền cần cấp thêm. | 7, 8, 10–13, 15 |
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
- **Ảnh** đính vào PR, không đưa vào kho. Mỗi cảnh ghi trong task chụp ở **1440×900 và 390×844**. Từ Task 3, mỗi PR giao diện có ví dụ cả vi và en. Kiểm thêm 1280×800, 360×740 bằng Playwright. Đo cả trang, thẻ, hộp thoại và ngăn kéo. Không cuộn ngang, không cắt chữ, ô cuối và nút lưu không bị che. Ô nhập điện thoại từ 16px, vùng bấm ít nhất 48×48px.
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
- Tách đọc header khỏi `actorFrom`. Controller login truyền cùng giá trị K3 cho nhật ký đăng nhập và `SessionService.create` trong giao dịch hiện có. `validate` trả `AuthSessionContext.clientType`, guard đặt `req.authSession`. `actorFrom` và `callerFrom` dùng loại phiên. Thiếu ngữ cảnh phiên trên đường cần đăng nhập thì từ chối. Giữ nguồn `SYSTEM` và `EMAIL`.
- M3 đã dùng `caller.actor.source`. Trong `AuditController.list`, trả 401 `UNAUTHENTICATED` nếu thiếu `req.user` hoặc `req.authSession`. Chỉ cho thấy giá khi có `equipment.view_sensitive` và phiên WEB, kể cả ADMIN. Không thay bộ lọc trạm. Không cần thêm loại client vào `MeDto`.
- Trong SELECT SQL tham số hóa, chỉ thêm nhánh che khi `!canManageUser` và `entity = 'user' AND field = 'username'`. Kiểm riêng mẫu email trên `old_value` ở `oldValueSelect` và `new_value` ở `newValueSelect`. Giữ điều kiện che `email`, `phone` hiện có. Dùng mẫu nhận diện email đang có ở `apps/api/src/common/mask-pii.ts` làm căn cứ, kiểm tương thích PostgreSQL. Giữ giao dịch đọc và `whereClause` chung.

**Bẫy** Các ca cũ đặt `app` trên yêu cầu nghiệp vụ. Cho `createAndLoginUser` trong `apps/api/test/helpers/rbac.ts` nhận loại client tùy chọn. Chuyển khâu dựng phiên sang login APP, giữ toàn bộ kiểm tra cũ. Ca WEB gửi `app` và APP gửi `web` phải cùng đỏ trên cách đọc header cũ. Không in cookie, mật khẩu hay thân phản hồi khi kiểm thất bại (#86). Dùng chung một điều kiện nhận diện cho hai vế sẽ che cả tên thường. Không sửa tên tài khoản ở API khác, không sửa dữ liệu ghi, không đổi `filters_json`.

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

| Hàm cũ giữ tên | Kiểu mới lấy từ `@vpm/shared` |
|---|---|
| `listCustomers`, `listBranches` | `Partial<ListCustomersQuery>` → `Page<CustomerDto>`, theo id khách hàng → `BranchDto[]` |
| `listEquipment` | `Partial<ListEquipmentQuery>` → `Page<EquipmentListItemDto>`. Truyền đủ bộ lọc Task 12 |
| `listSlaLevels` | `SlaLevelDto[]`, hai nhánh cam kết đều có thể null |

- Đổi cả query schema trong handler sang shared. Dựng đủ DTO và thời điểm từ `seeded_at`. Đổi nơi đọc tên phẳng sang `customer.name`, `station.name`, `branch?.name`, `branch?.address`. Khi tạo bản sao ticket mẫu, giữ tên trường của ticket và kiểm giá trị có thể null trước khi chuyển. Tăng `MOCK_DB_VERSION` khi đổi cấu trúc lưu.
- Chỉ giữ `signature_stage` nội bộ trong `mock/db` cho luồng ticket mẫu M5. Handler khách hàng dựng đúng các trường DTO. Trong `pages/samples/CustomersPage.tsx` thay cột “Kiểu ký” bằng `level`, thay khóa `samples:customers.columns.signatureStage` bằng `samples:customers.columns.level` và kiểm cả trường hợp trống.

**Bẫy** Không ép kiểu để giấu thiếu trường. Không đổi quy tắc ticket hay thêm giá vào dữ liệu mẫu.

**Kiểm tra xong** Chạy riêng `pnpm --filter @vpm/web e2e trang-mau.spec.ts luong-tron-ven.spec.ts`, sau đó chạy A. **Ảnh** Ba trang mẫu, cột mức khách hàng và tạo ticket chọn máy ở 1440×900 và 390×844.

### Task 3 – Tệp tiếng Anh và dịch lỗi dùng chung

**Vừa.** FR-M1-07, #61, thiết kế A2–A3.

**Tệp được sửa** `i18n/{index.ts,api-error.ts,resources.test.ts,api-error.test.ts,vi/errors.json,vi/auth.json,en/*.json}`, `components/{ErrorState,LanguagePicker,TicketHistory,TicketHistory.test}.tsx`, `pages/LoginPage.tsx`, `mock/browser.ts`, `mock/ui/{en.json,photo.en.json,PhotoSource.tsx,PhotoSource.test.tsx}`, `e2e/ngon-ngu-mau.spec.ts`. Chỉ tạo tệp en đối ứng các namespace hiện có. Task sau tự thêm cặp tệp của mình.

**Kiểm thử viết trước**

- So cây khóa, số lượng biến nội suy và chuỗi không rỗng giữa hai bộ, kể cả tệp mẫu riêng. Kiểm trực tiếp JSON để fallback vi không che khóa thiếu. Xóa thử một khóa en hoặc đổi tên biến phải đỏ.
- Duyệt `API_ERROR_CODES`, mọi mảng `M1_*_ERROR_CODES`, M2, M3, lỗi và cảnh báo Excel trong `packages/shared/src/api.ts` ở cả hai ngôn ngữ. Thử 422 D45, `AUDIT_RANGE_INVALID`, `PASSWORD_POLICY`, 429 có và không có `details.reason='LOCK_TIMEOUT'`, mã lạ, lỗi mạng và lỗi có dữ liệu nhạy cảm giả trong message.
- Đổi ngôn ngữ khi đang hiện lỗi, nhãn thay ngay. Kiểm `TicketHistory` cả bảng và thẻ với `LEFT`, `RIGHT`, null. Trong `mock/ui/PhotoSource.test.tsx` tự đăng ký bundle `demo` vi/en cho i18n của kiểm thử, kiểm bản dịch và nhãn ảnh khi đổi ngôn ngữ. Playwright chuyển vi → en ở `/dang-nhap`, kiểm lỗi đăng nhập sai, đăng nhập KTV, mở lịch sử và bộ chọn ảnh ở `/viec-cua-toi/:id`. Đăng xuất về `/dang-nhap` rồi chuyển lại vi và kiểm nhãn.

**Làm** Nạp hai glob riêng theo namespace, mặc định và dự phòng vi. Cung cấp hàm dịch theo mã cho `ErrorState`, biểu mẫu và lỗi từng dòng. Dùng `coord:towers.LEFT` và `coord:towers.RIGHT` cho lịch sử. Dịch nhãn, tiêu đề tab, trợ năng và gợi ý. Chỉ đăng ký hai bundle `demo` trong `mock/browser.ts` khi chạy mẫu. `PhotoSource.tsx` chọn `photo.vi.json` hoặc `photo.en.json` theo `i18n.language`, kể cả tiêu đề, nhãn và alt. Đặt bộ chọn ngôn ngữ ở trang đăng nhập. Giữ lựa chọn trong tab khi chạy demo. Task 5 gắn lựa chọn vào phiên thật.

**Bẫy** Không dùng thông báo tiếng Anh từ API làm bản dịch. Không dịch mã khi gửi. Không đưa khóa có tên tài khoản mẫu vào glob thường.

**Kiểm tra xong** Chạy riêng `pnpm --filter @vpm/web e2e ngon-ngu-mau.spec.ts`, sau đó chạy A. **Ảnh** Lỗi, lịch sử và bảng chọn ảnh vi/en ở 1440×900 và 390×844 trên bản mẫu.

### Task 4 – Playwright gọi API thật và chạy trong CI

**Phức tạp.** K2, K4, #61, #86. **Chủ dự án gộp** do sửa CI.

**Tệp được sửa** `apps/web/{package.json,vite.config.ts,playwright.config.ts,playwright.real.config.ts,README.md}`, `e2e/{helpers.ts,real/fixture.ts,real/smoke.spec.ts}`, `apps/api/{tsconfig.web-test.json,test/helpers/web-server.ts,test/helpers/test-app.ts}`, `.github/workflows/ci.yml`.

**Kiểm thử viết trước**

1. Mở bản thường, đi qua proxy tới `GET /api/v1/health`, kiểm JSON có `db='ok'`. `GET /me` chưa đăng nhập trả 401. Đăng nhập qua HTTP cùng ngữ cảnh trình duyệt, tải lại đọc đúng người. Ghi sai Origin, thiếu hoặc sai CSRF → 403. Ghi hợp lệ → đọc lại thấy thay đổi. Chạy khi thiếu proxy phải đỏ.
2. Bản thường không có controller MSW trong trình duyệt, nút tài khoản mẫu hay yêu cầu `/__mock`. Hai ca liên tiếp trong cùng spec dùng cùng preview và API, ca sau không thấy dữ liệu hay phiên ca trước, vẫn có đủ dữ liệu mặc định. Kiểm cổng proxy không đổi khi chuyển sang cấu hình riêng cho ca 429. Không dựa vào thứ tự tệp, không dùng `page.route` trả dữ liệu cho ca nghiệm thu.
3. Tạo trang kiểm có hộp thoại tràn ngang nhưng tài liệu gốc không tràn. Hàm đo mới phải bắt được (#61). Kiểm vùng chạm sau khi mở xong, giữ sai số làm tròn 0,01px của helper cũ.

**Làm**

- Giữ `e2e` cho demo ở cổng 4173, loại thư mục `e2e/real/` khỏi lượt đó. Trong `apps/web/package.json`, script `e2e:real` tự chạy `pnpm --filter @vpm/shared build && pnpm --filter @vpm/email-parser build` trước `pnpm --filter @vpm/api exec tsc -p tsconfig.web-test.json`, rồi `pnpm --filter @vpm/web build` và cuối cùng `playwright test --config playwright.real.config.ts`. Nối bằng `&&`, chuyển đối số chọn spec cho Playwright. Chỉ thu `e2e/real/*.spec.ts`. Không chạy đồng thời hai build cùng `dist/`.
- `apps/api/tsconfig.web-test.json` kế thừa `tsconfig.build.json`, đặt `rootDir: "."`, `outDir: "dist/web-test"`, gồm `src` và `test/helpers/web-server.ts` cùng các phụ thuộc. Chạy `node dist/web-test/test/helpers/web-server.js` từ gốc gói API. Chọn `apps/api/dist/web-test` vì ESLint và Prettier đã bỏ qua `dist/`, tách khỏi `dist/main.js` và `findApiPackageRoot()` vẫn tìm được gốc API từ `dist/web-test/src/config` trong năm lượt.
- Đặt `workers: 1`. Fixture cấp worker khởi động `vite preview` **một lần** ở cổng web riêng (ví dụ 4174), chuyển tiếp `/api` đến cổng loopback cố định của worker. Không dùng lại tiến trình lạ. Truyền `APP_ORIGIN` đúng K2. Thêm tùy chọn cổng cho `createTestApp` trong `apps/api/test/helpers/test-app.ts`, mặc định vẫn là 0 trên `127.0.0.1` cho các bộ cũ.
- Dùng chung một NestApplication và PGlite trong bộ nhớ đã chạy migration thật cho các ca thường trong cùng tệp spec. Đóng cả hai cuối tệp. Chỉ dựng lại `createTestApp` trong tệp khi đổi môi trường, như bật `LOGIN_RATE_LIMIT_PER_MIN` riêng cho ca 429 rồi trả về mặc định 0. Đóng app trước khi dùng lại cùng cổng, giữ preview đến cuối worker. Không đọc `.env`, không truyền `TEST_DATABASE_URL`, `DATABASE_URL` hay `PGLITE_DIR`.
- Trước mỗi ca, helper trong `apps/api/test/helpers/web-server.ts` làm sạch bảng dữ liệu kiểm thử, khôi phục đúng dữ liệu gốc sau migration (kể cả quyền, danh mục, SLA và lịch), tạo lại ADMIN bằng `createAdminUser` trong tiến trình kiểm thử. Truyền thông tin tạm trong bộ nhớ qua IPC, đổi mật khẩu qua API khi ca cần phiên thường. Dựng dữ liệu riêng cho từng ca qua API. Không thêm route chuẩn bị dữ liệu vào máy chủ. Cung cấp helper đăng nhập, gọi thẳng API kèm CSRF và kiểm bố cục cho task sau.
- Job `web` đặt `timeout-minutes: 25`, giữ các bước hiện tại và chạy `pnpm --filter @vpm/web e2e:real` sau demo. Hướng dẫn dev, biến môi trường, hai lệnh e2e và cách lấy ảnh trong README.

**Bẫy** Tắt trace, video, ảnh tự động trên bộ thật. Không đính cookie, mật khẩu, body lỗi vào assertion hay output tiến trình con. Không bỏ kiểm Origin, không dùng đường dẫn mock để seed.

**Kiểm tra xong** Trên worktree mới đã cài phụ thuộc, chưa build, chạy riêng `pnpm --filter @vpm/web e2e:real smoke.spec.ts`, sau đó chạy B, đối chiếu hai danh sách ca Playwright trên CI. Task hạ tầng không đổi màn.

### Task 5 – AUTH-01, AUTH-02, phiên thật và điều hướng

**Phức tạp.** FR-M1-01, 03, 07, 13, D36, D43. Sau 1–4. Áp dụng Q3.

**Tệp được sửa**

- `client/{endpoints/auth.ts,endpoints/me.ts,index.ts}`, `packages/api-client/test/{http,auth}.test.ts`.
- `router.tsx`, `routes/{account.tsx,auth.tsx,route-access.ts,route-access.test.ts,management.tsx}`, `layout/{nav-items.ts,NavMenu.tsx,AppLayout.tsx,KtvLayout.tsx}`, `session/{landing.ts,safe-next.ts,safe-next.test.ts,SessionProvider.tsx,SessionProvider.test.tsx,useSession.ts}`.
- `pages/{LoginPage,AccountPage,AccountPage.test,PasswordForm}.tsx`, `queries/auth.ts`, `i18n/{vi,en}/{auth,nav,common}.json`, `test/build-no-mock.test.ts`, `e2e/real/{auth,route}.spec.ts`, `e2e/real/fixture.ts`.

**Kiểm thử viết trước**

| Ca | Kết quả cần kiểm |
|---|---|
| Sai mật khẩu, khóa tạm, khóa tài khoản, 429 | Lỗi dịch tại AUTH-01, không lặp chuyển hướng. Đổi vi/en đổi cả lỗi. Có hướng dẫn liên hệ quản trị |
| Đăng nhập bằng mật khẩu tạm, có `next` hợp lệ, tải lại hoặc gõ URL quản trị | Chỉ hiện đổi mật khẩu và thoát. Không phát yêu cầu nghiệp vụ hay preferences. Gọi thẳng PUT hồ sơ với CSRF đúng → 403 `PASSWORD_CHANGE_REQUIRED` |
| Sai mật khẩu hiện tại, mật khẩu yếu hoặc trùng | Lần lượt `CURRENT_PASSWORD_INVALID`, `PASSWORD_POLICY`, `PASSWORD_REUSED`. Chưa mở menu |
| Đổi thành công ở một trong hai phiên độc lập | 204 rồi GET /me có cờ false. Phiên hiện tại dùng tiếp được. Phiên khác nhận 401. Mật khẩu cũ không đăng nhập được |
| Sửa hồ sơ, đổi locale, tải lại | Dữ liệu, ngôn ngữ và tiêu đề tab đúng. Không gửi lại roles, stations hay token trong body |
| Hai yêu cầu 401 cùng lúc, 401 cũ tới sau đăng nhập mới, đổi người ở tab khác, Back | Chuyển một lần khi hết phiên, bỏ phản hồi cũ, không hiện dữ liệu người trước. Đăng xuất chủ động không giữ `next` |
| URL ngoài origin, đường dẫn của demo, id sai, route thiếu quyền | Không chuyển ra ngoài hay gọi API demo. Tách trang không tồn tại và không có quyền. Vai trò tự tạo vẫn vào đúng mục được cấp |

**Làm**

- Dùng lại `login` với `LoginInput` → `{ user: MeDto }`, `getMe` → `MeDto`, `logout` → 204. Giữ `authProbe` cho login và dò phiên. Giữ `BroadcastChannel` và kiểm lại phiên khi trở lại tab. Cung cấp hàm đọc lại `/me` sau thay đổi quyền hoặc trạm và khi nhận 403 `FORBIDDEN`. Không lặp vô hạn nếu vẫn thiếu quyền. Không gọi song song hai nguồn quản lý phiên. Dùng bộ chọn ngôn ngữ trước đăng nhập, sau đăng nhập thật theo `me.locale`. Lưu lựa chọn tài khoản bằng `PUT /me` với `UpdateMeInput` gồm `full_name,email,phone,locale`. Dùng `MeDto` trả về để cập nhật phiên.
- Thêm hàm gọi `POST /auth/password` với `ChangePasswordInput` gồm `current_password,new_password`. Ô xác nhận chỉ kiểm trên web. Xử lý `must_change_password` trước khi dựng layout và trước `next`, kể cả khi khôi phục phiên. Nếu nhận 403 `PASSWORD_CHANGE_REQUIRED` thì đọc lại phiên, không phát lại lệnh ghi. Đổi xong chỉ mở quyền sau khi đọc lại `/me` thành công. Giữ guard Origin → phiên → CSRF → cờ mật khẩu → quyền của máy chủ.
- Bản thật dùng `/tai-khoan` làm đích an toàn cho `/` và khi thiếu `next` hợp lệ. Sau đăng nhập chỉ đi `next` đã qua `safeNext`, lọc query và kiểm quyền. Dùng `AppLayout` cho quản trị. Giữ cách vào trang theo vai trò và hồ sơ chỉ xem của demo. Không thêm PUT hồ sơ vào MSW.
- Tạo `routes/management.tsx` thu các tệp `routes/management/*.tsx` bằng `import.meta.glob`. Mỗi tệp xuất mặc định một **mảng** `readonly ManagementRoute[]`, mỗi phần tử có `path`, `component`, `titleKey`, `access` và `nav?: { order: number; labelKey: string; icon: NavItem['icon'] }`. `access` nhận `permission` hoặc `anyOfPermissions` (AD-01 cho vào nếu có ít nhất một trong `user.manage`, `role.manage`, mỗi thẻ vẫn kiểm riêng).
- Ghép các phần tử thành một danh sách, dùng cùng danh sách cho router, menu, `isKnownRoute`, `canEnter`. Chỉ đăng ký route có component. Ghép hai route AUTH của Task 5 với các route quản trị. Dùng khóa và thứ tự ở bảng route, bỏ `nav` khi không có `order`. Tạo trước đủ khóa `nav.json` vi/en. Kiểm bằng mảng mẫu có hai route, đảo thứ tự tệp, thử từng quyền AD-01 và `customer.view` cho CU-01. Giữ các ca route 1.3 cho demo.
- Mở rộng fixture Task 4 cho ca mật khẩu tạm, hai phiên và tài khoản theo quyền. Cho các task sau dùng lại helper, không sửa chung fixture.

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

Giữ các hàm list sẵn có. Với `customers`, `sla`, `equipment` thì mở rộng tệp đã có của Task 2. Mỗi task kiểm URL, query, body bằng Vitest, kiểm quyền bằng cả màn hình và gọi thẳng API có phiên hợp lệ, kiểm kết quả sau tải lại bằng Playwright. Mỗi danh sách dùng bộ cột và lọc của Task 6 theo Q5. Mọi task có ảnh theo quy ước chung.

**Tham chiếu theo Q4** Kiểm `me.permissions` trước khi bật truy vấn, kể cả tìm kiếm, phân trang và tải trước. `GET /roles` cần `role.manage`, `/teams` cần `team.view` hoặc `team.manage`, `/teams/candidates` cần `team.manage`, `/customers`, chi nhánh và liên hệ cần `customer.view`, `/sla/levels` cần `sla.manage`. Giữ ngoại lệ hiện có của API cho `GET /catalog/:group` (đã đăng nhập) và `GET /stations` (người nội bộ trong phạm vi trạm). Khi thiếu quyền, kiểm không phát GET, ô chọn bị khóa, thông báo vi/en nêu đúng quyền cần cấp và lưu trường khác không làm mất giá trị đang có. Không tự gán null, mảng rỗng hoặc giá trị thay thế.

### Task 6 – AD-05 và bộ cột, bộ lọc từng danh sách

**Phức tạp.** FR-M1-05, 08, #53, #81, việc 34. Sau 5. Áp dụng Q5.

**Tệp được sửa** Bộ `audit` ở bảng trên. Mở rộng `client/endpoints/me.ts` của Task 5. Thêm `packages/api-client/test/preferences.test.ts`, `queries/preferences.ts`, `components/{ListPreferences,ListPreferences.test,AuditTable}.tsx`, `i18n/{vi,en}/preferences.json`.

**Kiểm thử viết trước**

1. Dựng máy ở trạm con, máy ngoài trạm, ba thực thể `equipment`, `equipment_module`, `equipment_contact` và một dòng khách hàng. Với COORD đối chiếu tổng và từng trang với API, cả khi lọc thẳng `entity_id`. Chuyển máy sang trạm khác, tải lại, toàn bộ lịch sử đi theo trạm mới. Không trạm chỉ còn thực thể khác. ADMIN thấy toàn bộ. Giữ ca API #83 cho máy đã mất và id sai dạng.
2. Mặc định 30 ngày lịch gồm hôm nay, từng biên đơn, đúng 366 ngày, 367 ngày, ngược biên và qua nửa đêm +07. Hai ca sai khoảng → 422 `AUDIT_RANGE_INVALID` tại `to`. Ngày không tồn tại → 400 nếu gửi thẳng. Kiểm thứ tự khi trùng thời điểm.
3. Giữ phân biệt null với `***`. Đối chiếu hai vế `username` dạng email với Task 1 khi có và thiếu `user.manage`. Không lộ giá, cấu hình hoặc thông tin người dùng bị che. Không gọi `/users` dưới quyền COORD. ENG gọi thẳng `/audit` → 403.
4. Hai người và hai mã màn có cấu hình khác nhau. Lưu, tải lại, đặt lại, thiếu cấu hình, cấu hình cũ chứa khóa lạ hay cột vừa mất quyền. Không hồi sinh cột cấm. Bộ lọc thao tác hiện tại ưu tiên hơn mặc định.
5. Viết ca đỏ cho thao tác lưu có khóa ngoài danh sách trắng, ví dụ `{ entity: 'user', q: 'mau' }`. Bắt PUT và đòi `filters_json` chỉ có `entity`. Bỏ kiểm danh sách trắng ở giao diện phải làm ca này đỏ. Thử thêm khóa lạ, ID, ngày, mã tự gõ ở khóa hợp lệ, chuỗi thay boolean, dữ liệu cũ và cờ `false` hợp lệ.

**Làm**

- `GET /audit` nhận `Partial<ListAuditQuery>` gồm `entity,entity_id,user_id,from,to,page,page_size`, trả `Page<AuditLogDto>`. `entity_id` là chuỗi. Dùng `listAuditQuerySchema` và `resolveAuditDateRange`. Hiện ai (`user_id` có thể null), thời điểm, nguồn, thực thể, id, trường, cũ, mới. Giữ `at DESC, id DESC` và `total` của máy chủ. Chỉ đọc. Xuất `AuditTable` dùng lại cho EQ-02.
- `GET /me/preferences?screen_code=AD-05` → `UserPreferenceDto` chưa lưu có hai giá trị null. `PUT /me/preferences` dùng `UpsertPreferenceInput` gồm `screen_code,columns_json,filters_json`, tối đa 100 cột và 10 KB cho lọc. Hook nhận mã màn, danh sách cột được phép và bộ kiểm lọc. Chỉ lưu khi người dùng chọn. Màn nhiều bảng giữ lựa chọn cột của bảng khác trong `columns_json`. Không lưu số trang hoặc tự thêm khóa con vào `filters_json`.
- **Danh sách trắng Q5 tại giao diện** Chỉ nhận cờ boolean `active`, `locked`, `has_sla`, `has_modules` và mã liệt kê `role`, `equipment_status`, `service_status`, `equipment_type`, `equipment_line`, `entity`. Khi đọc cấu hình và trước PUT, chỉ lấy phần giao với bộ lọc của màn. Kiểm kiểu và mã thuộc tập lựa chọn hợp lệ, kể cả khi API nhận chuỗi tùy ý. Giữ `false`. Không lưu ô tìm tự do (`q`, `serial_no`, `terminal_no`, `contract_no`), bất kỳ ID nào (gồm `entity_id`, `user_id`, `customer_id`, `branch_id`, `station_id`, `sla_level_id`) hay khoảng ngày (`from`, `to`). AD-05 chỉ lưu `entity` chọn từ danh sách.

**Bẫy** Không suy trạm từ giá trị cũ/mới. Không lọc lại sau phân trang. Không dựng bộ lọc trạm không có ở API. Không áp khoảng mặc định AD-05 lên nhật ký máy. Không render HTML trong nhật ký. `PreferencesService.upsert` ghi JSON vào nhật ký, không sao chép toàn bộ query vào cấu hình.

**Kiểm tra xong** Chạy riêng `pnpm --filter @vpm/web e2e:real audit.spec.ts`, sau đó chạy B. **Ảnh** Hai trang nhật ký có che dữ liệu, lỗi khoảng ngày và chọn cột ở 1440×900 và 390×844.

### Task 7 – AD-02 cây trạm và AD-06 nhóm KTV

**Phức tạp.** FR-M1-04, 11, D37, D38. Sau 6.

**Tệp được sửa** Bộ `teams` và `client/endpoints/stations.ts`, `queries/stations.ts`, `pages/stations/*.tsx` gồm cả kiểm thử. Dùng chung `routes/management/teams.tsx` cho AD-02, AD-06, cùng tệp chữ và kiểm thử API, Playwright của bộ `teams`. Dùng lại `listStations`, `listCandidates` và hook `queries/org.ts` không sửa.

**Kiểm thử viết trước**

- Gán trạm cha, thấy con và cháu, không thấy trạm khác. Tạo con, sửa tên, loại, tỉnh, thành phố, trạng thái. Chọn chính mình hoặc hậu duệ làm cha → API 422 `STATION_CYCLE`. Quản lý hẹp sửa tên trạm đầu phạm vi không làm mất cha ngoài phạm vi. Tạo gốc thiếu phạm vi tất cả trạm → 403.
- COORD được chọn trưởng nhóm mới tại trạm con, lưu và đọc lại đúng `lead_user_id`, thành viên giữ nguyên. Một trưởng phụ trách hai nhóm. Đổi sang trạm khác thì xóa ứng viên cũ. Gọi thẳng PUT nhóm ngoài trạm hoặc GET ứng viên ngoài trạm → 404. Chỉ có `team.view` không thấy điều khiển quản lý, ghi trực tiếp → 403.
- Trưởng thiếu vai trò → `TEAM_LEAD_NOT_ELIGIBLE`, thiếu phạm vi → `TEAM_LEAD_OUT_OF_SCOPE`. Thành viên ngoài trạm → `TEAM_MEMBER_OUT_OF_SCOPE`. Đã thuộc nhóm hoạt động khác → 409. Gỡ thành viên, đọc lại. Kiểm chữ dịch cả hai ngôn ngữ.

**Làm**

- `GET /stations` → `StationDto[]`. Đọc theo Q4. Đặt hàm ghi và hook ghi trong hai tệp `stations.ts`. Dựng cây theo `parent_id`, giữ nút có cha ngoài danh sách. `POST /stations`, `PUT /stations/:id` theo `CreateStationInput`, `UpdateStationInput`. Loại `OPT` hoặc `BRANCH`. Chỉ quản lý trạm được ghi. Làm mới phạm vi sau đổi cây.
- `GET /teams?station_id=…` → `TeamDto[]` kèm `members`. `GET /teams/candidates?station_id=…` → `TeamCandidateDto[]`. Chọn trưởng trong ứng viên có `TEAM_LEAD`. Không dùng `/users` cho COORD. Khóa chọn nếu thiếu quyền hoặc ngoài phạm vi.
- `POST /teams` gửi `station_id,name,lead_user_id,active`. `PUT /teams/:id` gửi `name,lead_user_id,active,member_ids` (đủ danh sách, tối đa 500). Thêm thành viên sau khi tạo. Hiện rõ nếu chỉ bước tạo thành công. Làm mới dữ liệu nhóm, ứng viên và người dùng.

**Bẫy** `team_id` của thành viên khác `lead_user_id`. Không gửi danh sách rỗng do chưa tải xong. Không in nguyên id ngoài phạm vi từ details. #53 mục 1, 12 về đổi cha còn mở, không tự sửa quy tắc máy chủ.

**Kiểm tra xong** Chạy riêng `pnpm --filter @vpm/web e2e:real teams.spec.ts`, sau đó chạy B. **Ảnh** Cây ba cấp, nhóm trống, COORD đổi trưởng nhóm và xung đột thành viên ở 1440×900 và 390×844.

### Task 8 – AD-01 người dùng, vai trò và cấp lại mật khẩu

**Phức tạp.** FR-M1-02, 12, 13, D36–D38, D43, D45. Sau 7 để dùng lại danh sách nhóm. Áp dụng Q4, Q5.

**Tệp được sửa** Bộ `users`. Dùng lại truy vấn người dùng, trạm, nhóm, khách hàng và chi nhánh. Chọn khách hàng qua hook Task 2, không đợi Task 10.

**Kiểm thử viết trước**

1. Tạo và sửa người có ADMIN, kể cả kiêm nhiệm. Chọn ADMIN tự bật và khóa “Tất cả trạm”. Kiểm body có `all_stations=true` dù ô bị khóa. Gọi thẳng cả POST và PUT với false và một `station_id` hợp lệ trong `station_ids` → **422 ADMIN_REQUIRES_ALL_STATIONS**. Kiểm bản dịch tại ô. Khóa hoặc bỏ ADMIN cuối → `LAST_ADMIN`.
2. Tạo người dùng, đăng nhập bằng mật khẩu tạm và đổi trên AUTH-02. Cấp lại, xác nhận phiên trước nhận 401, lần sau buộc đổi. Khóa rồi mở khóa. Mật khẩu chỉ hiện trong kết quả thao tác, biến mất khi đóng và không trở lại khi Back.
3. Gán hai vai trò, trạm cha, một nhóm. Đổi trạm khiến nhóm không hợp lệ → 422. Tài khoản ký thiếu khách hàng, kèm trạm, kèm vai trò khác hoặc chi nhánh sai khách hàng đều bị chặn. Đổi khách hàng không mang theo chi nhánh cũ.
4. Tạo vai trò, sửa quyền, kiểm phiên người được gán sau đọc lại `/me`. Vai trò chỉ có một trong hai quyền quản lý thấy đúng một thẻ, không phát GET bị cấm. COORD gọi thẳng `/users`, `/roles` → 403. Người quản lý hẹp không cấp được quyền mình thiếu, không sửa được người ngoài phạm vi.
5. Với `user.manage`, lần lượt thiếu `role.manage`, thiếu cả hai quyền đọc nhóm, thiếu `customer.view`. Kiểm Q4 trên vai trò, nhóm, khách hàng và chi nhánh. Sửa tên vẫn giữ các liên kết cũ. Theo Q5 chỉ lưu `locked` và `role` hợp lệ, không lưu `q` hay `station_id`.

**Làm**

- Thẻ `user.manage` dùng `GET /users` (`q,role,station_id,locked` và trang) → `Page<UserDto>`. Đọc `GET /users/:id` trước sửa. `POST /users` → `CreateUserResponse` gồm `user,temp_password`. `PUT /users/:id` → `UserDto`. `POST /users/:id/reset-password` gửi `{}` → `ResetPasswordResponse` có `temp_password`. Xác nhận trước khi cấp lại.
- Dùng `CreateUserInput`, `UpdateUserInput`. Đọc `roles`, ghi `role_codes`. Tên đăng nhập chỉ tạo, `locked` chỉ sửa. Không gửi `branch_ids` cho người nội bộ, kể cả mảng rỗng. Với `CUSTOMER_SIGNER` dùng riêng vai trò này, bắt buộc `customer_id`, không gán trạm. Giải thích rõ không chọn chi nhánh nghĩa là toàn khách hàng.
- Thẻ `role.manage` dùng `GET /roles` → `RoleDto[]`, `POST /roles`, `PUT /roles/:id`. Tên `name_vi,name_en`, bộ quyền từ `PERMISSIONS`. Mã không đổi. ADMIN chỉ đọc, CUSTOMER_SIGNER chỉ sửa tên với quyền rỗng. Xử lý `ROLE_PROTECTED`, `ROLE_NOT_FOUND`, 409 trùng tên đăng nhập và 429 chờ khóa. Kiểm nhật ký đổi quyền.

**Bẫy** D45 với mảng trạm rỗng có thể bị schema trả 400 trước khi tới kiểm 422. Không lấy quyền gán từ `ROLE_CODES` cố định. Không lưu bí mật trong mutation. Khi tự cấp lại mật khẩu, tránh để truy vấn nền 401 làm mất kết quả trước khi người dùng nhận.

**Kiểm tra xong** Chạy riêng `pnpm --filter @vpm/web e2e:real users.spec.ts`, sau đó chạy B. **Ảnh** Hai thẻ, khóa tất cả trạm, chọn chi nhánh và xác nhận cấp lại trước khi gửi ở 1440×900 và 390×844.

### Task 9 – AD-03 danh mục và AD-04 cấu hình hệ thống

**Vừa.** FR-M1-06, 10, D46. Sau 6.

**Tệp được sửa** Bộ `settings`. Dùng lại `listCatalog`.

**Kiểm thử viết trước**

- Thêm mã model, gắn dòng, đổi nhãn vi/en và thứ tự, ngừng dùng rồi đọc lại cả mã ngừng. Gỡ dòng về null. Thêm vào nhóm đóng → `CATALOG_NOT_EXTENSIBLE`. Cha không hợp lệ → `CATALOG_PARENT_INVALID`. Không mất mã khác khi chỉ sửa một dòng.
- Hiện đủ tám khóa cấu hình và mặc định. Đổi một ngưỡng, đọc lại và đối chiếu nhật ký. Gửi sai giới hạn hoặc timezone khác +07:00 → 400. Mô phỏng 429 giữ ô nhập. Thử hai quyền riêng và gọi trực tiếp khi thiếu quyền → 403 cho thao tác bị cấm.

**Làm**

- `GET /catalog/:group?include_inactive=true` → `CatalogItemDto[]`. `PUT /catalog/:group` nhận `UpsertCatalogInput` với `items` tối đa 500, mỗi dòng có `code,parent_code,label_vi,label_en,sort,active`. Dựa vào `CATALOG_GROUPS` cho phép thêm. `EQUIPMENT_TYPE.parent_code` trỏ `EQUIPMENT_LINE`. Không xóa mã. Làm mới cả nhãn và lọc thiết bị.
- `GET /settings` và `PUT /settings` trả `SystemSettingsResponse` gồm `value,default` từng khóa. Gửi `SystemSettingsPatch` chỉ gồm khóa đổi, đúng đơn vị theo `SYSTEM_SETTINGS`. Múi giờ chỉ đọc. Hiện ngưỡng bấm dồn, trễ offline, lưu thư và bốn khóa xác thực. Không thêm khóa thông báo chưa có.

**Bẫy** Đọc danh mục được không đồng nghĩa được sửa. Giữ nguyên dấu chấm trong khóa `auth.*`. Không lồng JSON theo dấu chấm. Không mặc định ghi đè ngưỡng từ web.

**Kiểm tra xong** Chạy riêng `pnpm --filter @vpm/web e2e:real settings.spec.ts`, sau đó chạy B. **Ảnh** Chọn dòng máy, danh mục đã ngừng, cấu hình hiện tại và lỗi giới hạn ở 1440×900 và 390×844.

### Task 10 – CU-01 và CU-02 khách hàng, chi nhánh, liên hệ, cấu hình

**Phức tạp.** FR-M2-01–08, D9, D10, D25, D40, D54. Sau 6. Áp dụng Q3–Q5.

**Tệp được sửa** Bộ `customers`. Thêm `components/{CustomerPicker,CustomerPicker.test}.tsx` dùng chung cho tra khách hàng nhiều trang. Nếu làm song song Task 8 hoặc 11, hai task đó dùng hook Task 2, không phụ thuộc component mới.

**Kiểm thử viết trước**

1. Tạo pháp nhân có tên với khoảng trắng và nháy đơn thừa. Tải lại thấy tên đã chuẩn hóa. Tìm, lọc hoạt động, phân trang, mở theo id rồi Back giữ trang. Đổi tên, địa chỉ, email, mức và trạng thái. Thiếu tên hoặc địa chỉ → lỗi tại ô. Q5 chỉ lưu `active`, bỏ `q` của khách hàng và liên hệ.
2. Tạo chi nhánh không loại, chọn loại rồi xóa về null. Kiểm biên tọa độ, kể cả 0. Tìm liên hệ theo tên và số, thêm, sửa, chuyển trang. Không dùng liên hệ khác khách hàng. COORD mở CU-01 chỉ xem, vào CU-02 thêm và sửa liên hệ, không có nút ghi khách hàng hoặc chi nhánh, không thấy hay tải cấu hình. Gọi thẳng GET và PUT cấu hình với phiên và CSRF hợp lệ → 403. Kiểm cả vai trò thiếu `customer.view` không tải danh sách tham chiếu theo Q4.
3. ADMIN đọc cấu hình mặc định, sửa To/Cc, bật tắt từng sự kiện, thêm hai kiểu quy tắc D10 rồi tải lại. Kiểm email sai, sự kiện lạ, pattern trống, trường ngoài schema. COORD xem nhật ký cấu hình chỉ thấy `***`. Chuyển người hoặc chuyển id trong lúc đang tải không lộ cấu hình trước.

**Làm**

| Route | Hợp đồng và quyền |
|---|---|
| `GET /customers?q=&active=`, `GET /customers/:id` | `customer.view`, trang và `CustomerDto` |
| `POST /customers`, `PUT /customers/:id` | `customer.manage`, `name,alias,register_address,email,level,active`. Mức theo `CUSTOMER_LEVELS` hoặc null |
| `GET/POST /customers/:id/branches`, `PUT /customers/:id/branches/:branchId` | Đọc `BranchDto[]` theo `customer.view`, ghi theo `customer.manage`. Tên, địa chỉ, loại, công ty CIT, vĩ độ, kinh độ |
| `GET/POST /customers/:id/contacts`, `PUT /customers/:id/contacts/:contactId` | Đọc `Page<ContactDto>` theo `customer.view`, tìm bằng `q`. Ghi theo `contact.manage`. Tên, giới tính và di động bắt buộc. Có chức danh, công việc, số văn phòng, số nhà, email |
| `GET/PUT /customers/:id/config` | Cả hai cần `customer.manage`. Đọc `CustomerConfigDto`, gửi `UpdateCustomerConfigInput`. Thiếu quyền thì không dựng thẻ cấu hình hoặc phát yêu cầu |

- Cấu hình hiện tại có `is_default` chỉ đọc. Ghi đủ `bank_notify_config` gồm `to,cc` tối đa 20 địa chỉ mỗi danh sách, `events` đủ bảy cờ theo `BANK_NOTIFY_EVENTS`, và `d10_review_rules` tối đa 50 dòng `{ match, pattern }` với `prefix` hoặc `contains`. Không tự đặt mặc định, không gửi thư.
- Cập nhật lại danh sách liên hệ ở máy sau khi sửa. Việc gắn liên hệ vào máy ở Task 13.

**Bẫy** Giao diện ẩn nhưng máy chủ vẫn phải chặn. `customers.controller.ts` dòng 146–155 đã yêu cầu `customer.manage` cho cả GET và PUT, `apps/api/test/m2/customer-config.e2e.test.ts` dòng 72–100 kiểm COORD nhận 403. Giữ kiểm hồi quy, không đổi API. Không dùng DTO danh sách làm cấu hình. Dùng `active` để ngừng khách hàng. Không gọi DELETE khi API chưa có. Không thêm tài khoản ngân hàng. Không chuyển bộ kiểm SĐT của demo sang màn thật. Không ghi dữ liệu tìm liên hệ vào URL trang hay mặc định.

**Kiểm tra xong** Chạy riêng `pnpm --filter @vpm/web e2e:real customers.spec.ts`, sau đó chạy B. **Ảnh** Danh sách có lọc, chi nhánh trống loại, COORD sửa liên hệ và cấu hình của ADMIN ở 1440×900 và 390×844. Dùng danh sách người nhận trống khi chụp.

### Task 11 – SLA-01 mức, cam kết, cấu hình và SLA-02 lịch, ngày lễ

**Phức tạp.** FR-M4-01–05, D41, D48–D50. Sau 6. Áp dụng Q4.

**Tệp được sửa** Bộ `sla`. Dùng hook tra khách hàng, trạm hiện có.

**Kiểm thử viết trước**

- Bốn mức khởi tạo chưa có cam kết. Tạo mức, sửa tên, ngừng dùng. Lưu hai nhánh có và không thay linh kiện với số giờ khác nhau. Thay một nhánh giữ nguyên nhánh kia. Kiểm 0, trên 1000 giờ, quá hai số lẻ và trùng `with_part`. Lưu cùng giá trị không tăng phiên bản.
- Cấu hình khách hàng chưa lưu → mặc định 30 phút, 180 phút, false, 13 giờ/ngày. Lưu lần đầu, đọc lại `rule_version`, sửa lần nữa. Không nhầm phút và giờ.
- Lịch mặc định ngày thường 08:30–18:00, thứ Bảy 08:30–12:00, Chủ nhật nghỉ. Tạo các phạm vi còn lại, thử trùng phạm vi, giờ kết thúc sớm, thiếu nửa cặp giờ, ngày không tồn tại và ngày lễ trùng. Thêm, sửa, bỏ ngày lễ, sửa giờ tiếp theo không mất lễ. Kiểm id và phiên bản mới.
- Hai trình duyệt cùng đọc và ghi khác nhau lên cùng nhánh cam kết, cấu hình, lịch hoặc lễ. Người sau nhận 409 `STALE_VERSION`, giữ bản đang nhập và cho tải bản mới trước khi quyết định nhập lại. Không tự gửi lại với phiên bản mới. COORD mặc định không mở được, API trả 403.
- Vai trò có `sla.manage` nhưng thiếu `customer.view` không tải danh sách khách hàng, khóa ô chọn và hiện quyền còn thiếu theo Q4. Khi sửa lịch, giữ nguyên phạm vi đã gán.

**Làm**

| API | Cách lưu |
|---|---|
| `GET/POST /sla/levels`, `PUT /sla/levels/:id` | Đọc `SlaLevelDto[]`. POST chỉ tên, trạng thái. PUT `UpdateSlaLevelInput` có `commitments` là mảng, mỗi nhánh có `with_part,response_hours,handling_hours,tat_hours,early_arrival_warn_minutes,base_version`. Lấy phiên bản từ đúng `commitments.without_part` hoặc `.with_part`, null khi chưa có. Ngưỡng null dùng cấu hình khách hàng |
| `GET/PUT /customers/:id/sla-config` | Đọc `SlaConfigDto`. Gửi `feedback_threshold_minutes,early_arrival_warn_minutes,subtract_pause,running_hours_per_day` và `base_version=rule_version` kể cả null |
| `GET/POST /sla/calendars`, `GET/PUT /sla/calendars/:id` | Đọc danh sách hoặc một `WorkCalendarDto`. Cặp `customer_id,station_id` cho bốn phạm vi D50, không đổi phạm vi trên PUT. Nhập cặp giờ `weekday_*`, `saturday_*`, `sunday_*` dạng HH:mm, cuối tuần nghỉ gửi cả cặp null. Hiện `effective_from` theo +07. PUT gửi `base_version=version` |
| `GET /sla/holidays?calendar_id=…`, `PUT /sla/holidays` | Đọc `HolidayDto[]`. Gửi `calendar_id,base_version,holidays` đủ danh sách ngày và tên, tối đa 500. Cả lịch và lễ cho gửi `effective_from` có múi giờ. PUT trả `WorkCalendarDto`, dùng id và version vừa trả cho lượt kế tiếp |

**Bẫy** Không tự ánh xạ mức A–D sang ví dụ hợp đồng, không tự tính giờ lễ (mục 16.2). Không nhầm phiên bản mới nhất với lịch đang hiệu lực. Ghi rõ ưu tiên khách hàng + trạm → khách hàng → trạm → mặc định, xét từ trạm con lên gốc ở hai lượt có trạm. Không viết lại bộ chọn lịch.

**Kiểm tra xong** Chạy riêng `pnpm --filter @vpm/web e2e:real sla.spec.ts`, sau đó chạy B. **Ảnh** Hai nhánh cam kết, cấu hình mặc định, lịch và lễ, xung đột phiên bản ở 1440×900 và 390×844.

### Task 12 – EQ-01 danh sách, bộ lọc và tra nhanh thiết bị

**Phức tạp.** FR-M3-02, 06, mục 5.3.1, D3, D37, D46–D48. Sau 9–11. Áp dụng Q4, Q5.

**Tệp được sửa** Bộ `equipment`. Dùng `CustomerPicker` và các hook đã có. Đặt tên trang danh sách là `pages/equipment/EquipmentListPage.tsx`. Xuất hàm dựng query lọc cho Task 14.

**Kiểm thử viết trước**

1. Máy ở trạm con, máy ngoài trạm, máy chưa khai chi nhánh, trạng thái, SLA. Kiểm riêng từng bộ lọc, kết hợp dòng máy và `has_sla=false`, kết quả rỗng, trang 2, đổi lọc về trang 1. So `total` với API. Không thấy hoặc đếm được máy ngoài phạm vi.
2. Tra chuỗi giữ số 0 đầu và khoảng trắng biên. Kiểm bốn kết quả theo mục 5.3.1, kể cả null → `KHONG_CON_SU_DUNG` khi khớp một máy. Phản hồi tra mã luôn thiếu trường nhạy cảm.
3. Thiếu `customer.view` hoặc `sla.manage` thì kiểm Q4 với khách hàng, chi nhánh và mức SLA. Theo Q5, EQ-01 chỉ lưu `equipment_status`, `service_status`, `equipment_type`, `equipment_line`, `has_sla`, `has_modules`. Kiểm cả lưu rồi tải lại khi có mã tìm tự do, ID và cờ false.
4. Đối chiếu danh sách giữa WEB đủ quyền nhạy cảm, WEB thiếu quyền và APP. Không có khóa giá khi bị chặn, kể cả sau khi đổi người.

**Làm**

- `GET /equipment` theo `ListEquipmentQuery`. Cho lọc `serial_no,terminal_no,equipment_type,equipment_line,station_id,customer_id,branch_id,equipment_status,service_status,has_modules,sla_level_id,has_sla,contract_no`. Đổi khách hàng thì bỏ chi nhánh cũ. Dùng nhãn danh mục theo locale. Dòng máy lấy từ model theo D46. Không gọi `/sla/levels` khi thiếu `sla.manage`, tên mức hiện có lấy từ `sla_level`.
- `GET /equipment/lookup?no_type=1&code=…` (S/N), loại 2 cho Terminal No. Dùng `EquipmentLookupResponse` gồm `result,items`, id ở `LookupItem.equipment_id`. Hiện `TIM_THAY`, `KHONG_TIM_THAY`, `KHONG_CON_SU_DUNG`, `NHIEU_KET_QUA` qua bản dịch. Không chuyển sang tạo ticket thật.

**Bẫy** Không ép mã thành số, không tính lại tổng sau phân trang. Chỉ bật liên kết chi tiết và thao tác tạo máy khi Task 13 bổ sung EQ-02. Task 14 dùng lại chính bộ lọc đang áp dụng để xuất.

**Kiểm tra xong** Chạy riêng `pnpm --filter @vpm/web e2e:real equipment.spec.ts`, sau đó chạy B. **Ảnh** Bộ lọc, máy thiếu SLA và các kết quả tra nhanh ở 1440×900 và 390×844. Không chụp giá.

### Task 13 – EQ-02 chi tiết, tạo, sửa thiết bị, giá, BIOS và liên hệ

**Phức tạp.** FR-M2-03, FR-M3-01, 04, 05, D3, D37, D46–D49. Sau 12. Áp dụng Q4.

**Tệp được sửa** Bộ `equipment-detail` và `pages/equipment/EquipmentListPage.tsx` để mở chi tiết, thêm nút tạo theo quyền và giữ trang khi quay lại. Dùng lại `CustomerPicker`, `AuditTable` và hook danh sách của Task 12.

**Kiểm thử viết trước**

1. Từ danh sách hoặc tra nhanh, mở đúng máy, kiểm bảy khối kể cả giá trị null, cây module và hai lịch sử chưa có dữ liệu GĐ1. Back giữ trang và bộ lọc. Gọi thẳng chi tiết và các route con ngoài phạm vi → 404 với người có quyền chức năng.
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

- Từ EQ-01 mở biểu mẫu tạo khi có `equipment.manage`. Quyền này cho phép `POST /equipment`, `PUT /equipment/:id` theo `createEquipmentSchema`, `updateEquipmentSchema`. Gửi đủ trường thay thế, gồm serial, mã model, khách hàng và trạm bắt buộc. Không gửi các đối tượng đọc, `equipment_line` hay `module_count`. Dùng `has_bios_password` làm chỉ báo, không suy ra quyền.
- Trên web có `equipment.view_sensitive` mới hiển thị giá và nút xem riêng `GET /equipment/:id/bios-password` → `EquipmentBiosPasswordDto`. Không tải trước. Phân biệt giá bị bỏ khỏi DTO và giá null. Thiếu khóa giá trên bản đọc thì không tự điền null vào PUT. Thu hồi dữ liệu cũ khi nhận 403 hoặc 404, kể cả khi có dữ liệu trong cache. Khi được phép sửa giá, gửi đủ `list_price,sales_price,settlement_price,cost_price`. Bỏ `bios_password` để giữ, gửi null khi xác nhận xóa, không trim khi đặt mới.

**Bẫy** PUT thiếu giá của người đủ quyền có thể xóa giá. Người thiếu quyền không gửi cả khóa rỗng. APP không nhận giá kể cả ADMIN. Kiểm cả cache, DOM, hộp thoại và lỗi khi đổi quyền. Không thêm API thay linh kiện giả.

**Kiểm tra xong** Chạy riêng `pnpm --filter @vpm/web e2e:real equipment-detail.spec.ts`, sau đó chạy B. **Ảnh** Bảy khối, cây module, gắn liên hệ và màn thiếu quyền nhạy cảm ở 1440×900 và 390×844. Không chụp giá hoặc BIOS.

### Task 14 – EQ-03 nhập ba loại tệp và xuất từ EQ-01

**Phức tạp.** FR-M1-09, FR-M3-03, 07, D3, D52–D54. Sau 13.

**Tệp được sửa** Bộ `excel`, `client/http.ts`, `packages/api-client/test/http.test.ts`, `pages/equipment/EquipmentListPage.tsx` (Task 12 đặt tên này), `apps/api/test/helpers/{web-server,web-excel}.ts`, `e2e/real/fixture.ts`. Dùng thư viện Excel đã có ở gói API để dựng và đọc tệp kiểm thử qua fixture. Không thêm thư viện Excel vào web.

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

- Mở rộng `createHttp` hỗ trợ FormData và trả Blob khi thành công, giữ xử lý JSON lỗi cả khi tải tệp, 401 theo thế hệ phiên, hủy yêu cầu và CSRF. Không gán Content-Type cho FormData để trình duyệt đặt boundary. Thu hồi object URL sau tải.
- `GET /equipment/import/template?kind=…` với `equipment`, `modules` hoặc `contacts` và các lệnh nhập cần `equipment.manage`. Gửi `file,mode,dry_run` vào `POST /equipment/import`, `/equipment/import-modules`, `/equipment/import-contacts`. Boolean dạng chuỗi `true` hoặc `false`. Riêng thiết bị có `create_missing_branches`, mặc định tắt, cần thêm `customer.manage` để bật.
- Hiện rõ cảnh báo thay toàn bộ cấu hình từng máy trước khi nhập module. Yêu cầu gom đủ dòng cùng máy. Chạy thử trước, xác nhận nhập thật cùng tệp và tham số, chỉ đổi `dry_run`. Hiện `ImportResult` gồm `total_rows,valid_rows,imported_rows,created,updated,branches_created,errors,warnings`. Phân biệt dự kiến và đã tạo. Lỗi từng dòng dùng `row,column,code`, không in `message`. Nhập xong làm mới máy, chi nhánh, module, liên hệ và nhật ký.
- `GET /equipment/export` cần `equipment.view`, gửi bộ lọc đang áp dụng từ hàm Task 12 (không lấy từ `filters_json`) và bỏ `page,page_size`. Vượt 50.000 dòng → 400 `VALIDATION_FAILED`, hướng dẫn lọc hẹp hơn. Giữ ca kiểm giới hạn trong API, dùng tệp nhỏ ở trình duyệt.

**Bẫy** HTTP 200 vẫn có thể chứa lỗi dòng. Không tự gộp chi nhánh, đếm số ghi từ `valid_rows` hay bỏ tùy chọn ở lượt nhập thật. Không lưu tệp hoặc nội dung ô trong cache bền, log, ảnh hay kho.

**Kiểm tra xong** Chạy riêng `pnpm --filter @vpm/web e2e:real excel.spec.ts`, sau đó chạy B. **Ảnh** Chọn ba loại nhập, chạy thử có lỗi và cảnh báo, xác nhận thay module, kết quả và nút xuất theo quyền ở 1440×900 và 390×844.

---

### Task 15 – Kiểm thử liên màn và đối chiếu hai bản build

**Vừa.** Sau 8 và 14. Không kiêm issue sửa lỗi ngoài phạm vi.

**Tệp được sửa** `e2e/real/{quan-tri-gd1,phan-quyen-gd1}.spec.ts`, `test/build-no-mock.test.ts`, `routes/management.test.tsx`. Bằng chứng và báo cáo ở issue, PR.

**Kiểm thử viết trước**

1. Lập bảng kỳ vọng độc lập theo 15 dòng route, đối chiếu khóa và thứ tự menu (kể cả màn không lên menu), tiêu đề, quyền mở thẳng, nội dung và API phát ra cho từng màn ở cả hai ngôn ngữ. Bỏ một route, bỏ điều kiện quyền hoặc để lẫn trang mẫu phải làm kiểm thử đỏ. Không sinh kỳ vọng từ chính danh sách route đang kiểm.
2. Qua UI thật, ADMIN tạo trạm cha và con, tạo người dùng và trưởng nhóm, cấp lại mật khẩu. COORD đổi mật khẩu bắt buộc, đổi trưởng nhóm trạm con. ADMIN lập khách hàng, chi nhánh, mức SLA, lịch có lễ, gán dòng máy, chạy thử và nhập máy. COORD vào CU-01 chỉ xem, thêm và sửa liên hệ ở CU-02 mà không thấy hay tải cấu hình, gắn liên hệ, lọc máy, xuất Excel, đọc nhật ký. Đối chiếu thay đổi sau tải lại và số ghi với dữ liệu dựng ban đầu.
3. ADMIN chuyển máy ra ngoài phạm vi. COORD tải lại danh sách, mở URL cũ, xem nhật ký và xuất lại. Không còn dòng hoặc số đếm của máy. Kiểm đăng xuất, đổi người, Back và hai tab. Thử vai trò tự tạo không cùng bộ quyền với vai trò mặc định. Kiểm Q4 khi thiếu quyền đọc nguồn, Q5 trên PUT tùy chọn và hai vế `username` dạng email theo `user.manage` trên AD-05.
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
| Chữ và bố cục | Khóa vi/en, thông báo từng dòng, nhãn trợ năng, `LEFT/RIGHT`, vùng bấm, tràn bên trong hộp thoại và phần tử cuối trang (#61) | 2–15 |
| Độ tin cậy kiểm thử | Ca đỏ đúng nguyên nhân và xanh sau sửa. Không chỉ kiểm mã HTTP. Có đối chứng dữ liệu trước/sau. CI không có lỗi chưa xử lý khi đóng CSDL như #81 | Tất cả |

## Xong đợt khi

Trưởng nhóm lập bảng **ĐẠT / CHƯA ĐẠT** cho từng dòng, kèm liên kết PR, lần chạy CI, ca kiểm và ảnh. Kết luận **ĐẠT** khi đủ mọi dòng. Còn thiếu bằng chứng hoặc quyết định chặn thì ghi **CHƯA ĐẠT**, nêu rõ task, lỗi và bước tiếp.

- 15/15 task đã gộp vào `dev`, gồm một PR máy chủ (Task 1) và hai PR riêng cho EQ-01 (Task 12), EQ-02 (Task 13). Không còn lỗi **Phải sửa**.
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
| 7. AD-02, AD-06 | phức tạp | `gemini-4-neon-high` | Astra + Terra + BM | Cây trạm, quyền đổi trưởng, thành viên | 6 |
| 8. AD-01 | phức tạp | `gemini-4-neon-high` | Astra + Terra + BM | Gán quyền, cấp lại mật khẩu, D45 | 7 |
| 9. AD-03, AD-04 | vừa | `gemini-4-neon-medium` | Sol + Terra | Schema cố định, kiểm được từng giới hạn | 6 |
| 10. CU | phức tạp | `gemini-4-neon-high` | Astra + Terra + BM | Quyền đọc, ghi khác nhau và cấu hình nhạy cảm | 6 |
| 11. SLA | phức tạp | `gemini-4-neon-high` | Astra + Terra | Phiên bản độc lập và thay lịch, lễ | 6 |
| 12. EQ-01 | phức tạp | `gemini-4-neon-high` | Astra + Terra + BM | Phạm vi, 13 bộ lọc, tra mã và dữ liệu theo quyền | 9–11 |
| 13. EQ-02 | phức tạp | `gemini-4-neon-high` | Astra + Terra + BM | Bảy khối, ghi thay thế, giá, BIOS và liên hệ | 12 |
| 14. EQ-03, xuất | phức tạp | `gemini-4-neon-high` | Astra + Terra + BM | Tệp, CSRF, quyền bổ sung và ghi theo nhóm máy | 13 |
| 15. Kiểm liên màn | vừa | `gemini-4-neon-medium` | Sol + Terra + BM | Ma trận và kết quả đã nêu, chỉ thêm kiểm thử | 8, 14 |

**Thứ tự và giải xung đột**

- Khởi động 1–4 độc lập. 5 chờ đủ 1–4, tiếp đến 6. Sau 6, chạy 7 → 8 song song với 9, 10, 11. Khi 9–11 đã gộp, chạy 12 → 13 → 14. Task 15 chờ cả 8 và 14. Mỗi nhánh có worktree riêng. Tránh chạy nhiều bộ e2e trên máy thiếu RAM.
- Giữa Task 2 và 3, PR gộp sau đồng bộ khóa `samples:customers.columns.level` vi/en và kiểm lại bản mẫu. Tệp chung của các task song song 7–14 là `packages/api-client/src/index.ts`. Chỉ thêm export của tệp mình. PR gộp sau hợp nhất `dev` mới nhất, giữ đủ export mỗi nhóm đúng một lần, chạy lại B. Không sửa chung router, menu, `nav.json`, `errors.json` hoặc fixture ngoài phân công. Nếu cần thay giao diện chung, trưởng nhóm xếp nối tiếp trước khi giao.
- Chủ dự án gộp Task 1 (migration và kiểm quyền), 4 (CI), 5 (điều hướng theo quyền) và mọi PR đụng mã phân quyền, migration hay tệp cần duyệt theo `AGENTS.md` mục 6. Đối chiếu cả quyền trên web và logic che dữ liệu. PR còn lại trưởng nhóm gộp khi CI xanh và soát đạt. Worker không tự gộp.

**Vòng soát**

- Lượt đầu soát toàn diff. Lượt 2–3 chỉ xem lỗi đã báo và diff mới. Lỗi cùng loại báo một lần. Lỗi có từ trước ghi issue riêng. Còn lỗi Phải sửa sau lượt 3 thì dừng vòng worker, báo và hỏi chủ dự án trước, không tự hạ nhãn. Khi được đồng ý xử lý lỗi đã rõ, trưởng nhóm giao Astra high sửa trong worktree, không commit hay push. Trưởng nhóm tự kiểm đỏ → xanh và CI.
- Không dùng Carbon. Nếu Sol hoặc Astra hết hạn mức khi soát mã agy, dùng reviewer Sonnet cho việc vừa, Opus cho việc phức tạp. Nếu Gemini hết hạn mức, báo chủ dự án, tiếp tục trên cùng nhánh bằng Codex theo độ khó, sau đó mới đến Claude qua agy. Mã Codex viết do reviewer Sonnet soát việc vừa, Opus soát việc phức tạp. Giữ nguyên nguyên tắc khác họ model và ghi rõ mọi thay đổi người làm, người soát trong báo cáo.

### Prompt giao việc mẫu

Chép nguyên task, bộ tệp tương ứng, kết luận Q, bẫy của task, cảnh báo chữ viết cứng trong Ràng buộc chung cho mọi màn và lệnh kiểm tra vào issue.

> Đọc `AGENTS.md`, `REVIEW.md` và issue #<số>. Làm Task <N> trong `docs/plans/gd1/1-4-giao-dien-quan-tri.md`. Đọc mục Quyết định kỹ thuật, bảng route, Ràng buộc chung, Điểm cần soát, task phụ thuộc và các mục đặc tả liên quan. Đối chiếu controller và kiểu shared trước khi viết. Với giao diện, đọc phần A của `ung-dung-web.md` và `DESIGN.md`. Dùng skill `ui-ux-pro-max` nếu có, theo DESIGN.md khi khác nhau. Chú ý ngay từ đầu các bẫy <chép bẫy của task>. Tạo nhánh `gd1/<số>-<mô-tả>` từ `dev`. Chỉ sửa tệp được giao. Viết và chạy kiểm thử đỏ trước, rồi viết mã và chạy đủ <chép từng lệnh A hoặc B>. Dán kết quả đã loại bí mật và ảnh hai khổ nếu có giao diện. Chỗ chưa rõ dừng phần đó và hỏi trong issue. Lỗi môi trường hoặc công cụ quá 15 phút thì commit phần đã làm, push nhánh task và báo hiện tượng. Mở PR vào `dev` theo mẫu, ghi `Closes #<số>`, căn cứ, rủi ro, hoàn tác và câu hỏi còn mở. Không tự gộp. Báo `ĐẠT` hoặc `CHƯA ĐẠT` kèm lý do và `TIẾP THEO`.
