# Bản mẫu web VPM Service (dữ liệu tự dựng)

Trạng thái: nháp 14/12/2026, chờ chủ dự án duyệt. Người viết: trưởng nhóm (phiên Claude). Người quyết: anh Thiết.

## 1. Mục đích và người xem

- **Người xem chính: ban giám đốc VPM.** Họ tự mở một đường link, đăng nhập bằng tài khoản mẫu và dùng thử như hệ thống thật: trang chủ, hộp thư cảnh báo, danh sách ticket, giao việc, KTV xử lý, duyệt, ngân hàng ký. Không có ai đứng thuyết minh bên cạnh.
- **Mục tiêu của buổi xem:** chốt quy trình và giao diện cơ bản (màu, bố cục, cách trình bày danh sách, biểu mẫu, nhãn trạng thái) trước khi làm thật, để làm thật nhanh và ít sửa.
- **Mã không bỏ đi:** bản mẫu là phần đầu của ứng dụng web thật `apps/web`. Màn hình gọi đúng API `/api/v1/...`. Một lớp giả lập trả dữ liệu tự dựng, sau này tắt lớp đó là màn hình chạy với máy chủ thật.
- **Web làm trước, điện thoại sau** (chủ dự án chốt 14/12/2026). Nhưng web và điện thoại là một bộ mã (PWA, kiến trúc mục 3.1), nên màn của KTV làm theo khổ điện thoại trước. Sau này chính các màn đó chạy trong ứng dụng điện thoại.

## 2. Mục tiêu, không làm, điều phải tránh

**Mục tiêu**
- Một luồng ticket trọn vẹn bấm được từ đầu đến cuối. Thao tác ở vai trò này thì vai trò khác thấy ngay: điều phối viên giao việc thì ticket hiện trong "Việc của tôi" của KTV.
- Trông như sản phẩm thật: đủ dữ liệu, có biểu đồ, có trạng thái rỗng và đang tải, không có khung xám hay chữ "lorem".
- Màn KTV mở trên điện thoại dùng tốt. Màn điều phối, duyệt và quản trị dùng tốt trên máy tính từ 1280px.

**Không làm trong bản này**
- Máy chủ thật, đăng nhập thật, phân quyền thật phía máy chủ.
- Camera thật, định vị, thông báo đẩy, hàng chờ khi mất sóng (GĐ3).
- Tiếng Anh, chế độ tối.
- Các màn ngoài luồng ticket (khách hàng, thiết bị, báo cáo, quản trị) chỉ có một trang danh sách mẫu, không thao tác.

**Phải tránh (làm sai những điều này là hỏng, dù chạy được)**
- Dữ liệu thật: tên ngân hàng thật, tên người thật, số điện thoại hay email thật, số liệu nội bộ. Ngân hàng dùng tên "Ngân hàng A/B/C". Số điện thoại che dạng `09xx xxx 102`. Email chỉ dùng đuôi `@example.com`, vì hook `pre-commit` chặn đuôi khác.
- Quy tắc nghiệp vụ viết trong component React: nút nào hiện ở trạng thái nào, chuyển trạng thái nào hợp lệ. Theo kiến trúc mục "Logic không nằm trong giao diện", phần này phải ở `packages/`.
- Mã giả lập lẫn vào mã thật. Lớp giả lập phải tắt được bằng một biến môi trường và không có trong bản build thật.
- Trang bị máy tìm kiếm đánh chỉ mục, hoặc người ngoài mở được link.

## 3. Ràng buộc

- `AGENTS.md`: TypeScript strict, React, pnpm workspace; chữ hiển thị đặt trong tệp ngôn ngữ, không viết cứng; tên trường theo đặc tả mục 6; mã trạng thái giữ nguyên (`NEW`, `ASSIGN`…); thêm thư viện thì ghi lý do trong PR, ưu tiên giấy phép MIT/Apache/BSD.
- Kiến trúc `docs/thiet-ke/kien-truc.md` mục 3.1 và 9: một bộ mã React cho máy tính và điện thoại; gọi API, quy tắc nghiệp vụ phía máy viết bằng TypeScript thuần trong `packages/`.
- `docs/thiet-ke/giao-dien/README.md`: hệ thống giao diện ghi ở `DESIGN.md`, cấu hình giao diện trong mã sinh từ file này, không ghi giá trị ở hai nơi.
- Quy trình, chuyển trạng thái, nút theo trạng thái, các khối chi tiết ticket: theo đặc tả mục 5.5.1, 5.5.12, 10.3. Bản mẫu không tự đặt quy tắc nghiệp vụ mới. Chỗ đặc tả còn ghi "[Giả định]" thì làm theo giả định đó.

## 4. Cách làm đã cân nhắc

| Cách | Được | Mất |
|---|---|---|
| 1. Trang HTML tự chứa như mockup cũ, nhiều màn hơn | Nhanh, rẻ, có link sớm nhất | Không dùng lại được mã, đợt làm web thật phải viết lại; chỉ giữ được thiết kế |
| **2. React đúng công nghệ web thật, dữ liệu qua lớp giả lập API** (đã chọn) | Bản cho ban giám đốc xem là phần đầu của web thật; góp ý xong sửa trên mã thật | Phải chốt sớm bộ thành phần giao diện và cấu trúc thư mục; link đầu chậm hơn; mã phải theo chuẩn dự án (kiểm thử, soát) |

Chủ dự án chọn cách 2 ngày 14/12/2026 vì muốn dùng lại được. Mockup HTML cũ (6 bước, một trang) không đưa vào kho.

## 5. Màn hình

Mã màn theo đặc tả mục 8 và 10.2. "Thật" là bấm được, dữ liệu đổi theo thao tác. "Mẫu" là chỉ có trang danh sách dữ liệu mẫu.

| Mã | Màn | Vai trò xem | Mức | Ghi chú |
|---|---|---|---|---|
| AUTH-01 | Đăng nhập | Tất cả | Thật | Có các nút "Đăng nhập nhanh" theo vai trò mẫu; ô tên đăng nhập và mật khẩu vẫn có, mật khẩu mẫu ghi sẵn trên trang |
| HOME-01 | Trang chủ | Theo vai trò | Thật | Điều phối viên và quản trị: một phần widget mục 5.8 (Hôm nay, Việc cần làm, ticket theo trạm × trạng thái, hàng đợi email, máy hay hỏng). KTV vào thẳng "Việc của tôi". Người ký ngân hàng vào thẳng danh sách chờ ký. Bấm số liệu mở danh sách ticket đã lọc (FR-M8-03) |
| EM-01 | Hộp thư cảnh báo | Điều phối viên, quản trị | Thật | Danh sách thư; thư đã tạo ticket có link tới ticket. Có nút "Mô phỏng thư mới đến" để tạo ngay một ticket `NEW` từ thư mẫu, cho thấy điểm nổi bật nhất của hệ thống |
| TK-01 | Danh sách ticket | Điều phối viên, quản trị | Thật | Tìm, lọc theo trạng thái, trạm, khách hàng, quá hạn; phân trang; chọn cột |
| TK-02 | Tạo ticket tay | Điều phối viên, quản trị | Thật | Biểu mẫu ngắn theo 5.5.3 |
| TK-03 | Chi tiết ticket | Theo quyền | Thật | Đủ 10 khối theo 5.5.12; khối nào chưa có dữ liệu thì hiện trạng thái rỗng |
| TK-04 | Giao việc, điều phối lại | Điều phối viên, quản trị | Thật | Chọn KTV trong trạm của ticket, thấy số việc đang làm của từng KTV |
| TK-06 | Việc của tôi | KTV | Thật, khổ điện thoại trước | Sắp theo giờ hẹn rồi giờ gọi vào; huy hiệu trạng thái, cờ quá hạn (10.2 APP-02) |
| TK-07 | Xử lý ticket | KTV | Thật, khổ điện thoại trước | Nút theo trạng thái đúng bảng 10.3; nhập mô tả, nguyên nhân, cách xử lý, linh kiện; "Chụp ảnh" gắn ảnh mẫu; ô ký tay vẽ được thật (KTV và cán bộ chi nhánh); gửi duyệt |
| TK-08, TK-09 | Chờ duyệt, chi tiết duyệt | Điều phối viên | Thật | Duyệt hoặc trả lại (lý do không bắt buộc, D2) |
| TK-10 | Ký xác nhận của ngân hàng | Người ký ngân hàng | Thật | Xem biên bản, ảnh, chữ ký; ký hoặc trả lại |
| CU-01, EQ-01, RP-01, AD-01, SLA-01 | Khách hàng, thiết bị, báo cáo, người dùng, mức SLA | Theo đặc tả | Mẫu | Một trang danh sách dữ liệu mẫu để menu không trống |

Không có trong bản này: TK-05 (hủy), TK-11, EM-02 đến EM-05, kho, tài liệu kỹ thuật.

## 6. Vai trò và tài khoản mẫu

| Tài khoản mẫu | Vai trò | Phạm vi |
|---|---|---|
| Quản trị | `ADMIN` | Tất cả trạm |
| Điều phối viên Miền Bắc | `COORD` | Trạm Miền Bắc |
| KTV Miền Bắc (2 người) | `ENG` | Trạm Miền Bắc |
| Người ký Ngân hàng A | `CUSTOMER_SIGNER` | Ngân hàng A |

- Đổi vai trò: đăng xuất rồi đăng nhập tài khoản khác. Trên thanh đầu trang có thêm nút "Đổi vai trò" để người xem không phải gõ lại.
- Luồng ký: khách hàng mẫu "Ngân hàng A" cấu hình `signature_stage = BOTH`. KTV và cán bộ chi nhánh ký tại hiện trường, điều phối viên duyệt, rồi người ký ngân hàng ký hoàn tất. Thứ tự và điều kiện chuyển trạng thái theo đúng bảng 5.5.1.

## 7. Dữ liệu tự dựng

- **Tổ chức:** 3 trạm Miền Bắc, Miền Trung, Miền Nam, đúng cơ cấu thật của VPM; 3 ngân hàng giả A, B, C, mỗi ngân hàng vài chục chi nhánh; khoảng 60 máy loại ATM, CDM, VTM, CRS; khoảng 15 KTV chia theo trạm.
- **Ticket:** khoảng 40 ticket rải đều mọi trạng thái trong 30 ngày gần nhất, đủ để trang chủ và biểu đồ có số liệu. Mốc thời gian tính theo giờ hiện tại của người xem, để lúc nào mở cũng thấy "hôm nay".
- **Thư cảnh báo:** khoảng 20 thư, nội dung theo dạng thư trong `docs/test-emails/` đã ẩn danh, đổi tên ngân hàng và máy cho khớp dữ liệu mẫu.
- **Lưu và làm lại:** thao tác của người xem lưu trong trình duyệt của họ, không ảnh hưởng người khác. Nút "Làm lại từ đầu" đưa về dữ liệu ban đầu.

## 8. Kỹ thuật (trưởng nhóm chốt)

- **Vị trí:** `apps/web` trong monorepo.
- **Công nghệ:** Vite, React, TypeScript strict.
- **Thành phần giao diện:** Mantine (giấy phép MIT), có sẵn bảng, biểu mẫu, lịch, hộp thoại, hợp với giao diện quản trị và thu được về khổ điện thoại.
- **Điều hướng và dữ liệu:** React Router; TanStack Query để gọi API.
- **Giả lập API:** MSW (Mock Service Worker) chặn `/api/v1/*` khi bật biến `VITE_MOCK_API`. Lớp giả lập đặt riêng trong `apps/web/src/mock/`, không được màn hình nhập trực tiếp.
- **Kiểu dữ liệu:**
  - Phần M1–M4 dùng kiểu và schema đã có trong `packages/shared`.
  - Ticket, thư và chữ ký chưa có API (M5 là GĐ3). Kiểu tạm theo đặc tả mục 6.5, 6.6, đặt trong `apps/web/src/api/tam/`, mỗi tệp ghi rõ "TẠM – chốt lại ở GĐ3". Không đưa vào `packages/shared` để máy chủ không dùng nhầm.
- **Quy tắc phía máy:** nút theo trạng thái (10.3) và chuyển trạng thái hợp lệ (5.5.1) viết bằng TypeScript thuần trong một gói `packages/`, có kiểm thử Vitest viết trước. Lớp giả lập và màn hình cùng dùng gói này. Tên gói chốt ở kế hoạch.
- **Ngôn ngữ:** i18next và react-i18next, chỉ có tệp `vi`.
- **Nhận diện:**
  - Logo VPM màu đỏ lấy từ dự án maloivpm (`web/public/logo-vpm.png`, đã có biểu tượng PWA cùng bộ).
  - Màu và kích thước theo biến CSS của maloivpm (`web/src/styles.css`, bản sáng): màu chủ đạo `#2563eb`, nền `#f6f7f9`, bo góc 14px và 10px.
  - Phối đỏ và xanh như maloivpm đang dùng:
    - Đỏ chỉ dùng cho logo. Logo luôn đặt trên nền trắng hoặc xám rất nhạt: thanh đầu trang và menu trái dùng nền sáng, không đặt logo trên nền xanh đậm.
    - Xanh `#2563eb` là màu thao tác: nút chính, link, mục menu đang chọn, tiêu điểm.
    - Phần lớn giao diện là trắng và xám trung tính.
    - Màu báo lỗi, quá hạn SLA chỉ dùng trên huy hiệu và chữ nhỏ, không tô mảng lớn, để người xem không nhầm với màu thương hiệu.
  - Viết các giá trị này vào `DESIGN.md`, rồi sinh theme Mantine từ đó.
- **Kiểm thử:**
  - Vitest cho gói quy tắc và lớp giả lập.
  - Playwright chạy một luồng chính từ đầu đến cuối: thư mới đến, giao việc, KTV xử lý và ký, duyệt, ngân hàng ký, thành `SUCCESS`.
  - CI thêm job build và kiểm thử web.
- **Đưa lên mạng:**
  - Cloudflare Pages, một project riêng cho bản mẫu.
  - Có thẻ `noindex` và header `X-Robots-Tag: noindex`.
  - Khóa bằng Cloudflare Access: chỉ email trong danh sách chủ dự án đưa mới mở được.
  - Chỉ triển khai khi chủ dự án đồng ý.

## 8a. Chốt thêm sau khi soát thử tài liệu (trưởng nhóm quyết, chủ dự án xem khi duyệt)

1. **Bản mẫu tự dựng luôn khung web.** `apps/web` chưa có, nên kế hoạch gồm cả khung: tạo dự án Vite, theme, router, lớp gọi API, i18n, job CI, và viết `DESIGN.md`. Không chờ việc nào khác.
2. **Nguồn nhận diện.**
   - Người làm được đọc `F:\AI\maloivpm\web\src\styles.css` và chép `web/public/logo-vpm.png` cùng bộ biểu tượng PWA vào `apps/web/public/`. Đây là logo của chính VPM; xem câu hỏi cho chủ dự án ở mục 11.
   - `DESIGN.md` do trưởng nhóm viết **trước** khi giao worker, theo định dạng Google. Nguồn gồm: token của maloivpm; skill `ui-ux-pro-max` cho quy tắc UX của màn quản trị và màn điện thoại (mật độ bảng, cỡ chữ, vùng bấm, độ tương phản, trạng thái rỗng, đang tải, lỗi); skill `dataviz` cho bảng màu biểu đồ trang chủ và màu trạng thái ticket. Worker agy có sẵn skill `ui-ux-pro-max` (cài ở `~/.gemini/config/skills`) và được dùng khi dựng từng màn, nhưng `DESIGN.md` vẫn là chuẩn: chỗ nào skill gợi ý khác `DESIGN.md` thì theo `DESIGN.md`. agy không có `dataviz` (skill có sẵn của Claude), nên màu biểu đồ chốt sẵn trong `DESIGN.md`.
   - `DESIGN.md` theo định dạng Google (bản alpha):
     - Token máy đọc nằm ở phần đầu tệp, dạng YAML: `colors`, `typography`, `rounded`, `spacing`, `motion`, `components`.
     - Phần thân giải thích bằng chữ, đúng thứ tự mục của định dạng: Overview, Colors, Typography, Layout, Elevation & Depth, Shapes, Motion, Voice & Content Strategy, Components, Do's and Don'ts.
   - Kiểm tra bằng CLI `@google/design.md` (Apache-2.0): lệnh `lint` bắt tham chiếu token hỏng và độ tương phản dưới chuẩn WCAG AA. Chạy trong CI, ghim cứng phiên bản vì định dạng còn đổi.
   - CLI chỉ xuất ra Tailwind và W3C DTCG, không có Mantine. Vì vậy theme Mantine sinh bằng một script nhỏ tự viết trong `apps/web`: đọc YAML token, xuất tệp TS. Script chạy trong bước build.
3. **Gói quy tắc là nguồn thật, không phải đồ tạm.**
   - Gói mới `packages/ticket-rules`, TypeScript thuần, dự kiến GĐ3 máy chủ dùng lại.
   - Bảng chuyển trạng thái 5.5.1 và bảng nút 10.3 viết đủ cho mọi vai trò và mọi `signature_stage`, có kiểm thử theo từng dòng bảng.
   - Màn hình hiện nút đúng bảng 10.3. Thao tác chưa có trong bản mẫu (tạm dừng, sửa giờ hẹn, gọi chi nhánh, điều phối lại sau khi nhận) vẫn hiện nút, bấm thì báo "Có ở bản chính thức".
   - Điều kiện chặn gửi duyệt khi thiếu chữ ký vẫn áp dụng, vì đó là quy tắc của luồng chính.
4. **Khổ điện thoại.** Kiểm ở 390px và 360px, Playwright chạy thêm viewport 390px cho phần KTV. Trên máy tính, màn KTV là một cột rộng tối đa khoảng 720px căn giữa, giống maloivpm. Không làm bố cục thứ hai.
5. **Kiểu dữ liệu và hợp đồng API.**
   - Giả lập bám đúng hợp đồng của `apps/api` đã có (auth, me, roles, stations, teams, users, catalog, settings, audit) và dùng chung schema zod trong `packages/shared` để kiểm dữ liệu giả.
   - Khách hàng, chi nhánh, thiết bị, SLA (Task 5–7 đợt 1.2) chưa có schema. Dùng kiểu tạm trong `apps/web/src/api/tam/` như ticket; khi các task đó gộp thì đổi sang schema thật.
6. **Đăng nhập giả lập theo cơ chế phiên thật:** `POST /auth/login` trả `csrf_token`, các yêu cầu ghi gửi `X-CSRF-Token`, `GET /me` trả quyền và phạm vi. Lớp giả lập giữ phiên trong trình duyệt thay cho cookie. Tắt giả lập thì lớp gọi API không phải sửa.
7. **Ảnh và chữ ký.** Ảnh mẫu là tệp tĩnh trong `apps/web/public/`, dữ liệu chỉ lưu đường dẫn. Chữ ký lưu dạng đường nét SVG (chuỗi nhỏ). Toàn bộ dữ liệu giả lưu `localStorage`, có kiểm dung lượng; không thêm thư viện lưu trữ.
8. **Đưa lên mạng.** Kế hoạch chỉ chuẩn bị cấu hình: `_headers`, thẻ `noindex`, lệnh build, hướng dẫn tạo project Pages và Access. Việc tạo project, triển khai và nhập danh sách email do trưởng nhóm làm khi chủ dự án đồng ý và đưa danh sách.
9. **Phạm vi theo trạm vẫn thực thi trong giả lập.** Điều phối viên Miền Bắc chỉ thấy ticket, KTV, thư của Miền Bắc; quản trị thấy cả 3 trạm. Không có tài khoản `TEAM_LEAD` trong bản này.

## 8b. Tham khảo (tra 14/12/2026)

Nguyên tắc chung: chỉ học cách bố trí, không làm giống hệt một sản phẩm nào. Mã có giấy phép MIT thì được chép một phần, ghi nguồn trong PR và đầu tệp. Mã AGPL hoặc giấy phép không rõ thì chỉ xem, không chép dòng nào.

| Nguồn | Giấy phép, độ sôi động | Mượn gì | Không mượn |
|---|---|---|---|
| [mantinedev/ui.mantine.dev](https://github.com/mantinedev/ui.mantine.dev): bộ khối giao diện chính thức của Mantine | MIT; ~4k sao; cập nhật 12/2026 | Mã khối có sẵn: menu trái, thanh đầu trang, trang đăng nhập, ô thống kê, bảng. **Nguồn chép mã chính** vì cùng thư viện, cùng phiên bản | – |
| [design-sparx/mantine-analytics-dashboard](https://github.com/design-sparx/mantine-analytics-dashboard): mẫu trang quản trị | MIT; ~400 sao; cập nhật 12/2026; Mantine 9 | Bố cục khung trang quản trị, cách xếp widget và biểu đồ trang chủ | Phần Next.js (mình dùng Vite); màu và kiểu dáng của mẫu |
| [frappe/helpdesk](https://github.com/frappe/helpdesk): hệ thống helpdesk | AGPL-3.0; ~3,5k sao; viết bằng Vue | Chỉ xem cách trình bày: danh sách ticket có bộ lọc lưu được, trang chi tiết chia khối, dòng thời gian nhật ký | Không chép mã (AGPL) |
| [zammad/zammad](https://github.com/zammad/zammad): hệ thống helpdesk | AGPL-3.0; ~6k sao | Chỉ xem: màn chi tiết ticket có cột thông tin bên phải, giao việc ngay trên ticket | Không chép mã (AGPL) |
| Ứng dụng quản lý dịch vụ hiện trường (sản phẩm thương mại, xem ảnh công khai) | – | Chỉ học mẫu chung của loại ứng dụng này: danh sách việc dạng thẻ, một nút lớn cho bước tiếp theo, danh mục việc cần làm, ký tay toàn màn hình | Không lấy giao diện của sản phẩm cụ thể nào |

Đã loại:
- `@refinedev/mantine` (khung trang quản trị Refine): chỉ hỗ trợ Mantine 5, trong khi Mantine hiện ở bản 9.
- Peppermint, Chatwoot: giấy phép không theo chuẩn.
- Các kho quản lý dịch vụ hiện trường mã nguồn mở: quá nhỏ, ít người dùng.

Phiên bản: dùng Mantine bản mới nhất lúc dựng (hiện là 9.x).

## 9. Để người làm tự quyết

- Bố cục từng màn trong khuôn khổ đặc tả và `DESIGN.md`.
- Chọn widget và biểu đồ cụ thể trên trang chủ.
- Số lượng chính xác của dữ liệu mẫu.
- Cấu trúc thư mục bên trong `apps/web`, miễn giữ ranh giới giả lập và quy tắc ở mục 8.
- Ghi các quyết định này vào PR.

## 10. Vị trí trong lộ trình

- Màn ticket thuộc GĐ3, trang chủ thuộc GĐ5 theo đặc tả. Bản mẫu dựng trước với dữ liệu giả để ban giám đốc chốt. Đến GĐ3 và GĐ5, các màn này được nối API thật và chỉnh theo kiểu dữ liệu chốt lúc đó.
- Đợt 1.3 (giao diện web GĐ1) gồm khung web dùng chung (đăng nhập, menu, theme, lớp gọi API) và bản mẫu này. Các màn quản trị GĐ1 nối API thật (người dùng, trạm, nhóm, danh mục, khách hàng, thiết bị, SLA) dùng lại khung đó ở đợt sau. Kế hoạch chi tiết viết ở `docs/plans/gd1/1-3-....md`.

## 11. Câu hỏi cho chủ dự án

1. Kho `thietvd/vpm-service` đang **công khai**, nên logo VPM (có dấu ®) đưa vào `apps/web/public/` thì ai cũng tải được. Trang maloivpm cũng đang dùng logo này công khai. Anh có đồng ý đưa logo vào kho không?
